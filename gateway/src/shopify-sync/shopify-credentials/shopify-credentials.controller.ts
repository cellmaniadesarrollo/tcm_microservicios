import { Body, Controller, Get, Patch, Put, Query } from '@nestjs/common';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { Groups } from '../../common/auth/decorators/groups.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { ShopifyCredentialsGatewayService } from './shopify-credentials.service';
import { UpsertShopifyCredentialGatewayDto } from '../dto/upsert-shopify-credential-gateway.dto';
import { SetShopifyCredentialActiveDto, ShopifyCredentialQueryDto } from '../dto/shopify-credential-query.dto';

@Controller('shopify/credentials')
@Auth()
export class ShopifyCredentialsGatewayController {
    constructor(private readonly service: ShopifyCredentialsGatewayService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
    }

    /** Crea o actualiza las credenciales de Shopify de la compañía. Solo administradores. */
    @Put()
    @Groups('ECOMMERCE_MANAGER')
    upsert(@Body() dto: UpsertShopifyCredentialGatewayDto, @User() user: any) {

        return this.service.upsert(dto, this.ctx(user));
    }

    /** Estado de las credenciales (sin secretos, solo flags has*). Solo administradores. */
    @Get()
    @Groups('ECOMMERCE_MANAGER')
    get(@Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.get(q.environment, this.ctx(user));
    }

    /** Activa o desactiva la integración. Solo administradores. */
    @Patch('active')
    @Groups('ECOMMERCE_MANAGER')
    setActive(
        @Query() q: ShopifyCredentialQueryDto,
        @Body() body: SetShopifyCredentialActiveDto,
        @User() user: any,
    ) {
        return this.service.setActive(q.environment, body.isActive, this.ctx(user));
    }
}