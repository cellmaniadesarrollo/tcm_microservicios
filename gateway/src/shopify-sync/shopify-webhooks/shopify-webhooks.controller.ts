import { Controller, Get, Post, Query } from '@nestjs/common';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { Groups } from '../../common/auth/decorators/groups.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { ShopifyCredentialQueryDto } from '../dto/shopify-credential-query.dto';
import { ShopifyWebhooksGatewayService } from './shopify-webhooks.service';

@Controller('shopify/webhooks')
@Auth()
export class ShopifyWebhooksGatewayController {
    constructor(private readonly service: ShopifyWebhooksGatewayService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
    }

    /** Registra (o corrige) las suscripciones de pedidos. Se puede pulsar varias veces. */
    @Post('register')
    @Groups('ECOMMERCE_MANAGER')
    register(@Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.register(q.environment, this.ctx(user));
    }

    @Get('status')
    @Groups('ECOMMERCE_MANAGER')
    status(@Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.status(q.environment, this.ctx(user));
    }
}