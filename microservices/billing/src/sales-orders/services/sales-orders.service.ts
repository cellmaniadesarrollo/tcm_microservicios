import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { StockClientService } from '../../documents/services/stock-client.service';
import { creatorFields } from '../../users-employees-events/helpers/creator.helper';
import {
    SalesOrder, SalesOrderLine, SalesOrderPayment, SalesOrderStatus,
} from '../entities/sales-order.entity';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import { LotReplica } from '../../lots-replica/entities/lot-replica.entity';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { randomUUID } from 'crypto';
import { ReceiptsService } from '../../receipts/services/receipts.service';

export interface UserCtx { userId: string; companyId: string }
export interface OrderLineInput {
    brandId?: number; brandName?: string; modelId?: number; modelName?: string;
    productId?: string; partType?: string; description: string; quantity: number; unitPrice: number;
}
export interface CreateOrderInput {
    clientRequestId: string; customerId: string; customerName: string; notes?: string;
    lines: OrderLineInput[];
}
export interface PaymentInput {
    clientRequestId: string; amount: number; method: string; reference?: string;
}
export interface ProofFile { buffer: string; originalname: string; mimetype: string }

export interface PrintOrderInput {
    type: 'PEDIDO' | 'ABONO'; paymentId?: string; copy?: boolean;
}
const PAYMENT_NAMES: Record<string, string> = {
    '01': 'EFECTIVO', '15': 'COMPENSACION', '16': 'T. DEBITO', '17': 'DINERO ELECT.',
    '18': 'T. PREPAGO', '19': 'T. CREDITO', '20': 'TRANSFERENCIA', '21': 'ENDOSO',
};

const bad = (m: string) => new RpcException(new BadRequestException(m));
const cents = (v: number | string) => Math.round(Number(v) * 100);
const money = (c: number) => (c / 100).toFixed(2);
const IVA = Number(process.env.IVA_RATE ?? 15);
const SRI_PAYMENT_CODES = ['01', '15', '16', '17', '18', '19', '20', '21'];

@Injectable()
export class SalesOrdersService {
    private readonly logger = new Logger(SalesOrdersService.name);

    constructor(
        private readonly ds: DataSource,
        private readonly stock: StockClientService,
        private readonly s3: AwsS3Service,
        private readonly kafka: KafkaProducerService,
        private readonly receipts: ReceiptsService,
    ) { }

