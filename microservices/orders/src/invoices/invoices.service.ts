import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { BroadcastService } from '../broadcast/broadcast.service';
import { OrderExtraService } from '../order-extras/entities/order-extra-service.entity';
import { OrderFinding } from '../order-findings/entities/order-finding.entity';
import { SPARE_ORIGIN, SpareAssignment } from '../spare-assignments/entities/spare-assignment.entity';
import { BillingSnapshotDto } from '../order-findings/dto/close-order.dto';
import { Order } from '../order-workflow/entities/order.entity';
import { OrderInvoice, InvoiceEmissionStatus } from './entities/order-invoice.entity';
import { ListInvoicesDto } from './dto/list-invoices.dto';
import { InvoiceIssuedEventDto } from './dto/invoice-status-event.dto';
import { extractDecimal } from './utils/decimal.util';
import { OrderInvoiceBatch } from './entities/order-invoice-batch.entity';
import { SaleConfirmedEventDto } from './dto/invoice-status-event.dto';
import { RpcException } from '@nestjs/microservices';

export interface InvoiceDetailLine {
    movement_id?: string;
    service_code?: string;
    quantity: number;
    discount: number;
    unit_price: number;
    origin?: string;
    installation_price?: number | null;
    sku?: string;            // nuevo
    batch_number?: number;   // nuevo → lots_replica.code
    product_name?: string;   // nuevo
}

interface AuthContext {
    userId: string;
    companyId: string;
    branchId?: string;
}

const INVOICE_TYPE_ID = 'FACTURA';
const GENERIC_LABOR_SERVICE_CODE = 'MANO_DE_OBRA_ORDENES';

@Injectable()
export class InvoicesService {
    constructor(
        private readonly broadcastService: BroadcastService,
        @InjectRepository(OrderExtraService)
        private readonly extraServiceRepo: Repository<OrderExtraService>,
        @InjectRepository(OrderFinding)
        private readonly findingRepo: Repository<OrderFinding>,
        @InjectRepository(OrderInvoice)
        private readonly orderInvoiceRepo: Repository<OrderInvoice>,
        @InjectRepository(OrderInvoiceBatch)
        private readonly orderInvoiceBatchRepo: Repository<OrderInvoiceBatch>,
    ) { }

    private resolveOrigin(details: InvoiceDetailLine[]): string {
        return details.some((d) => d.origin === SPARE_ORIGIN.INVENTORY_CORE)
            ? SPARE_ORIGIN.INVENTORY_CORE
            : SPARE_ORIGIN.LEGACY;
    }

    private async getOrderNumber(orderId: number, companyId: string): Promise<number | null> {
        const order = await this.orderInvoiceRepo.manager.findOne(Order, {
            where: { id: orderId, company_id: companyId },
            select: { id: true, order_number: true },
        });
        return order?.order_number ?? null;
    }

    async onModuleInit() {
        setTimeout(async () => {
            try {
                await this.broadcastService.publishInvoiceEmissionRequested({
                    order_id: 999999,
                    test: true,
                    message: '✅ Mensaje de prueba: el módulo de facturas se inicializó correctamente',
                });
                console.log('🧪 [InvoicesService] Evento de prueba INVOICE_EMISSION_REQUESTED enviado');
            } catch (err: any) {
                console.error('❌ [InvoicesService] Error enviando evento de prueba:', err.message);
            }
        }, 2000);
    }

