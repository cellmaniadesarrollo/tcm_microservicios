// shopify-orders/shopify-orders.service.ts
import { Injectable } from '@nestjs/common';
import { ShopifySyncServiceClient } from '../../common/microservices/shopify-sync-service-client';
import { ListShopifyOrdersQueryDto } from './dto/list-shopify-orders-query.dto';
import { FulfillShopifyOrderDto } from './dto/fulfill-shopify-order.dto';
type Env = 'development' | 'production'
@Injectable()
export class ShopifyOrdersGatewayService {
    constructor(private readonly shopify: ShopifySyncServiceClient) { }

    list(q: ListShopifyOrdersQueryDto, user: { companyId: string }) {
        return this.shopify.send('shopifyOrders.list', { ...q, companyId: user.companyId });
    }
    sync(environment: 'development' | 'production', user: { companyId: string }) {
        return this.shopify.send('shopifyOrders.sync', { companyId: user.companyId, environment }, 60000);
    }

    syncStatus(environment: 'development' | 'production', user: { companyId: string }) {
        return this.shopify.send('shopifyOrders.syncStatus', { companyId: user.companyId, environment }, 10000);
    }


    detail(orderId: string, environment: Env, user: { companyId: string }) {
        return this.shopify.send('shopifyOrders.detail', { companyId: user.companyId, environment, orderId }, 15000);
    }

    confirmPayment(orderId: string, environment: Env, user: { companyId: string; userId: string }) {
        return this.shopify.send(
            'shopifyOrders.confirmPayment',
            { companyId: user.companyId, userId: user.userId, environment, orderId },
            45000,
        );
    }

    fulfill(orderId: string, environment: Env, dto: FulfillShopifyOrderDto, user: { companyId: string; userId: string }) {
        return this.shopify.send(
            'shopifyOrders.fulfill',
            { companyId: user.companyId, userId: user.userId, environment, orderId, input: dto },
            45000,
        );
    }
}