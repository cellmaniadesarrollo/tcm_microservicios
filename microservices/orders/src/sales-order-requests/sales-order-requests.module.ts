import { Module } from '@nestjs/common';
import { SalesOrderRequestsListener } from './sales-order-requests.listener';

@Module({
    providers: [SalesOrderRequestsListener],
    exports: [SalesOrderRequestsListener],
})
export class SalesOrderRequestsModule { }