    async requestInvoiceEmission(
        orderId: number,
        companyId: string,
        branchId: string,
        closedByUserId: string,
        paymentMethodId: number | null,
        details: InvoiceDetailLine[],
        billing: BillingSnapshotDto,
    ): Promise<OrderInvoice> {

        if (!billing?.id) {
            throw new RpcException(
                new BadRequestException(
                    'Se requiere el ID del cliente de facturación (billing.id) para emitir la factura',
                ),
            );
        }

        const invoice = this.orderInvoiceRepo.create({
            order_id: orderId,
            company_id: companyId,
            branch_id: branchId,
            closed_by_user_id: closedByUserId,
            payment_method_id: paymentMethodId ?? undefined,
            type_id: INVOICE_TYPE_ID,
            billing_id: billing.id,
            billing_name: billing.name,
            billing_id_number: billing.idNumber,
            details,
            status: InvoiceEmissionStatus.PENDING,
        });

        const saved = await this.orderInvoiceRepo.save(invoice);

        try {
            await this.broadcastService.publishInvoiceEmissionRequested({
                order_id: orderId,                                               // 32, para redireccionar
                order_number: await this.getOrderNumber(orderId, companyId),     // 12, para mostrar
                company_id: companyId,   // nuevo
                branch_id: branchId,     // nuevo
                details,
                emisor_id: billing.id,
                user_id: closedByUserId,
                emisor: { establishment: branchId },
                payment_method: paymentMethodId,
                type_id: INVOICE_TYPE_ID,
            }, this.resolveOrigin(details));
        } catch (err: any) {
            console.error(`❌ Error publicando factura de orden ${orderId}:`, err.message);
            // Si queda PENDING, no se puede volver a emitir desde la orden
            saved.status = InvoiceEmissionStatus.ERROR;
            saved.error_message = `Error al publicar: ${err.message?.slice(0, 450)}`;
            await this.orderInvoiceRepo.save(saved);
        }

        return saved;
    }

    async buildInvoiceDetails(
        manager: EntityManager,
        orderId: number,
        billableSpareAssignments: SpareAssignment[],
    ): Promise<InvoiceDetailLine[]> {
        const details: InvoiceDetailLine[] = [];

        const coreCount = billableSpareAssignments.filter(
            (sa) => sa.origin === SPARE_ORIGIN.INVENTORY_CORE,
        ).length;

        // Hay una sola factura por orden: no se puede repartir entre dos topics
        if (coreCount > 0 && coreCount < billableSpareAssignments.length) {
            throw new RpcException(new BadRequestException(
                'La orden mezcla repuestos legacy e inventory-core: debe facturarse manualmente',
            ));
        }

        // Extras de instalación que ya viajan en installation_price
        const installationExtraIds = new Set<number>();

        for (const sa of billableSpareAssignments) {
            const line: InvoiceDetailLine = {
                movement_id: sa.movement_id,
                quantity: sa.quantity,
                discount: 0,
                unit_price: Number(sa.unit_price),
            };

            if (sa.origin === SPARE_ORIGIN.INVENTORY_CORE) {
                line.origin = sa.origin;
                line.installation_price =
                    sa.installation_price == null ? null : Number(sa.installation_price);
                line.sku = sa.sku;
                line.batch_number = sa.batch_number;
                line.product_name = sa.product_name;
                if (sa.installation_price != null && sa.extra_service_id != null) {
                    installationExtraIds.add(sa.extra_service_id);
                }
            }

            details.push(line);
        }

        const extraServices = await manager.getRepository(OrderExtraService).find({
            where: { order_id: orderId },
        });

        const totalExtras = extraServices
            .filter((s) => !installationExtraIds.has(s.id))
            .reduce((sum, s) => sum + Number(s.total_price || 0), 0);

        const findings = await manager.getRepository(OrderFinding).find({
            where: { order_id: orderId, is_active: true },
            relations: ['procedures'],
        });

        const totalProcedures = findings.reduce((sum, finding) => {
            const procSum = (finding.procedures || [])
                .filter((p) => p.is_active)
                .reduce((s, p) => s + Number(p.procedure_cost || 0), 0);
            return sum + procSum;
        }, 0);

        const totalManoDeObra = totalExtras + totalProcedures;

        if (totalManoDeObra > 0) {
            details.push({
                service_code: GENERIC_LABOR_SERVICE_CODE,
                quantity: 1,
                discount: 0,
                unit_price: totalManoDeObra,
            });
        }

        return details;
    }

    async getInvoiceSummaryByOrderIds(orderIds: number[]): Promise<Map<number, OrderInvoice>> {
        const map = new Map<number, OrderInvoice>();
        if (!orderIds.length) return map;

        const rows = await this.orderInvoiceRepo.find({
            where: { order_id: In(orderIds) },
            order: { createdAt: 'DESC' },
        });
        for (const r of rows) if (!map.has(r.order_id)) map.set(r.order_id, r);
        return map;
    }

