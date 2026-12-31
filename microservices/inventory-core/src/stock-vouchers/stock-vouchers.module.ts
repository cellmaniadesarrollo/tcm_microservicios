import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { SequencesModule } from '../common/sequences/sequences.module';
import { CompaniesModule } from '../companies/companies.module';
import { StockModule } from '../stock/stock.module';
import { StockMovementReason } from './entities/stock-movement-reason.entity';
import { StockVoucherLineUnit } from './entities/stock-voucher-line-unit.entity';
import { StockVoucherLine } from './entities/stock-voucher-line.entity';
import { StockVoucher } from './entities/stock-voucher.entity';
import { StockVouchersController } from './stock-vouchers.controller';
import { StockVouchersService } from './stock-vouchers.service';
import { StockVoucherAttachment } from './entities/stock-voucher-attachment.entity';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { OutboxModule } from '../outbox/outbox.module';
import { SpareCancellationsModule } from '../spare-cancellations/spare-cancellations.module';
import { StockVouchersCancellationController } from './stock-vouchers-cancellation.controller';
import { StockVoucherReview } from './entities/stock-voucher-review.entity';
import { StockVoucherReviewAttachment } from './entities/stock-voucher-review-attachment.entity';
import { StockVoucherTransfer } from './entities/stock-voucher-transfer.entity';
import { ClientsModule, Transport } from '@nestjs/microservices';

@Module({
  imports: [
    TypeOrmModule.forFeature([StockMovementReason, StockVoucher, StockVoucherLine, StockVoucherLineUnit, StockVoucherAttachment, StockVoucherReview, StockVoucherReviewAttachment, StockVoucherTransfer]),
    CompaniesModule,   // MainBranchService
    StockModule,       // StockService
    SequencesModule,
    AuditLogModule,
    AwsS3Module,
    OutboxModule,
    SpareCancellationsModule,
    ClientsModule.register([
      {
        name: 'SPARE_BILLING',
        transport: Transport.RMQ,
        options: {
          urls: [process.env.RABBIT_URL || 'amqp://rabbitmq:5672'],
          queue: 'orders_spare_billing_queue',
          queueOptions: { durable: true },
          persistent: true,
        },
      },
    ]),

  ],
  controllers: [StockVouchersController, StockVouchersCancellationController],
  providers: [StockVouchersService],
  exports: [StockVouchersService],
})
export class StockVouchersModule { }