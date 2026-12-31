import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReceiptsService } from './receipts.service';
import { ReceiptsController } from './receipts.controller';
import { ReceiptDocumentType } from '../catalogs/entities/receipt-document-type.entity';
import { Receipt } from './entities/receipt.entity';
import { ReceiptLine } from './entities/receipt-line.entity';
import { ReceiptAttachment } from './entities/receipt-attachment.entity';
import { ReceiptPayment } from './entities/receipt-payment.entity';
import { SupplierProductCode } from './entities/supplier-product-code.entity';
import { CompanySequence } from '../common/sequences/entities/company-sequence.entity';
import { StockUnitSerial } from '../stock/entities/stock-unit-serial.entity';
import { StockModule } from '../stock/stock.module';
import { CompaniesModule } from '../companies/companies.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { SequencesModule } from '../common/sequences/sequences.module';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { SriModule } from '../sri/sri.module';
import { LabelsModule } from '../labels/labels.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ReceiptInstallationPriceService } from './services/receipt-installation-price.service';
import { ReceiptShopifyService } from './services/receipt-shopify.service';
import { PrintJobsModule } from '../print-jobs/print-jobs.module';
import { ReservationsModule } from '../reservations/reservations.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ReceiptDocumentType, Receipt, ReceiptLine, CompanySequence,
      StockUnitSerial, ReceiptAttachment, ReceiptPayment, SupplierProductCode,
    ]),
    StockModule, CompaniesModule, AuditLogModule, SequencesModule,
    AwsS3Module, SriModule, LabelsModule, OutboxModule, PrintJobsModule,
    ReservationsModule
  ],
  controllers: [ReceiptsController],
  providers: [ReceiptsService, ReceiptInstallationPriceService, ReceiptShopifyService],
  exports: [ReceiptsService],
})
export class ReceiptsModule { }