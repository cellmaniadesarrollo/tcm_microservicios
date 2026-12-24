// src/kafka/kafka-listeners.orchestrator.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { KafkaConsumerService } from './kafka.consumer';
import { CompaniesEventsListener } from '../companies/companies-events.listener';
import { ProductsEventsListener } from '../products-replica/products-events.listener';
import { LotsEventsListener } from '../lots-replica/listeners/lots-events.listener';
import { PublishRequestsListener } from '../shopify-publish-requests/listeners/publish-requests.listener';

@Injectable()
export class KafkaListenersOrchestrator implements OnModuleInit {
    constructor(
        private readonly kafkaConsumer: KafkaConsumerService,
        private readonly companiesListener: CompaniesEventsListener,
        private readonly productsListener: ProductsEventsListener,
        private readonly lotsListener: LotsEventsListener,
        private readonly publishListener: PublishRequestsListener,
    ) { }

    async onModuleInit() {
        await this.kafkaConsumer.connect();

        try { this.companiesListener.registerHandlers(); }
        catch (e) { console.error('❌ Companies handler error:', e); }

        try { this.productsListener.registerHandlers(); }
        catch (e) { console.error('❌ Products handler error:', e); }

        try { this.lotsListener.registerHandlers(); }
        catch (e) { console.error('❌ Lots handler error:', e); }

        try { this.publishListener.registerHandlers(); }
        catch (e) { console.error('❌ Publish requests handler error:', e); }
    }
}
