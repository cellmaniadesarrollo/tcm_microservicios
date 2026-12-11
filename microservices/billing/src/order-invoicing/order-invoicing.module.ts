import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LotReplica } from '../lots-replica/entities/lot-replica.entity';
import { ServiceEntity } from '../services-catalog/entities/service.entity';
import { ServiceTypeEntity } from '../services-catalog/entities/service-type.entity';
import { OrderInvoicingService } from './services/order-invoicing.service';
import { OrderInvoicingEventsListener } from './listeners/order-invoicing-events.listener';
import { OrderInvoiceRequest } from './entities/order-invoice-request.entity';
import { SriDocument } from '../sri-documents/entities/sri-document.entity';
import { SriDocumentLink } from '../sri-documents/entities/sri-document-link.entity';
import { OrderInvoiceBuilder } from './services/order-invoice.builder';
import { OrderServicesCatalog } from './services/order-services.catalog';
import { SriDocumentsModule } from '../sri-documents/sri-documents.module';
import { BillingDataReplica } from '../clients-replica/entities/billing-data-replica.entity';
import { OrderInvoiceReporterModule } from './order-invoice-reporter.module';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            OrderInvoiceRequest,
            SriDocumentLink,
            SriDocument,
            LotReplica,
            BillingDataReplica,
            ServiceEntity,
            ServiceTypeEntity,
        ]),
        SriDocumentsModule,
        OrderInvoiceReporterModule,
    ],
    providers: [
        OrderInvoicingService,
        OrderInvoicingEventsListener,
        OrderInvoiceBuilder,
        OrderServicesCatalog,
    ],
    exports: [
        OrderInvoicingEventsListener,
        OrderInvoicingService,
    ],
})
export class OrderInvoicingModule { }