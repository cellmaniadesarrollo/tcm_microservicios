import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProductsReplicaModule } from '../products-replica/products-replica.module';
import { ShopifyProductLink } from '../shopify-products/entities/shopify-product-link.entity';
import { ShopifyProductsModule } from '../shopify-products/shopify-products.module';
import { PublishRequest } from './entities/publish-request.entity';
import { PublishRequestsListener } from './listeners/publish-requests.listener';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { PublishRequestsWorker } from './services/publish-requests.worker';

@Module({
    imports: [
        TypeOrmModule.forFeature([PublishRequest, ShopifyProductLink]),
        ProductsReplicaModule,
        ShopifyProductsModule,
        AwsS3Module,
    ],
    providers: [PublishRequestsListener, PublishRequestsWorker],
    exports: [PublishRequestsListener],
})
export class ShopifyPublishRequestsModule { }
