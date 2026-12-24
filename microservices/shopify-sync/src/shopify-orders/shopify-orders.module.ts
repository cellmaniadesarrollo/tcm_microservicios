import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductReplica } from '../products-replica/entities/product-replica.entity';
import { ShopifyClientModule } from '../shopify-client/shopify-client.module';
import { ShopifyCredentialsModule } from '../shopify-credentials/shopify-credentials.module';
import { ShopifyOrdersController } from './controllers/shopify-orders.controller';
import { ShopifyOrder } from './entities/shopify-order.entity';
import { ShopifyOrderLine } from './entities/shopify-order-line.entity';
import { ShopifyWebhookEvent } from './entities/shopify-webhook-event.entity';
import { ShopifyOrdersService } from './services/shopify-orders.service';
import { ShopifyWebhooksService } from './services/shopify-webhooks.service';
import { ShopifyOrdersSyncService } from './services/shopify-orders-sync.service';
import { ShopifySyncState } from './entities/shopify-sync-state.entity';
import { ShopifyOrderActionsService } from './services/shopify-order-actions.service';

@Module({
    imports: [
        TypeOrmModule.forFeature([ShopifyOrder, ShopifyOrderLine, ShopifyWebhookEvent, ProductReplica, ShopifySyncState,]),
        ShopifyClientModule,
        ShopifyCredentialsModule,


    ],
    controllers: [ShopifyOrdersController],
    providers: [ShopifyOrdersService, ShopifyWebhooksService, ShopifyOrdersSyncService,
        ShopifyOrderActionsService
    ],
})
export class ShopifyOrdersModule { }