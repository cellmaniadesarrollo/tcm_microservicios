import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KafkaConsumerService } from '../kafka/kafka.consumer';
import { MailService } from '../mail/services/mail.service';
import { MailConfigMissingError, MailSendError } from '../mail/types/mail.types';
import { NotificationLog } from '../notifications/entities/notification-log.entity';
import { buildPrintPayload } from '../mail/mail-types/billing-document/print-payload';
import { buildReceiptPrintPayload } from './receipt-print-payload';
import { PrintDispatchService } from './print-dispatch.service';

const TOPIC = 'ms.billing.document.authorized';
const TOPIC_RECEIPT = 'ms.billing.receipt.created';
const TOPIC_PRINT = 'ms.billing.document.print';
const FINAL_CONSUMER = '9999999999999';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class BillingEventsListener {
    private readonly logger = new Logger(BillingEventsListener.name);

    constructor(
        private readonly mail: MailService,
        private readonly kafkaConsumer: KafkaConsumerService,
        private readonly printer: PrintDispatchService,
        @InjectRepository(NotificationLog) private readonly logs: Repository<NotificationLog>,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(TOPIC, async (eventType, data) => {
            this.logger.log(`🧾 [${eventType}] ${data?.kind} ${data?.number}`);
            await this.handle(data);
        });
        this.kafkaConsumer.registerHandler(TOPIC_RECEIPT, async (eventType, data) => {
            this.logger.log(`🧾 [${eventType}] ${data?.kind} ${data?.number}`);
            await this.handleReceipt(data);
        });
        this.kafkaConsumer.registerHandler(TOPIC_PRINT, async (eventType, data) => {
            this.logger.log(`🖨️ [${eventType}] ${data?.kind} ${data?.number}`);
            await this.handlePrintRequest(data);
        });
        this.logger.log('📡 Handlers de documentos registrados');
    }

    /** Recibo creado: solo imprime (no hay correo). */
    private async handleReceipt(d: any) {
        if (!d?.id || !d?.companyId || !d.autoPrint) return;
        await this.safePrint({
            documentId: d.id,
            companyId: d.companyId,
            establishment: String(d.series ?? '').slice(0, 3) || '001',
            label: `RECIBO ${d.number}`,
            build: () => buildReceiptPrintPayload(d),
        });
    }

    /** Reimpresión pedida desde el botón "Imprimir", y tickets de pedidos. */
    private async handlePrintRequest(d: any) {
        if (!d?.documentId || !d?.companyId || !d.printRequestId) return;

        // Pedido o abono: billing ya envía el ticket armado
        if (d.kind === 'PEDIDO') {
            await this.safePrint({
                documentId: d.documentId,
                requestId: d.printRequestId,
                companyId: d.companyId,
                establishment: d.establishment,
                label: `PEDIDO ${d.number}`,
                path: '/facturacion/imprimir-pedido',
                build: () => d.ticket,
            });
            return;
        }

        const isInvoice = d.kind === 'FACTURA';
        await this.safePrint({
            documentId: d.documentId,
            requestId: d.printRequestId,
            companyId: d.companyId,
            establishment: isInvoice
                ? String(d.number ?? '').slice(0, 3) || '001'
                : String(d.series ?? '').slice(0, 3) || '001',
            label: `${d.kind} ${d.number} (reimpresión)`,
            build: () => {
                const p = isInvoice
                    ? buildPrintPayload(
                        d.xml,
                        d.authorizedAt,
                        d.format === 'MINIMAL' || d.format === 'WARRANTY' ? d.format : 'FULL',
                        {
                            qualityByCode: d.qualityByCode,
                            sellerName: d.sellerName,
                            sellerIdentification: d.sellerIdentification,
                        },
                    )
                    : buildReceiptPrintPayload(d);
                this.logger.log(`GARANTIA ${d.number}: ${JSON.stringify((p as any).garantia)}`);
                return p;
            },
        });
    }

    /** La impresión nunca debe impedir el correo ni romper el consumer. */
    private async safePrint(job: Parameters<PrintDispatchService['print']>[0]) {
        try {
            await this.printer.print(job);
        } catch (e: any) {
            this.logger.error(`Error de impresión ${job.label}: ${e?.message}`);
        }
    }

    private async handle(d: any) {
        if (!d?.documentId || !d?.companyId) return;

        // La NC no sale antes que su factura. handle() es idempotente por dedupeKey:
        // si la factura ya quedó SENT o SKIPPED, retorna sin hacer nada.
        if (d.kind === 'NOTA_CREDITO' && d.invoice) {
            await this.handle(d.invoice);
        }

        // Impresión: va ANTES de cualquier return del correo (consumidor final, sin correo, etc.)
        if (d.kind === 'FACTURA' && d.autoPrint && d.xml) {
            await this.safePrint({
                documentId: d.documentId,
                companyId: d.companyId,
                establishment: String(d.number ?? '').slice(0, 3) || '001',
                label: `FACTURA ${d.number}`,
                build: () => buildPrintPayload(d.xml, d.authorizedAt, 'FULL', {
                    qualityByCode: d.qualityByCode,
                    sellerName: d.sellerName,
                    sellerIdentification: d.sellerIdentification,
                }),
            });
        }

        const isInvoice = d.kind === 'FACTURA';
        const type = isInvoice ? 'INVOICE_AUTHORIZED' : 'CREDIT_NOTE_AUTHORIZED';
        const dedupeKey = `doc-auth:${d.documentId}`;

        const prev = await this.logs.findOne({ where: { dedupeKey } });
        if (prev && (prev.status === 'SENT' || prev.status === 'SKIPPED')) return;

        const email = String(d.buyerEmail ?? '').trim();
        const skipReason =
            d.buyerIdNumber === FINAL_CONSUMER ? 'Consumidor final'
            : !email ? 'Sin correo del comprador'
            : !EMAIL_RE.test(email) ? 'Correo inválido'
            : null;

        const log = prev ?? this.logs.create({
            dedupeKey,
            type,
            channel: 'EMAIL',
            recipient: email || '-',
            message: `${d.kind} ${d.number}`,
        });

        if (skipReason) {
            log.status = 'SKIPPED';
            log.errorMessage = skipReason;
            await this.save(log);
            return;
        }

        try {
            await this.mail.send({
                companyId: d.companyId,
                type,
                to: email,
                payload: {
                    number: d.number,
                    accessKey: d.accessKey,
                    authorizationNumber: d.authorizationNumber,
                    issueDate: d.issueDate,
                    buyerName: d.buyerName,
                    total: d.total,
                    xml: d.xml,
                    reason: d.reason,
                    modified: d.modified,
                    qualityByCode: d.qualityByCode,
                    sellerName: d.sellerName,
                    sellerIdentification: d.sellerIdentification,
                },
            });
            log.status = 'SENT';
            log.sentAt = new Date();
            log.errorMessage = undefined;
            await this.save(log);
        } catch (e: any) {
            log.status = 'FAILED';
            log.errorMessage = e?.message?.slice(0, 500);
            await this.save(log);
            const permanent = e instanceof MailConfigMissingError || (e instanceof MailSendError && e.permanent);
            if (!permanent) throw e;
            this.logger.error(`No se pudo enviar ${d.kind} ${d.number}: ${e.message}`);
        }
    }

    /** Dos entregas simultáneas del mismo evento: la segunda choca con el índice único de dedupeKey. */
    private async save(log: NotificationLog) {
        try { await this.logs.save(log); }
        catch (e: any) { if (e?.code !== '23505') throw e; }
    }
}