    async getInvoicesUpdatedAfter(fromCache: Date | null): Promise<OrderInvoice[]> {
        if (!fromCache) {
            return this.orderInvoiceRepo.find({ order: { updatedAt: 'ASC' } as any });
        }
        return this.orderInvoiceRepo
            .createQueryBuilder('inv')
            .where('inv.updatedAt > :fromCache', { fromCache })
            .orderBy('inv.updatedAt', 'ASC')
            .getMany();
    }

    async confirmEmission(event: InvoiceIssuedEventDto): Promise<void> {
        // Ajusta esto según el campo real que indique éxito/fallo
        const invoiceStatus =
            event.sri_response === 'AUTORIZADO'
                ? InvoiceEmissionStatus.CONFIRMED
                : InvoiceEmissionStatus.ERROR;

        await this.orderInvoiceRepo.update(
            { order_id: event.order_id },
            {
                status: invoiceStatus,
                legacy_invoice_id: event.invoice_id,
                legacy_invoice_number: event.invoice_number,
                legacy_issue_date: event.issue_date ? new Date(event.issue_date) : undefined,
                legacy_subtotal: extractDecimal(event.subtotal),
                legacy_total: extractDecimal(event.total),
                legacy_clave_acceso: event.clave_acceso,
                legacy_code_establecimiento: event.code_establecimiento,
                legacy_code_punto_emision: event.code_punto_emision,
                legacy_payment_code: event.payment_code,
                legacy_sri_response: event.sri_response ?? null,
                error_message:
                    invoiceStatus === InvoiceEmissionStatus.ERROR ? 'Rechazada por el SRI' : null,
            },
        );
    }

    async failEmission(orderId: number, errorMessage: string): Promise<void> {
        await this.orderInvoiceRepo.update(
            { order_id: orderId },
            { status: InvoiceEmissionStatus.ERROR, error_message: errorMessage },
        );
    }

    // ───────────────────────── Endpoints REST (vía gateway) ─────────────────────────

    /**
     * Listado paginado de facturas para el módulo de facturación.
     */
    async listInvoices(dto: ListInvoicesDto, user: any) {
        const companyId = user.companyId;
        const branchId = user.branchId;

        const page = dto.page && dto.page > 0 ? dto.page : 1;
        const limit = dto.limit && dto.limit > 0 ? dto.limit : 20;

        const qb = this.orderInvoiceRepo
            .createQueryBuilder('invoice')
            .leftJoin(Order, 'order', 'order.id = invoice.order_id')
            .addSelect(['order.order_number', 'order.public_id'])
            .where('invoice.company_id = :companyId', { companyId });

        if (branchId) {
            qb.andWhere('invoice.branch_id = :branchId', { branchId });
        }
        if (dto.status) {
            qb.andWhere('invoice.status = :status', { status: dto.status });
        }
        if (dto.search) {
            qb.andWhere(
                `(invoice.billing_name ILIKE :search
                  OR invoice.billing_id_number ILIKE :search
                  OR invoice.legacy_invoice_number ILIKE :search
                  OR CAST(order.order_number AS TEXT) ILIKE :search)`,
                { search: `%${dto.search}%` },
            );
        }
        if (dto.from) {
            qb.andWhere('invoice.createdAt >= :from', { from: dto.from });
        }
        if (dto.to) {
            qb.andWhere('invoice.createdAt <= :to', { to: dto.to });
        }

        qb.orderBy('invoice.updatedAt', 'DESC')
            .skip((page - 1) * limit)
            .take(limit);

        const [items, total] = await qb.getManyAndCount();

        return {
            items,
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        };
    }

