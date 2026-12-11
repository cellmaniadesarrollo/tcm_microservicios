import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrderInvoiceReporter } from './services/order-invoice.reporter';
import { OrderInvoiceRequest } from './entities/order-invoice-request.entity';
import { SriDocument } from '../sri-documents/entities/sri-document.entity';
import { SriDocumentLink } from '../sri-documents/entities/sri-document-link.entity';

@Module({
    imports: [TypeOrmModule.forFeature([OrderInvoiceRequest, SriDocument, SriDocumentLink])],
    providers: [OrderInvoiceReporter],
    exports: [OrderInvoiceReporter],
})
export class OrderInvoiceReporterModule { }