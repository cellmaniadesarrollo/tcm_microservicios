import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { DocumentLinkSource, SriDocumentLink } from '../../sri-documents/entities/sri-document-link.entity';
import { InvoiceRequestStatus, OrderInvoiceRequest } from '../entities/order-invoice-request.entity';

const TOPIC_INVOICE_STATUS = 'ms.billing.invoice.status.updated';

@Injectable()
export class OrderInvoiceReporter {
    private readonly logger = new Logger(OrderInvoiceReporter.name);

    constructor(
        @InjectRepository(SriDocument) private readonly docs: Repository<SriDocument>,
        @InjectRepository(SriDocumentLink) private readonly links: Repository<SriDocumentLink>,
        @InjectRepository(OrderInvoiceRequest) private readonly requests: Repository<OrderInvoiceRequest>,
        private readonly kafka: KafkaProducerService,
    ) { }

    /** Resultado del SRI -> órdenes. Ignora documentos que no vienen de una orden. Nunca lanza. */
    async reportResult(documentId: string): Promise<void> {
        try {
            const link = await this.links.findOne({ where: { documentId, source: DocumentLinkSource.ORDERS } });
            if (!link) return;
            const orderId = Number(link.sourceId);

            const d = await this.docs.findOne({ where: { id: documentId }, relations: { payments: true } });
            if (!d) return;

            const number = `${d.series.slice(0, 3)}-${d.series.slice(3, 6)}-${d.sequence}`;

            if (d.statusCode === 'AUT') {
                await this.requests.update({ orderId }, {
                    status: InvoiceRequestStatus.ISSUED, errorMessage: null,
                    sriDocumentId: d.id, invoiceId: d.id, invoiceNumber: number,
                });
                await this.kafka.emit(TOPIC_INVOICE_STATUS, 'INVOICE_ISSUED', {
                    order_id: orderId, invoice_id: d.id, invoice_number: number, status: 'success',
                    issue_date: d.issueDate, subtotal: Number(d.subtotal), total: Number(d.total),
                    clave_acceso: d.accessKey,
                    code_establecimiento: d.series.slice(0, 3), code_punto_emision: d.series.slice(3, 6),
                    payment_code: d.payments?.[0]?.methodCode, sri_response: 'AUTORIZADO',
                }, String(orderId), `order-invoice-issued-${d.id}`);
                return;
            }

            if (d.statusCode === 'NAT' || d.statusCode === 'DEVUELTO') {
                await this.reportFailure(orderId, (d.lastErrorMessage ?? `Documento ${d.statusCode}`), d.id);
            }
        } catch (e: any) {
            this.logger.error(`reportResult(${documentId}) falló: ${e?.message}`);
        }
    }

    /** Falla de negocio o rechazo del SRI -> órdenes. Nunca lanza. */
    async reportFailure(orderId: number, message: string, documentId?: string): Promise<void> {
        try {
            const msg = message.slice(0, 450);
            await this.requests.update({ orderId }, {
                status: InvoiceRequestStatus.ERROR, errorMessage: msg,
                ...(documentId ? { sriDocumentId: documentId } : {}),
            });
            await this.kafka.emit(TOPIC_INVOICE_STATUS, 'INVOICE_FAILED',
                { order_id: orderId, message: msg }, String(orderId));
        } catch (e: any) {
            this.logger.error(`reportFailure(${orderId}) falló: ${e?.message}`);
        }
    }
}