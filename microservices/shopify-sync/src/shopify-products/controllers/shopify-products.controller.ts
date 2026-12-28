import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { ShopifyProductsService, SerializedFile, type ListQuery, SearchQuery, PublishFormInput } from '../services/shopify-products.service';

type Base = { companyId: string };

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class ShopifyProductsController {
    constructor(private readonly service: ShopifyProductsService) { }

    @MessagePattern({ cmd: 'shopifyProducts.list' })
    list(@Payload() d: Base & ListQuery) {
        return this.service.list(d.companyId, d);
    }

    @MessagePattern({ cmd: 'shopifyProducts.status' })
    status(@Payload() d: Base & { productIds: string[] }) {
        return this.service.status(d.companyId, d.productIds);
    }

    @MessagePattern({ cmd: 'shopifyProducts.publish' })
    publish(@Payload() d: Base & { productId: string; files?: SerializedFile[] }) {
        return this.service.publish(d.companyId, d.productId, d.files ?? []);
    }

    @MessagePattern({ cmd: 'shopifyProducts.unpublish' })
    unpublish(@Payload() d: Base & { productId: string }) {
        return this.service.unpublish(d.companyId, d.productId);
    }
    @MessagePattern({ cmd: 'shopifyProducts.search' })
    search(@Payload() d: Base & SearchQuery) {
        return this.service.search(d.companyId, d);
    }

    @MessagePattern({ cmd: 'shopifyProducts.formData' })
    formData(@Payload() d: Base & { productId: string }) {

        return this.service.getPublishForm(d.companyId, d.productId);
    }

    @MessagePattern({ cmd: 'shopifyProducts.publishFromForm' })
    async publishFromForm(
        @Payload() d: Base & { productId: string; form: PublishFormInput; files?: SerializedFile[] },
    ) {
        const start = Date.now();
        const files = d.files ?? [];
        console.log('[shopifyProducts.publishFromForm] payload:', {
            companyId: d.companyId,
            productId: d.productId,
            hasForm: Boolean(d.form),
            filesCount: files.length,
        });

        try {
            const res = await this.service.publishFromForm(
                d.companyId,
                d.productId,
                d.form,
                files,
            );
            console.log('[shopifyProducts.publishFromForm] ok en', Date.now() - start, 'ms');
            return res;
        } catch (err) {
            console.error('[shopifyProducts.publishFromForm] error en', Date.now() - start, 'ms:', err);
            throw err;
        }
    }
}
