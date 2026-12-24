import { Global, Module } from '@nestjs/common';
import { KafkaConsumerService } from './kafka.consumer';
import { KafkaProducerService } from './kafka.producer';
import { KafkaListenersOrchestrator } from './kafka-listeners.orchestrator';
import { CompaniesModule } from '../companies/companies.module';
import { ProductsReplicaModule } from '../products-replica/products-replica.module';
import { LotsReplicaModule } from '../lots-replica/lots-replica.module';
import { ShopifyPublishRequestsModule } from '../shopify-publish-requests/shopify-publish-requests.module';

@Global()
@Module({
    imports: [
        CompaniesModule,
        ProductsReplicaModule,
        LotsReplicaModule,
        ShopifyPublishRequestsModule,
    ],
    providers: [KafkaProducerService, KafkaConsumerService, KafkaListenersOrchestrator],
    exports: [KafkaProducerService, KafkaConsumerService],
})
export class KafkaModule { }
