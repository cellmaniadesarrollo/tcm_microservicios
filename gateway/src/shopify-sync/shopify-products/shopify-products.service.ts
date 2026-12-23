//src\shopify-sync\shopify-products\shopify-products.service.ts
import { Injectable } from '@nestjs/common';
import { ShopifySyncServiceClient } from '../../common/microservices/shopify-sync-service-client';
import { ListShopifyProductsQueryDto } from './dto/list-shopify-products-query.dto';
import { SearchShopifyProductsQueryDto } from '../dto/search-shopify-products-query.dto';
import { PublishShopifyProductDto } from './dto/publish-shopify-product.dto';

type UserCtx = { userId: string; companyId: string; branchId?: string };
type Env = 'development' | 'production';

@Injectable()
export class ShopifyProductsGatewayService {
    constructor(private readonly shopify: ShopifySyncServiceClient) { }

    list(q: ListShopifyProductsQueryDto, user: UserCtx) {
        return this.shopify.send('shopifyProducts.list', { ...q, companyId: user.companyId });
    }

    publish(productId: string, environment: Env, files: unknown[], user: UserCtx) {
        // 60 s: incluye subida de imágenes y la mutación en Shopify
        return this.shopify.send(
            'shopifyProducts.publish',
            { companyId: user.companyId, userId: user.userId, productId, environment, files },
            60000,
        );
    }

    unpublish(productId: string, environment: Env, user: UserCtx) {
        return this.shopify.send(
            'shopifyProducts.unpublish',
            { companyId: user.companyId, userId: user.userId, productId, environment },
            30000,
        );
    }
    status(productIds: string[], environment: Env, user: UserCtx) {
        return this.shopify.send(
            'shopifyProducts.status',
            { companyId: user.companyId, environment, productIds },
        );
    }
    search(q: SearchShopifyProductsQueryDto, user: UserCtx) {
        return this.shopify.send('shopifyProducts.search', { ...q, companyId: user.companyId });
    }
    formData(productId: string, environment: Env, user: UserCtx) {
        return this.shopify.send(
            'shopifyProducts.formData',
            { companyId: user.companyId, environment, productId },
            20000,
        );
    }

    publishFromForm(productId: string, form: PublishShopifyProductDto, files: unknown[], user: UserCtx) {
        const { environment, ...rest } = form;
        return this.shopify.send(
            'shopifyProducts.publishFromForm',
            { companyId: user.companyId, userId: user.userId, productId, environment, form: rest, files },
            90000, // staged uploads + productSet + canales
        );
    }

}