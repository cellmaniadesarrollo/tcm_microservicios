import { Injectable, OnModuleInit } from '@nestjs/common';
import { KafkaConsumerService } from './kafka.consumer';
import { CompaniesEventsListener } from '../companies/companies-events.listener';
//import { UsersEventsListener } from '../users-employees-events/users-events.listener';
import { OrdersEventsListener } from '../orders-relay/orders-events.listener';
import { CustomersEventsListener } from '../customers-events/listeners/customers-events.listener';
import { ReferralsEventsListener } from '../referrals/referrals-events.listener';
import { BillingEventsListener } from '../billing-events/billing-events.listener';

@Injectable()
export class KafkaListenersOrchestrator implements OnModuleInit {
    constructor(
        private readonly kafkaConsumer: KafkaConsumerService,
        private readonly companiesListener: CompaniesEventsListener,
        // private readonly usersListener: UsersEventsListener,
        private readonly ordersListener: OrdersEventsListener,
        private readonly customersListener: CustomersEventsListener,
        private readonly referralsListener: ReferralsEventsListener,
        private readonly billingListener: BillingEventsListener,
    ) { }

    async onModuleInit() {
        try { this.companiesListener.registerHandlers(); }
        catch (e) { console.error('❌ Companies handler error :', e); }

        // try { this.usersListener.registerHandlers(); }
        // catch (e) { console.error('❌ Users handler error: ', e); }

        try { this.ordersListener.registerHandlers(); }
        catch (e) { console.error('❌ Orders handler error: ', e); }

        try { this.customersListener.registerHandlers(); }
        catch (e) { console.error('❌ Customers handler error:', e); }

        try { this.referralsListener.registerHandlers(); }
        catch (e) { console.error('❌ Referrals handler error:', e); }

        try { this.billingListener.registerHandlers(); }
        catch (e) { console.error('❌ Billing handler error:', e); }

        await this.kafkaConsumer.start();
    }
}