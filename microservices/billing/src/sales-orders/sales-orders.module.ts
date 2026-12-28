import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { DocumentsModule } from '../documents/documents.module';
import { SalesOrdersController } from './controllers/sales-orders.controller';
import { SalesOrder, SalesOrderLine, SalesOrderPayment } from './entities/sales-order.entity';
import { SalesOrdersService } from './services/sales-orders.service';

@Module({
    imports: [
        TypeOrmModule.forFeature([SalesOrder, SalesOrderLine, SalesOrderPayment]),
        DocumentsModule,
        AwsS3Module,
    ],
    controllers: [SalesOrdersController],
    providers: [SalesOrdersService],
})
export class SalesOrdersModule { }