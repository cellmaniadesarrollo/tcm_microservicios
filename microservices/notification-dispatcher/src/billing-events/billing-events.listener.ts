import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KafkaConsumerService } from '../kafka/kafka.consumer';
import { MailService } from '../mail/services/mail.service';
import { MailConfigMissingError, MailSendError } from '../mail/types/mail.types';
import { NotificationLog } from '../notifications/entities/notification-log.entity';

const TOPIC = 'ms.billing.document.authorized';
const FINAL_CONSUMER = '9999999999999';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class BillingEventsListener {
    private readonly logger = new Logger(BillingEventsListener.name);

    constructor(
        private readonly mail: MailService,
        private readonly kafkaConsumer: KafkaConsumerService,
        @InjectRepository(NotificationLog) private readonly logs: Repository<NotificationLog>,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(TOPIC, async (eventType, data) => {
            this.logger.log(`🧾 [${eventType}] ${data?.kind} ${data?.number}`);
            await this.handle(data);
        });
        this.logger.log('📡 Handler de documentos autorizados registrado');
    }

    private async handle(d: any) {
        if (!d?.documentId || !d?.companyId) return;

        // La NC no sale antes que su factura. handle() es idempotente por dedupeKey:
        // si la factura ya quedó SENT o SKIPPED, retorna sin hacer nada.
        if (d.kind === 'NOTA_CREDITO' && d.invoice) {
            await this.handle(d.invoice);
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
            // Sin config o error permanente: reintentar no ayuda.
            // Lo demás se relanza para el reintento del consumer.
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