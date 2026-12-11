import { Injectable } from '@nestjs/common';
import { KafkaConsumerService } from '../../kafka/kafka.consumer';
import { OrderInvoicingService } from '../services/order-invoicing.service';

const TOPICS = {
    INVOICE_EMISSION_REQUESTED_CORE: 'ms.order.core.invoice.emission.requested',
} as const;

@Injectable()
export class OrderInvoicingEventsListener {
    constructor(
        private readonly invoicing: OrderInvoicingService,
        private readonly kafkaConsumer: KafkaConsumerService,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(
            TOPICS.INVOICE_EMISSION_REQUESTED_CORE,
            (eventType, data) => this.handle(eventType, data),
        );
    }

    private async handle(eventType: string, data: any) {
        console.log(`🧾 [${eventType}] Orden #${data?.order_id}${data?.is_resend ? ' (reenvío)' : ''}`);
        await this.invoicing.process(data);   // ← antes: register
    }
}