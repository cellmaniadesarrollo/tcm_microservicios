import { Injectable } from '@nestjs/common';
import { BillingServiceClient } from '../common/microservices/billing-service-client';
import {
    AddOrderPaymentDto, CreateSalesOrderDto, OrderLineDto,
} from './dto/sales-order-gateway.dto';

/** Billing consulta inventario dentro de estas llamadas: necesita más margen. */
const TIMEOUT = 30_000;

export interface UserCtx { userId: string; companyId: string }

@Injectable()
export class SalesOrdersService {
    constructor(private readonly billing: BillingServiceClient) { }

    private send(cmd: string, user: UserCtx, data: Record<string, any> = {}) {
        return this.billing.send(`sales_order.${cmd}`, { ...data, user }, TIMEOUT);
    }

    list(user: UserCtx) {
        return this.send('list', user);
    }

    findOne(id: string, user: UserCtx) {
        return this.send('get', user, { id });
    }

    create(dto: CreateSalesOrderDto, user: UserCtx) {
        return this.send('create', user, { dto });
    }

    addPayment(id: string, dto: AddOrderPaymentDto, user: UserCtx) {
        return this.send('add_payment', user, { id, dto });
    }

    voidPayment(id: string, paymentId: string, reason: string, user: UserCtx) {
        return this.send('void_payment', user, { id, paymentId, reason });
    }

    linkProduct(id: string, lineId: string, productId: string, user: UserCtx) {
        return this.send('link_product', user, { id, lineId, productId });
    }

    changeProduct(id: string, lineId: string, dto: OrderLineDto, user: UserCtx) {
        return this.send('change_product', user, { id, lineId, dto });
    }

    cancel(id: string, user: UserCtx) {
        return this.send('cancel', user, { id });
    }
}