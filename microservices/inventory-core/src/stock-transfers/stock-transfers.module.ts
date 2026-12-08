// src/stock-transfers/stock-transfers.module.ts
// Paso 1: solo registra las entidades. Service y controller se agregan en el paso 2.
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { SequencesModule } from '../common/sequences/sequences.module';
import { StockModule } from '../stock/stock.module';
import { StockTransfersController } from './controllers/stock-transfers.controller';
import { StockTransferAttachment } from './entities/stock-transfer-attachment.entity';
import { StockTransferLineUnit } from './entities/stock-transfer-line-unit.entity';
import { StockTransferLine } from './entities/stock-transfer-line.entity';
import { StockTransfer } from './entities/stock-transfer.entity';
import { StockTransfersService } from './services/stock-transfers.service';

@Module({
    imports: [
        TypeOrmModule.forFeature([StockTransfer, StockTransferLine, StockTransferLineUnit, StockTransferAttachment]),
        StockModule,
        SequencesModule,
        AuditLogModule,
        AwsS3Module,
    ],
    controllers: [StockTransfersController],
    providers: [StockTransfersService],
})
export class StockTransfersModule { }