    /**
     * Reenvía una factura: republica INVOICE_EMISSION_REQUESTED al MISMO topic
     * que usa la emisión original, reutilizando el snapshot ya guardado
     * (no recalcula details[] — evita inconsistencias si SpareAssignment/
     * OrderFinding cambiaron después del cierre).
     */
    async resendInvoice(invoiceId: number, user: any): Promise<OrderInvoice> {
        const invoice = await this.orderInvoiceRepo.findOne({
            where: { id: invoiceId, company_id: user.companyId },
        });

        if (!invoice) {
            throw new RpcException(new NotFoundException(`Factura ${invoiceId} no encontrada`));
        }
        if (invoice.status === InvoiceEmissionStatus.CONFIRMED) {
            throw new RpcException(new BadRequestException('La factura ya fue emitida y autorizada'));
        }

        invoice.status = InvoiceEmissionStatus.PENDING;
        invoice.error_message = '';
        const saved = await this.orderInvoiceRepo.save(invoice);

        try {
            await this.broadcastService.publishInvoiceEmissionRequested({
                order_id: saved.order_id,
                order_number: await this.getOrderNumber(saved.order_id, saved.company_id),
                company_id: saved.company_id,   // nuevo
                branch_id: saved.branch_id,     // nuevo
                details: saved.details,
                emisor_id: saved.billing_id,
                user_id: saved.closed_by_user_id,
                emisor: {
                    establishment: saved.branch_id,
                },
                payment_method: saved.payment_method_id,
                type_id: saved.type_id,
                is_resend: true, // permite al legacy distinguir retry de emisión original si necesita upsert
            }, this.resolveOrigin(saved.details));
        } catch (err: any) {
            console.error(`❌ Error republicando INVOICE_EMISSION_REQUESTED (reenvío) orden ${saved.order_id}:`, err.message);
            saved.status = InvoiceEmissionStatus.ERROR;
            saved.error_message = `Error al republicar: ${err.message?.slice(0, 450)}`;
            await this.orderInvoiceRepo.save(saved);
            throw err;
        }

        return saved;
    }

    /**
     * Persiste cada batch vendido que venía de una orden (evento SALE_CONFIRMED).
     * Idempotente por batch_id: si Kafka reentrega el mensaje, no duplica.
     */
    async registerSoldBatches(event: SaleConfirmedEventDto): Promise<void> {
        const items = event.items || [];

        if (items.length === 0) {
            console.warn(`⚠️ [registerSoldBatches] SALE_CONFIRMED sin items (invoice_id=${event.invoice_id})`);
            return;
        }

        for (const item of items) {
            if (!item.batch_id) {
                console.warn(`⚠️ [registerSoldBatches] item sin batch_id, se omite (invoice_id=${event.invoice_id})`);
                continue;
            }

            try {
                await this.orderInvoiceBatchRepo.upsert(
                    {
                        order_id: event.order_id ?? 0,
                        invoice_id: event.invoice_id,
                        invoice_number: event.invoice_number ?? null,
                        order_public_id: item.order_public_id ?? null,
                        batch_id: item.batch_id,
                        batch_number: item.batch_number ?? null,
                        is_complete_device: item.is_complete_device ?? false,
                        sku: item.sku ?? null,
                        product_name: item.product_name ?? null,
                        code_establecimiento: event.code_establecimiento ?? null,
                        code_punto_emision: event.code_punto_emision ?? null,
                        quantity: item.quantity ?? 0,
                        unit_price: item.unit_price ?? 0,
                        discount: item.discount ?? 0,
                        subtotal: item.subtotal ?? 0,
                        total: item.total ?? 0,
                    },
                    ['batch_id'], // conflict target: usa el unique index que ya tenés en batch_id
                );

                console.log(`✅ [registerSoldBatches] batch_id=${item.batch_id} order_public_id=${item.order_public_id} guardado`);
            } catch (err: any) {
                console.error(`❌ [registerSoldBatches] error guardando batch_id=${item.batch_id}:`, err.message);
                // no cortamos el loop: un item con error no debe tumbar el resto
            }
        }
    }

    /**
     * Dado un array de order_public_id, devuelve cuáles ya fueron vendidos
     * (tienen al menos una fila en order_invoice_batches).
     */
    async getSoldStatusByPublicIds(orderPublicIds: string[]): Promise<Record<string, boolean>> {
        if (!orderPublicIds || orderPublicIds.length === 0) {
            return {};
        }

        const rows = await this.orderInvoiceBatchRepo
            .createQueryBuilder('b')
            .select('DISTINCT b.order_public_id', 'order_public_id')
            .where('b.order_public_id IN (:...ids)', { ids: orderPublicIds })
            .getRawMany();

        const soldSet = new Set(rows.map(r => r.order_public_id));

        const result: Record<string, boolean> = {};
        for (const id of orderPublicIds) {
            result[id] = soldSet.has(id);
        }
        return result;
    }
}