import { Module } from '@nestjs/common';
import { LotReplica } from '../lots-replica/entities/lot-replica.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrderInvoicingService } from './services/order-invoicing.service';
import { OrderInvoicingEventsListener } from './listeners/order-invoicing-events.listener';
import { OrderInvoiceRequest } from './entities/order-invoice-request.entity';

@Module({
    imports: [TypeOrmModule.forFeature([OrderInvoiceRequest, LotReplica])],
    providers: [OrderInvoicingService, OrderInvoicingEventsListener],
    exports: [OrderInvoicingEventsListener, OrderInvoicingService],
})
export class OrderInvoicingModule {

}
