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
import { SearchShopifyProductsQueryDto } from '../dto/search-shopify-products-query.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PublishShopifyProductDto } from './dto/publish-shopify-product.dto';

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
    @Groups('ECOMMERCE_MANAGER')
    list(@Query() q: ListShopifyProductsQueryDto, @User() user: any) {
        return this.service.list(q, this.ctx(user));
    }

    /** Consulta o sincroniza el estado de múltiples productos en Shopify. */
    @Post('status')
    @Groups('ECOMMERCE_MANAGER')
    status(
        @Body() dto: UpdateShopifyProductsStatusDto,
        @User() user: any,
    ) {
        return this.service.status(dto.productIds, dto.environment, this.ctx(user));
    }



    /** Quita la publicación (el producto pasa a borrador en Shopify; no se elimina). */
    @Post(':productId/unpublish')
    @Groups('ECOMMERCE_MANAGER')
    unpublish(
        @Param('productId', ParseUUIDPipe) productId: string,
        @Query() q: ShopifyCredentialQueryDto,
        @User() user: any,
    ) {
        return this.service.unpublish(productId, q.environment, this.ctx(user));
    }

    /** Buscador de productos candidatos a publicar (sin publicar o en borrador). */
    @Get('search')
    @Groups('ECOMMERCE_MANAGER')
    search(@Query() q: SearchShopifyProductsQueryDto, @User() user: any) {
        return this.service.search(q, this.ctx(user));
    }

    /** Datos para llenar el formulario: valores prellenados, lo ya publicado y las opciones de los selects. */
    @Get(':productId/publish-form')
    @Groups('ECOMMERCE_MANAGER')
    formData(
        @Param('productId', ParseUUIDPipe) productId: string,
        @Query() q: ShopifyCredentialQueryDto,
        @User() user: any,
    ) {
        return this.service.formData(productId, q.environment, this.ctx(user));
    }

    /** Publica o actualiza. Multipart: campo `payload` (JSON) + imágenes nuevas opcionales. */
    @Post(':productId/publish')
    @Groups('ECOMMERCE_MANAGER')
    async publish(
        @Param('productId', ParseUUIDPipe) productId: string,
        @Req() request: FastifyRequest,
        @User() user: any,
    ) {
        const { formData, files } = await parseAndProcessMultipart(request, MAX_IMAGE_SIZE);

        let raw: unknown;
        try {
            raw = JSON.parse(formData.payload);
        } catch {
            throw new BadRequestException('payload debe ser un JSON válido');
        }
        const dto = plainToInstance(PublishShopifyProductDto, raw);
        const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
        if (errors.length) {
            throw new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {})));
        }
        return this.service.publishFromForm(productId, dto, files, this.ctx(user));
    }
}