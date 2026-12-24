import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ShopifyCredentialsGatewayController } from './shopify-credentials/shopify-credentials.controller';
import { ShopifySyncServiceClient } from '../common/microservices/shopify-sync-service-client';
import { ShopifyCredentialsGatewayService } from './shopify-credentials/shopify-credentials.service';
import { AuthModule } from '../common/auth/auth.module';
import { ShopifyProductsGatewayService } from './shopify-products/shopify-products.service';
import { ShopifyProductsGatewayController } from './shopify-products/shopify-products.controller';
import { ShopifyOrdersGatewayController } from './shopify-orders/shopify-orders.controller';
import { ShopifyOrdersGatewayService } from './shopify-orders/shopify-orders.service';
import { ShopifyWebhooksGatewayController } from './shopify-webhooks/shopify-webhooks.controller';
import { ShopifyWebhooksGatewayService } from './shopify-webhooks/shopify-webhooks.service';
import { ShopifyWebhooksReceiverController } from './shopify-webhooks/shopify-webhooks-receiver.controller';

@Module({
    imports: [
        ClientsModule.register([
            {
                name: 'SHOPIFY_SYNC_SERVICE',
                transport: Transport.RMQ,
                options: {
                    urls: [process.env.RABBIT_URL || 'amqp://rabbitmq:5672'],
                    queue: 'shopify_sync_queue', // ⚠️ debe ser igual a la cola de main.ts del MS
                    queueOptions: { durable: true },
                },
            },
        ]),
        AuthModule,
    ],
    controllers: [ShopifyCredentialsGatewayController, ShopifyProductsGatewayController, ShopifyOrdersGatewayController, ShopifyWebhooksGatewayController, ShopifyWebhooksReceiverController],
    providers: [ShopifySyncServiceClient, ShopifyCredentialsGatewayService, ShopifyProductsGatewayService, ShopifyOrdersGatewayService, ShopifyWebhooksGatewayService,],
})
export class ShopifySyncModule { }
