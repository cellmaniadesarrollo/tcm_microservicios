// shopify-webhooks/shopify-webhooks.service.ts
import { Injectable } from '@nestjs/common';
import { ShopifySyncServiceClient } from '../../common/microservices/shopify-sync-service-client';

type UserCtx = { userId: string; companyId: string; branchId?: string };
type Env = 'development' | 'production';

@Injectable()
export class ShopifyWebhooksGatewayService {
    constructor(private readonly shopify: ShopifySyncServiceClient) { }

    register(environment: Env, user: UserCtx) {
        return this.shopify.send('shopifyWebhooks.register', { companyId: user.companyId, environment }, 30000);
    }

    status(environment: Env, user: UserCtx) {
        return this.shopify.send('shopifyWebhooks.status', { companyId: user.companyId, environment }, 20000);
    }

    /** Sin usuario: lo llama Shopify. Timeout corto, Shopify espera respuesta en pocos segundos. */
    receive(payload: {
        credentialId: string; topic: string; shopDomain: string; eventId: string; hmac: string; rawBody: string;
    }) {
        return this.shopify.send('shopifyWebhooks.receive', payload, 4000);
    }
}