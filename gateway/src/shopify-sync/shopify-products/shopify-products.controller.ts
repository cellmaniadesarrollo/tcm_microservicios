import {
    BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { Groups } from '../../common/auth/decorators/groups.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { parseAndProcessMultipart } from '../../common/helpers/multipart-request.helper';
import { ShopifyProductsGatewayService } from './shopify-products.service';
import { ListShopifyProductsQueryDto } from './dto/list-shopify-products-query.dto';
import { ShopifyCredentialQueryDto } from '../dto/shopify-credential-query.dto';
import { UpdateShopifyProductsStatusDto } from '../dto/update-shopify-products-status.dto';

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

@Controller('shopify/products')
@Auth()
export class ShopifyProductsGatewayController {
    constructor(private readonly service: ShopifyProductsGatewayService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
    }

    /** Productos de inventario con su estado de publicación en Shopify. */
    @Get()
    @Groups()
    list(@Query() q: ListShopifyProductsQueryDto, @User() user: any) {
        return this.service.list(q, this.ctx(user));
    }

    /** Consulta o sincroniza el estado de múltiples productos en Shopify. */
    @Post('status')
    @Groups()
    status(
        @Body() dto: UpdateShopifyProductsStatusDto,
        @User() user: any,
    ) {
        return this.service.status(dto.productIds, dto.environment, this.ctx(user));
    }

    /** Publica o actualiza (precio, stock, datos). Multipart: environment + imágenes opcionales. */
    @Post(':productId/publish')
    @Groups()
    async publish(
        @Param('productId', ParseUUIDPipe) productId: string,
        @Req() request: FastifyRequest,
        @User() user: any,
    ) {
        const { formData, files } = await parseAndProcessMultipart(request, MAX_IMAGE_SIZE);
        const env = formData.environment;
        if (env !== 'development' && env !== 'production') {
            throw new BadRequestException('environment debe ser development o production');
        }
        return this.service.publish(productId, env, files, this.ctx(user));
    }

    /** Quita la publicación (el producto pasa a borrador en Shopify; no se elimina). */
    @Post(':productId/unpublish')
    @Groups()
    unpublish(
        @Param('productId', ParseUUIDPipe) productId: string,
        @Query() q: ShopifyCredentialQueryDto,
        @User() user: any,
    ) {
        return this.service.unpublish(productId, q.environment, this.ctx(user));
    }
}