import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShopifyProductLink } from './entities/shopify-product-link.entity';
import { ShopifyClientModule } from '../shopify-client/shopify-client.module';
import { ProductsReplicaModule } from '../products-replica/products-replica.module';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ShopifyProductsController } from './controllers/shopify-products.controller';
import { ShopifyProductsService } from './services/shopify-products.service';
import { InventoryStockService } from './services/inventory-stock.service';
import { PublishRequest } from '../shopify-publish-requests/entities/publish-request.entity';
import { ShopifyCredentialsModule } from '../shopify-credentials/shopify-credentials.module';
import { AwsS3Module } from '../aws-s3/aws-s3.module';

@Module({
    imports: [
        TypeOrmModule.forFeature([ShopifyProductLink, PublishRequest]),
        ShopifyClientModule,
        ProductsReplicaModule,
        AwsS3Module,
        ClientsModule.register([
            {
                name: 'INVENTORY_SYNC',
                transport: Transport.RMQ,
                options: {
                    urls: [process.env.RABBIT_URL || 'amqp://rabbitmq:5672'],
                    queue: 'inventory_core_queue_sync',
                    queueOptions: { durable: true },
                    persistent: true,
                },
            },
        ]),
        ShopifyCredentialsModule
    ],
    controllers: [ShopifyProductsController],
    providers: [ShopifyProductsService, InventoryStockService],
    exports: [ShopifyProductsService],
})
export class ShopifyProductsModule { }

