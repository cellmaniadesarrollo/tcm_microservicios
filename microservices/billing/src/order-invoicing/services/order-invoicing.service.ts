import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InvoiceEmissionRequestedDto } from '../dto/invoice-emission-requested.dto';
import { InvoiceRequestStatus, OrderInvoiceRequest } from '../entities/order-invoice-request.entity';
import {
    DocumentLinkSource,
    SriDocumentLink,
} from '../../sri-documents/entities/sri-document-link.entity'; // ajusta la ruta si aplica
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { OrderInvoiceBuilder } from './order-invoice.builder';
import { SriDocumentsService } from '../../sri-documents/services/sri-documents.service';
import { SriEmissionService } from '../../sri-documents/services/sri-emission.service';
import { OrderInvoiceReporter } from './order-invoice.reporter';

@Injectable()
export class OrderInvoicingService {
    private readonly logger = new Logger(OrderInvoicingService.name);

    constructor(
        @InjectRepository(OrderInvoiceRequest) private readonly repo: Repository<OrderInvoiceRequest>,
        @InjectRepository(SriDocumentLink) private readonly links: Repository<SriDocumentLink>,
        @InjectRepository(SriDocument) private readonly docs: Repository<SriDocument>,
        private readonly builder: OrderInvoiceBuilder,
        private readonly documents: SriDocumentsService,
        private readonly emission: SriEmissionService,
        private readonly reporter: OrderInvoiceReporter,
    ) { }

    async register(dto: InvoiceEmissionRequestedDto): Promise<OrderInvoiceRequest | null> {
        console.log('🧾 [order-invoicing] Payload recibido:\n', JSON.stringify(dto, null, 2));

        const branchId = dto?.branch_id ?? dto?.emisor?.establishment;
        if (!dto?.order_id || !branchId) {
            // Reintentar no lo arregla: se descarta con log
            this.logger.error(`Payload inválido (order_id=${dto?.order_id}, branch=${branchId}), se ignora`);
            return null;
        }

        const existing = await this.repo.findOne({ where: { orderId: dto.order_id } });

        if (existing) {
            if (existing.status === InvoiceRequestStatus.ISSUED) {
                this.logger.warn(`Orden ${dto.order_id} ya tiene factura emitida, se ignora el mensaje`);
                return existing;
            }
            // Reenvío o redelivery de Kafka: se actualiza el mismo registro
            Object.assign(existing, this.toColumns(dto, branchId), {
                status: InvoiceRequestStatus.RECEIVED,
                errorMessage: null,
                receivedCount: existing.receivedCount + 1,
            });
            const saved = await this.repo.save(existing);
            console.log(`🔁 [order-invoicing] Orden ${dto.order_id} actualizada (llegada #${saved.receivedCount})`);
            return saved;
        }

        const saved = await this.repo.save(
            this.repo.create({ ...this.toColumns(dto, branchId), status: InvoiceRequestStatus.RECEIVED }),
        );
        console.log(`💾 [order-invoicing] Orden ${dto.order_id} guardada (id=${saved.id}, sucursal=${branchId})`);
        return saved;
    }

    private toColumns(dto: InvoiceEmissionRequestedDto, branchId: string) {
        return {
            orderId: dto.order_id,
            branchId,
            companyId: dto.company_id ?? null,
            billingClientId: dto.emisor_id ?? null,
            requestedByUserId: dto.user_id ?? null,
            paymentMethodId: dto.payment_method ?? null,
            typeId: dto.type_id ?? null,
            isResend: dto.is_resend ?? false,
            details: dto.details ?? [],
            rawPayload: dto,
        };
    }

    async process(dto: InvoiceEmissionRequestedDto): Promise<void> {
        const req = await this.register(dto);
        if (!req) return;

        try {
            const link = await this.links.findOne({
                where: {
                    companyId: dto.company_id,
                    source: DocumentLinkSource.ORDERS,
                    sourceId: String(dto.order_id),
                },
            });

            if (!link) {
                const invoice = await this.builder.build(dto);
                const doc: any = await this.documents.createInvoice(dto.company_id, dto.user_id, invoice, {
                    skipStock: true,
                    link: { source: DocumentLinkSource.ORDERS, sourceId: String(dto.order_id) },
                });
                await this.repo.update(
                    { orderId: dto.order_id },
                    {
                        sriDocumentId: doc.id,
                        status: InvoiceRequestStatus.PROCESSING,
                        errorMessage: null,
                    },
                );
                return;
            }

            // Ya existe la factura: se continúa según su estado
            const doc = await this.docs.findOneOrFail({
                where: { id: link.documentId, companyId: dto.company_id },
            });
            await this.repo.update({ orderId: dto.order_id }, { sriDocumentId: doc.id });

            switch (doc.statusCode) {
                case 'AUT': // vuelve a avisar: corrige el caso "autorizada pero órdenes no se enteró"
                    await this.reporter.reportResult(doc.id);
                    break;
                case 'DEVUELTO':
                case 'NAT': {
                    const buyer = await this.builder.resolveBuyer(dto.company_id, dto.emisor_id);
                    await this.documents.correct(dto.company_id, doc.id, buyer);
                    break;
                }
                default: // BORRADOR, FIRMADO, RECIBIDO, PPR
                    await this.emission.retry(dto.company_id, doc.id);
            }
        } catch (e: any) {
            // 4xx = error de negocio: reintentar no lo arregla
            if (e instanceof HttpException && e.getStatus() < 500) {
                this.logger.error(`Orden ${dto.order_id}: ${e.message}`);
                await this.reporter.reportFailure(dto.order_id, e.message);
                return;
            }
            throw e; // transitorio: el consumer reintenta y el clientRequestId evita duplicar
        }
    }
}