import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DocumentsModule } from '../documents/documents.module';
import { SalesOrdersController } from './controllers/sales-orders.controller';
import { SalesOrder, SalesOrderLine, SalesOrderPayment } from './entities/sales-order.entity';
import { SalesOrdersService } from './services/sales-orders.service';

@Module({
    imports: [TypeOrmModule.forFeature([SalesOrder, SalesOrderLine, SalesOrderPayment]), DocumentsModule],
    controllers: [SalesOrdersController],
    providers: [SalesOrdersService],
})
export class SalesOrdersModule { }