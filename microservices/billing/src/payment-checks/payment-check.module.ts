import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SriDocument } from '../sri-documents/entities/sri-document.entity'; // ajusta ruta
import { Receipt } from '../receipts/entities/receipt.entity';               // ajusta ruta
import { PaymentCheck } from './entities/payment-check.entity';
import { PaymentChecksController } from './controllers/payment-check.controller';
import { PaymentChecksService } from './services/payment-check.service';

@Module({
  imports: [TypeOrmModule.forFeature([PaymentCheck, SriDocument, Receipt])],
  controllers: [PaymentChecksController],
  providers: [PaymentChecksService],
  exports: [PaymentChecksService],
})
export class PaymentChecksModule {}