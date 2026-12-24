import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifyOrdersService, type OrderListQuery } from '../services/shopify-orders.service';
import { ShopifyWebhooksService, type IncomingWebhook } from '../services/shopify-webhooks.service';
import { ShopifyOrdersSyncService } from '../services/shopify-orders-sync.service';
import { FulfillInput, ShopifyOrderActionsService } from '../services/shopify-order-actions.service';

type Base = { companyId: string; environment: ShopifyEnvironment };

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class ShopifyOrdersController {
    constructor(
        private readonly orders: ShopifyOrdersService,
        private readonly webhooks: ShopifyWebhooksService,
        private readonly sync: ShopifyOrdersSyncService,
        private readonly actions: ShopifyOrderActionsService
    ) { }

    @MessagePattern({ cmd: 'shopifyOrders.list' })
    list(@Payload() d: Base & OrderListQuery) {
        return this.orders.list(d.companyId, d.environment, d);
    }

    @MessagePattern({ cmd: 'shopifyWebhooks.register' })
    async register(@Payload() d: Base) {
        console.log('[shopifyWebhooks.register] inicio', {
            companyId: d?.companyId,
            environment: d?.environment,
        });

        try {
            const result = await this.webhooks.register(d.companyId, d.environment);
            console.log('[shopifyWebhooks.register] exito:', result);
            return result;
        } catch (error) {
            console.error('[shopifyWebhooks.register] error:', error);
            throw error;
        }
    }

    @MessagePattern({ cmd: 'shopifyWebhooks.status' })
    status(@Payload() d: Base) {
        return this.webhooks.status(d.companyId, d.environment);
    }

    @MessagePattern({ cmd: 'shopifyWebhooks.receive' })
    receive(@Payload() d: IncomingWebhook) {
        return this.webhooks.receive(d);
    }
    @MessagePattern({ cmd: 'shopifyOrders.sync' })
    syncNow(@Payload() d: Base) {
        return this.sync.sync(d.companyId, d.environment);
    }

    @MessagePattern({ cmd: 'shopifyOrders.syncStatus' })
    syncStatus(@Payload() d: Base) {
        return this.sync.status(d.companyId, d.environment);
    }
    @MessagePattern({ cmd: 'shopifyOrders.detail' })
    detail(@Payload() d: Base & { orderId: string }) {
        return this.actions.detail(d.companyId, d.environment, d.orderId);
    }

    @MessagePattern({ cmd: 'shopifyOrders.confirmPayment' })
    confirmPayment(@Payload() d: Base & { orderId: string; userId: string }) {
        return this.actions.confirmPayment(d.companyId, d.environment, d.orderId, d.userId);
    }

    @MessagePattern({ cmd: 'shopifyOrders.fulfill' })
    async fulfill(@Payload() d: Base & { orderId: string; userId: string; input: FulfillInput }) {
        return this.actions.fulfill(
            d.companyId,
            d.environment,
            d.orderId,
            d.userId,
            d.input,
        );
    }
}