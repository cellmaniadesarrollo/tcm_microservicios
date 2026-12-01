import { Global, Module } from '@nestjs/common';
import { KafkaConsumerService } from './kafka.consumer';
import { KafkaProducerService } from './kafka.producer';
import { KafkaListenersOrchestrator } from './kafka-listeners.orchestrator';
import { CompaniesModule } from '../companies/companies.module';
import { ProductsReplicaModule } from '../products-replica/products-replica.module';
import { LotsReplicaModule } from '../lots-replica/lots-replica.module';

@Global()
@Module({
    imports: [
        CompaniesModule,
        ProductsReplicaModule,
        LotsReplicaModule,

    ],
    providers: [KafkaProducerService, KafkaConsumerService, KafkaListenersOrchestrator],
    exports: [KafkaProducerService, KafkaConsumerService],
})
export class KafkaModule { }