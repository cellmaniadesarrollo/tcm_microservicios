import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { ShopifyProductsService, SerializedFile, type ListQuery } from '../services/shopify-products.service';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

type Base = { companyId: string; environment: ShopifyEnvironment };

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class ShopifyProductsController {
    constructor(private readonly service: ShopifyProductsService) { }

    @MessagePattern({ cmd: 'shopifyProducts.list' })
    list(@Payload() d: Base & ListQuery) {
        return this.service.list(d.companyId, d.environment, d);
    }

    @MessagePattern({ cmd: 'shopifyProducts.status' })
    status(@Payload() d: Base & { productIds: string[] }) {
        return this.service.status(d.companyId, d.environment, d.productIds);
    }

    @MessagePattern({ cmd: 'shopifyProducts.publish' })
    publish(@Payload() d: Base & { productId: string; files?: SerializedFile[] }) {
        return this.service.publish(d.companyId, d.productId, d.environment, d.files ?? []);
    }

    @MessagePattern({ cmd: 'shopifyProducts.unpublish' })
    unpublish(@Payload() d: Base & { productId: string }) {
        return this.service.unpublish(d.companyId, d.productId, d.environment);
    }
}