    async create(dto: CreateOrderInput, user: UserCtx) {
        const { companyId, userId } = user;
        if (!dto.clientRequestId || !dto.customerId || !dto.customerName?.trim()) throw bad('Faltan datos del pedido');
        if (!dto.lines?.length) throw bad('El pedido necesita al menos un producto');
        for (const l of dto.lines) this.assertLine(l);
        const totalC = dto.lines.reduce((s, l) => s + cents(l.unitPrice) * l.quantity, 0);

        const id = await this.ds.transaction(async (em) => {
            await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sales_order:${companyId}`]);
            const prev = await em.findOne(SalesOrder, { where: { companyId, clientRequestId: dto.clientRequestId } });
            if (prev) return prev.id;

            const [{ next }] = await em.query(
                'SELECT COALESCE(MAX(number), 0) + 1 AS next FROM sales_orders WHERE company_id = $1', [companyId]);
            const order = await em.save(SalesOrder, {
                companyId, number: Number(next), clientRequestId: dto.clientRequestId,
                customerId: dto.customerId, customerName: dto.customerName.trim().toUpperCase(),
                total: money(totalC), notes: dto.notes?.trim() || null, createdById: userId,
            });
            await em.insert(SalesOrderLine, dto.lines.map((l) => this.lineRow(order.id, l)));
            return order.id;
        });

        // findOne reserva el stock; lo que no se pudo reservar se pide como repuesto
        const order = await this.findOne(id, user);
        this.requestMissingParts(order, user);
        return order;
    }

    /** Si se repite, órdenes no duplica: hay una sola solicitud por línea. */
    private requestMissingParts(order: Awaited<ReturnType<SalesOrdersService['findOne']>>, user: UserCtx) {
        if (order.status !== SalesOrderStatus.OPEN) return;

        const lines = order.lines
            // Sin conexión con inventario no se sabe qué falta de los productos identificados
            .filter((l) => !l.productId || order.reservationAvailable)
            .map((l) => ({
                lineId: l.id,
                quantity: l.quantity - l.reservedQuantity,
                description: l.description,
                brandName: l.brandName,
                modelName: l.modelName,
                partType: l.partType,
                unitPrice: Number(l.unitPrice),
            }))
            .filter((l) => l.quantity > 0);
        if (!lines.length) return;

        // Sin await: el pedido no espera a Kafka (emit nunca lanza)
        void this.kafka.emit('sales-order.parts-requested', 'SALES_ORDER_PARTS_REQUESTED', {
            salesOrderNumber: order.number,
            customerName: order.customerName,
            companyId: user.companyId,
            userId: user.userId,
            lines,
        }, order.id);
    }

    async list(user: UserCtx) {
        const orders = await this.ds.getRepository(SalesOrder).find({
            where: { companyId: user.companyId }, order: { number: 'DESC' }, take: 100,
        });
        if (!orders.length) return { items: [] };

        const orderId = In(orders.map((o) => o.id));
        const lines = await this.ds.manager.find(SalesOrderLine, { where: { orderId, replacedAt: IsNull() } });
        const payments = await this.ds.manager.find(SalesOrderPayment, { where: { orderId } });
        const info = await this.productInfo(lines, user.companyId);

        return {
            items: orders.map((o) => {
                const own = lines.filter((l) => l.orderId === o.id);
                const paidC = this.sumPaid(payments.filter((p) => p.orderId === o.id));
                return {
                    ...o,
                    description: own.map((l) => `${l.quantity} x ${l.description}`).join(', '),
                    products: own.filter((l) => l.productId).map((l) => ({
                        sku: info.get(l.productId!)?.sku ?? l.productSku,
                        name: info.get(l.productId!)?.name ?? l.productName,
                        lot: l.lotCodes,
                    })),
                    paidTotal: money(paidC),
                    balance: money(cents(o.total) - paidC),
                    pendingLines: o.status === SalesOrderStatus.OPEN
                        ? own.filter((l) => !l.productId)
                            .map((l) => ({ lineId: l.id, description: l.description, quantity: l.quantity }))
                        : [],
                };
            }),
        };
    }

    /** Detalle, pagos y estado. Reintenta la reserva y fija el precio real. */
    async findOne(id: string, user: UserCtx) {
        const em = this.ds.manager;
        let order = await this.mustFind(em, id, user.companyId);
        let all = await em.find(SalesOrderLine, { where: { orderId: id } });
        const identified = all.filter((l) => !l.replacedAt && l.productId);

        const reserved = new Map<string, number>();
        let reservationAvailable = true;
        if (order.status === SalesOrderStatus.OPEN && identified.length) {
            try {
                let res = await this.stock.reservationStatus(id, user);
                const known = new Set(res.lines.map((r: any) => r.orderLineId));
                if (identified.some((l) => !known.has(l.id))) {
                    res = await this.stock.reserve(id, user, identified.map((l) => ({
                        orderLineId: l.id, productId: l.productId!, quantity: l.quantity,
                    })));
                }
                for (const r of res.lines) reserved.set(r.orderLineId, r.reservedQuantity);
                await this.syncPrices(id, user.companyId, res.lines);
                await this.saveLots(res.lines, user.companyId);
                order = await this.mustFind(em, id, user.companyId);
                all = await em.find(SalesOrderLine, { where: { orderId: id } });
            } catch (e: any) {
                reservationAvailable = false;
                this.logger.error(`Reserva del pedido ${id}: ${this.stock.errorMessage(e)}`);
            }
        }

        const lines = all.filter((l) => !l.replacedAt);
        const payments = await em.find(SalesOrderPayment, { where: { orderId: id }, order: { paidAt: 'ASC' } });
        const paidC = this.sumPaid(payments);
        const balanceC = cents(order.total) - paidC;
        const priceConfirmed = lines.every((l) => l.finalTotal !== null);
        const info = await this.productInfo(lines, user.companyId);

        let stage: string = order.status;
        if (order.status === SalesOrderStatus.OPEN) {
            if (balanceC < 0) stage = 'SALDO_A_FAVOR';
            else if (lines.some((l) => !l.productId)) stage = 'POR_IDENTIFICAR';
            else if (!reservationAvailable) stage = 'SIN_CONEXION_INVENTARIO';
            else if (!priceConfirmed || lines.some((l) => (reserved.get(l.id) ?? 0) < l.quantity)) stage = 'ESPERANDO_MERCADERIA';
            else if (balanceC > 0) stage = 'PENDIENTE_PAGO';
            else stage = 'LISTO_PARA_FACTURAR';
        }

        return {
            ...order,
            stage,
            priceConfirmed,
            reservationAvailable,
            estimatedTotal: money(lines.reduce((s, l) => s + cents(l.unitPrice) * l.quantity, 0)),
            paidTotal: money(paidC),
            balance: money(balanceC),
            lines: lines.map((l) => ({
                ...l,
                productSku: info.get(l.productId ?? '')?.sku ?? l.productSku,
                productName: info.get(l.productId ?? '')?.name ?? l.productName,
                reservedQuantity: reserved.get(l.id) ?? 0,
            })),
            replacedLines: all.filter((l) => l.replacedAt),
            payments: await Promise.all(payments.map(async ({ proofKey, ...p }) => ({
                ...p,
                proofUrl: proofKey ? await this.s3.getPresignedUrl(proofKey) : null,
            }))),
        };
    }

    async addPayment(orderId: string, dto: PaymentInput, user: UserCtx, file?: ProofFile) {
        const amountC = cents(dto.amount);
        if (!(amountC > 0)) throw bad('El monto debe ser mayor a 0');
        if (!dto.clientRequestId) throw bad('Falta el identificador de la solicitud');
        if (!SRI_PAYMENT_CODES.includes(dto.method)) throw bad('Forma de pago no válida');
        if (dto.method === '20' && !dto.reference?.trim()) throw bad('Ingresa el número de transferencia o referencia');

        await this.findOne(orderId, user);

        let proofKey: string | null = null;
        try {
            await this.ds.transaction(async (em) => {
                const order = await this.mustFind(em, orderId, user.companyId, true);
                const repeated = await em.findOne(SalesOrderPayment, {
                    where: { companyId: user.companyId, clientRequestId: dto.clientRequestId },
                });
                if (repeated) {
                    if (repeated.orderId !== orderId || cents(repeated.amount) !== amountC) throw bad('Solicitud repetida con otros datos');
                    return;
                }
                if (order.status !== SalesOrderStatus.OPEN) throw bad('El pedido ya no admite pagos');

                const balanceC = cents(order.total) - this.sumPaid(await em.find(SalesOrderPayment, { where: { orderId } }));
                if (amountC > balanceC) throw bad(`El pago supera el saldo pendiente (${money(balanceC)})`);

                if (file && dto.method === '20') {
                    proofKey = await this.s3.uploadBuffer(
                        Buffer.from(file.buffer, 'base64'),
                        file.originalname.replace(/[^\w.-]/g, '_'),
                        file.mimetype,
                        `sales-orders/${user.companyId}/${orderId}/`,
                    );
                }

                const { createdByName } = await creatorFields(em, user.userId);
                await em.insert(SalesOrderPayment, {
                    companyId: user.companyId, orderId, clientRequestId: dto.clientRequestId,
                    amount: money(amountC), method: dto.method,
                    reference: dto.reference?.trim() || null, proofKey,
                    collectedById: user.userId, collectedByName: createdByName,
                });
            });
        } catch (e) {
            if (proofKey) await this.s3.deleteObject(proofKey);
            throw e;
        }
        return this.findOne(orderId, user);
    }

    /** Para corregir un cobro mal registrado. El pago queda en el historial. */
    async voidPayment(orderId: string, paymentId: string, reason: string, user: UserCtx) {
        if (!reason?.trim()) throw bad('Indica el motivo de la anulación');
        await this.ds.transaction(async (em) => {
            const order = await this.mustFind(em, orderId, user.companyId, true);
            if (order.status !== SalesOrderStatus.OPEN) throw bad('El pedido ya no admite cambios');
            const res = await em.createQueryBuilder().update(SalesOrderPayment)
                .set({ voidedAt: new Date(), voidedById: user.userId, voidReason: reason.trim() })
                .where('id = :paymentId AND order_id = :orderId AND voided_at IS NULL', { paymentId, orderId })
                .execute();
            if (!res.affected) throw bad('El pago no existe o ya está anulado');
        });
        return this.findOne(orderId, user);
    }

    /** Enlaza una línea POR IDENTIFICAR con un producto real; luego se reserva. */
    async linkProduct(orderId: string, lineId: string, productId: string, user: UserCtx,
        productSku?: string, productName?: string, lotId?: string) {
        if (!productId) throw bad('Elige el producto');
        await this.ds.transaction(async (em) => {
            const order = await this.mustFind(em, orderId, user.companyId, true);
            if (order.status !== SalesOrderStatus.OPEN) throw bad('El pedido ya no admite cambios');
            const line = await em.findOne(SalesOrderLine, { where: { id: lineId, orderId, replacedAt: IsNull() } });
            if (!line) throw bad('La línea no existe');
            if (line.productId) throw bad('La línea ya tiene un producto');
            const product = await em.findOne(ProductReplica, { where: { id: productId, companyId: user.companyId } });
            await em.update(SalesOrderLine, { id: lineId }, {
                productId,
                productSku: product?.sku ?? productSku ?? null,
                productName: product?.name ?? productName ?? null,
            });
            // Con lote elegido se reserva ya: si falla, la línea no queda vinculada
            if (lotId) {
                try {
                    await this.stock.reserve(orderId, user, [{ orderLineId: lineId, productId, quantity: line.quantity, lotId }]);
                } catch (e: any) {
                    throw bad(this.stock.errorMessage(e));
                }
            }
        });
        return this.findOne(orderId, user);
    }

    async changeProduct(orderId: string, lineId: string, dto: OrderLineInput, user: UserCtx) {
        this.assertLine(dto);
        await this.findOne(orderId, user); // actualiza precios antes de comparar

        await this.ds.transaction(async (em) => {
            const order = await this.mustFind(em, orderId, user.companyId, true);
            if (order.status !== SalesOrderStatus.OPEN) throw bad('El pedido ya no admite cambios');
            const lines = await em.find(SalesOrderLine, { where: { orderId, replacedAt: IsNull() } });
            const old = lines.find((l) => l.id === lineId);
            if (!old) throw bad('La línea no existe o ya fue cambiada');

            const rest = lines.filter((l) => l.id !== lineId);
            const newTotalC = this.sumLines(rest) + cents(dto.unitPrice) * dto.quantity;
            const paidC = this.sumPaid(await em.find(SalesOrderPayment, { where: { orderId } }));
            if (newTotalC < paidC) throw bad('El nuevo total queda por debajo de lo abonado');

            const { createdByName } = await creatorFields(em, user.userId);
            await em.update(SalesOrderLine, { id: lineId }, { replacedAt: new Date(), replacedByName: createdByName });
            await em.insert(SalesOrderLine, this.lineRow(orderId, dto));
            await em.update(SalesOrder, { id: orderId }, { total: money(newTotalC) });
            if (old.productId) await this.stock.cancelReservationLine(old.id, user); // si falla, no se cambia
        });
        return this.findOne(orderId, user);
    }

    async cancel(orderId: string, user: UserCtx) {
        await this.ds.transaction(async (em) => {
            const order = await this.mustFind(em, orderId, user.companyId, true);
            if (order.status !== SalesOrderStatus.OPEN) throw bad('El pedido no se puede cancelar');
            const paidC = this.sumPaid(await em.find(SalesOrderPayment, { where: { orderId } }));
            if (paidC > 0) throw bad('El pedido tiene abonos: primero hay que resolver ese dinero');
            await this.stock.cancelReservation(orderId, user); // si falla, no se cancela
            await em.update(SalesOrder, { id: orderId }, { status: SalesOrderStatus.CANCELLED });
        });
        return this.findOne(orderId, user);
    }

    // ───── Apoyo ─────

    /** Fija el precio real de las líneas que ya están reservadas por completo. */
    private async syncPrices(orderId: string, companyId: string, reservations: any[]) {
        await this.ds.transaction(async (em) => {
            const order = await this.mustFind(em, orderId, companyId, true);
            if (order.status !== SalesOrderStatus.OPEN) return;
            const lines = await em.find(SalesOrderLine, { where: { orderId, replacedAt: IsNull() } });

            for (const line of lines) {
                if (line.finalTotal !== null) continue;
                const r = reservations.find((x) => x.orderLineId === line.id);
                if (!r || r.reservedQuantity < line.quantity || !r.lots?.length) continue;

                const totalC = r.lots.reduce((s: number, lot: any) => {
                    const c = cents(lot.salePrice);
                    const unit = lot.hasTax && !lot.priceIncludesTax ? Math.round(c * (100 + IVA) / 100) : c;
                    return s + unit * lot.quantity;
                }, 0);
                line.finalTotal = money(totalC);
                await em.update(SalesOrderLine, { id: line.id }, { finalTotal: line.finalTotal });
            }

            await em.update(SalesOrder, { id: orderId }, { total: money(this.sumLines(lines)) });
        });
    }

    private assertLine(l: OrderLineInput) {
        if (!l.description?.trim()) throw bad('Cada línea necesita una descripción');
        if (!Number.isInteger(l.quantity) || l.quantity <= 0) throw bad('Cantidad no válida');
        if (!(cents(l.unitPrice) > 0)) throw bad('Precio no válido');
    }

    private lineRow(orderId: string, l: OrderLineInput) {
        return {
            orderId,
            brandId: l.brandId ?? null, brandName: l.brandName?.trim() || null,
            modelId: l.modelId ?? null, modelName: l.modelName?.trim() || null,
            productId: l.productId ?? null, description: l.description.trim(),
            partType: l.partType?.trim() || null,
            quantity: l.quantity, unitPrice: money(cents(l.unitPrice)),
        };
    }

    private sumLines(lines: SalesOrderLine[]) {
        return lines.reduce((s, l) => s + (l.finalTotal !== null ? cents(l.finalTotal) : cents(l.unitPrice) * l.quantity), 0);
    }

    private sumPaid(payments: Pick<SalesOrderPayment, 'amount' | 'voidedAt'>[]) {
        return payments.filter((p) => !p.voidedAt).reduce((s, p) => s + cents(p.amount), 0);
    }

    private async productInfo(lines: SalesOrderLine[], companyId: string) {
        const ids = lines.map((l) => l.productId).filter((id): id is string => !!id);
        if (!ids.length) return new Map<string, ProductReplica>();
        const products = await this.ds.manager.find(ProductReplica, { where: { id: In(ids), companyId } });
        return new Map(products.map((p) => [p.id, p]));
    }

    private async saveLots(reservations: any[], companyId: string) {
        for (const r of reservations) {
            const lots: any[] = r.lots ?? [];
            const ids = lots.map((l) => l.lotId ?? l.id).filter(Boolean);
            const replicas = ids.length
                ? await this.ds.manager.find(LotReplica, { where: { id: In(ids), companyId } })
                : [];
            const codes = lots
                .map((l) => l.code ?? l.lotCode ?? replicas.find((x) => x.id === (l.lotId ?? l.id))?.code)
                .filter((c) => c != null);
            await this.ds.manager.update(SalesOrderLine, { id: r.orderLineId }, {
                lotCodes: [...new Set(codes)].join(', ') || null,
            });
        }
    }

    private async mustFind(em: EntityManager, id: string, companyId: string, lock = false) {
        const order = await em.findOne(SalesOrder, {
            where: { id, companyId },
            ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
        });
        if (!order) throw bad('El pedido no existe');
        return order;
    }

    async print(orderId: string, dto: PrintOrderInput, user: UserCtx, branchId?: string) {
        if (!branchId) throw bad('Tu sesión no tiene sucursal asignada');
        const establishment = await this.receipts.establishmentForBranch(user.companyId, branchId);
        const order = await this.findOne(orderId, user);

        const active = order.payments
            .map((p, i) => ({ ...p, numero: i + 1 }))
            .filter((p) => !p.voidedAt);
        let payments = active;
        let paidC = this.sumPaid(active);

        if (dto.type === 'ABONO') {
            const index = active.findIndex((p) => p.id === dto.paymentId);
            if (index < 0) throw bad('El pago no existe o está anulado');
            payments = [active[index]];
            // Saldo tal como quedó con ese pago
            paidC = this.sumPaid(active.slice(0, index + 1));
        }

        const printRequestId = randomUUID();
        const ok = await this.kafka.emit(
            'ms.billing.document.print',
            'billing.document.print',
            {
                documentId: orderId,
                companyId: user.companyId,
                kind: 'PEDIDO',
                number: order.number,
                establishment,
                printRequestId,
                ticket: {
                    tipo: dto.type,
                    numero: order.number,
                    cliente: order.customerName,
                    fecha: order.createdAt,
                    precio_confirmado: order.priceConfirmed,
                    items: order.lines.map((l) => ({
                        cantidad: l.quantity,
                        descripcion: l.description,
                        total: Number(l.finalTotal ?? Number(l.unitPrice) * l.quantity),
                    })),
                    total: Number(order.total),
                    abonado: paidC / 100,
                    saldo: (cents(order.total) - paidC) / 100,
                    abonos: payments.map((p) => ({
                        numero: p.numero,
                        monto: Number(p.amount),
                        forma: PAYMENT_NAMES[p.method] ?? p.method,
                        fecha: p.paidAt,
                        referencia: p.reference,
                        cobrado_por: p.collectedByName,
                    })),
                    notas: order.notes,
                    es_copia: !!dto.copy,
                },
            },
            orderId,
            `order-print-${printRequestId}`,
        );
        if (!ok) throw bad('No se pudo encolar la impresión');
        return { queued: true };
    }
}