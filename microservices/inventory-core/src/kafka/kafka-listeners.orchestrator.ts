// src/kafka/kafka-listeners.orchestrator.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { KafkaConsumerService } from './kafka.consumer';
import { UsersEventsListener } from '../users-employees-events/users-events.listener';
import { OrdersEventsListener } from '../orders-relay/orders-events.listener';
import { SpareCancellationsEventsListener } from '../spare-cancellations/listeners/spare-cancellations-events.listener';
import { CatalogsEventsListener } from '../devices-replica/devices-events.listener';
// import { CompaniesEventsListener } from '../companies/companies-events.listener'; 
// import { CustomersEventsListener } from '../customers-events/customers-events.listener';
// import { SpareAssignmentsEventsListener } from '../spare-assignments/spare-assignments-events.listener';
// import { ReportingHubEventsListener } from '../reporting-hub/reporting-hub-events.listener';
// import { InvoicesEventsListener } from '../invoices/invoices-events.listener';
import { PartRequestEventsListener } from '../incoming-spares/listeners/part-request-events.listener';

@Injectable()
export class KafkaListenersOrchestrator implements OnModuleInit {
    constructor(
        private readonly kafkaConsumer: KafkaConsumerService,
        // private readonly companiesListener: CompaniesEventsListener,
        private readonly usersListener: UsersEventsListener,
        private readonly ordersListener: OrdersEventsListener,
        private readonly spareCancellationsListener: SpareCancellationsEventsListener,
        // private readonly customersListener: CustomersEventsListener,
        // private readonly spareAssignmentsListener: SpareAssignmentsEventsListener,
        // private readonly reportingHubListener: ReportingHubEventsListener,
        // private readonly invoicesListener: InvoicesEventsListener,
        private readonly catalogsListener: CatalogsEventsListener,
        private readonly partRequestListener: PartRequestEventsListener,
    ) { }

    async onModuleInit() {
        await this.kafkaConsumer.connect();
        // try { this.companiesListener.registerHandlers(); }
        // catch (e) { console.error('❌ Companies handler error :', e); }

        try { this.usersListener.registerHandlers(); }
        catch (e) { console.error('❌ Users handler error: ', e); }

        try { this.ordersListener.registerHandlers(); }
        catch (e) { console.error('❌ Orders handler error: ', e); }

        try { this.spareCancellationsListener.registerHandlers(); }
        catch (e) { console.error('❌ SpareCancellations handler error: ', e); }
        // try { this.customersListener.registerHandlers(); }
        // catch (e) { console.error('❌ Customers handler error:', e); }

        // try { this.spareAssignmentsListener.registerHandlers(); }
        // catch (e) { console.error('❌ SpareAssignments handler error:', e); }

        // try { this.reportingHubListener.registerHandlers(); }
        // catch (e) { console.error('❌ ReportingHub handler error:', e); }

        // try { this.invoicesListener.registerHandlers(); }
        // catch (e) { console.error('❌ Invoices handler error:', e); }

        try { this.catalogsListener.registerHandlers(); }
        catch (e) { console.error('❌ Catalogs handler error:', e); }

        try { this.partRequestListener.registerHandlers(); }
        catch (e) { console.error('❌ PartRequest handler error:', e); }

        await this.kafkaConsumer.start();
    }
}