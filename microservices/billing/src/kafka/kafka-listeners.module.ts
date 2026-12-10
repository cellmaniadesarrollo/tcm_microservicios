import { Module } from '@nestjs/common';
import { KafkaListenersOrchestrator } from './kafka-listeners.orchestrator';
import { CompaniesModule } from '../companies/companies.module';
import { UsersEmployeesEventsModule } from '../users-employees-events/users-employees-events.module';
import { ProductsReplicaModule } from '../products-replica/products-replica.module';
import { LotsReplicaModule } from '../lots-replica/lots-replica.module';
import { ClientsReplicaModule } from '../clients-replica/clients-replica.module';
import { OrderInvoicingModule } from '../order-invoicing/order-invoicing.module';

@Module({
    imports: [
        CompaniesModule, UsersEmployeesEventsModule, ProductsReplicaModule,
        LotsReplicaModule, ClientsReplicaModule, OrderInvoicingModule,
    ],
    providers: [KafkaListenersOrchestrator],
})
export class KafkaListenersModule { }