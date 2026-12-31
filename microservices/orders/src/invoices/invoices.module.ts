//microservices\orders\src\invoices\invoices.module.ts
import { Module } from '@nestjs/common';
import { InvoicesService } from './invoices.service';
import { InvoicesController } from './invoices.controller';
import { BroadcastModule } from '../broadcast/broadcast.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrderExtraService } from '../order-extras/entities/order-extra-service.entity';
import { OrderFinding } from '../order-findings/entities/order-finding.entity';
import { OrderInvoice } from './entities/order-invoice.entity';
import { InvoicesEventsListener } from './invoices-events.listener';
import { OrderInvoiceBatch } from './entities/order-invoice-batch.entity';
import { SpareBillingController } from './spare-billing.controller';
import { SpareBillingService } from './spare-billing.service';
import { SpareAssignmentsModule } from '../spare-assignments/spare-assignments.module';

@Module({

  imports: [BroadcastModule, TypeOrmModule.forFeature([OrderExtraService, OrderFinding, OrderInvoice, OrderInvoiceBatch]),
    SpareAssignmentsModule],
  controllers: [InvoicesController, SpareBillingController],
  providers: [InvoicesService, InvoicesEventsListener, SpareBillingService],
  exports: [InvoicesService, InvoicesEventsListener]
})
export class InvoicesModule { }
