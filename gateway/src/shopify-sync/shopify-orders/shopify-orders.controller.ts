import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { Groups } from '../../common/auth/decorators/groups.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { ListShopifyOrdersQueryDto } from './dto/list-shopify-orders-query.dto';
import { ShopifyOrdersGatewayService } from './shopify-orders.service';
import { ShopifyCredentialQueryDto } from '../dto/shopify-credential-query.dto';
import { FulfillShopifyOrderDto } from './dto/fulfill-shopify-order.dto';

@Controller('shopify/orders')
@Auth()
export class ShopifyOrdersGatewayController {
    private ctx(user: any) { return { userId: user.sub, companyId: user.companyId }; }
    constructor(private readonly service: ShopifyOrdersGatewayService) { }

    @Get()
    @Groups()
    list(@Query() q: ListShopifyOrdersQueryDto, @User() user: any) {
        return this.service.list(q, { companyId: user.companyId });
    }
    @Post('sync')
    @Groups()
    sync(@Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.sync(q.environment, { companyId: user.companyId });
    }

    @Get('sync-status')
    @Groups()
    syncStatus(@Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.syncStatus(q.environment, { companyId: user.companyId });
    }
    @Get(':id')
    @Groups()
    detail(@Param('id', ParseUUIDPipe) id: string, @Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.detail(id, q.environment, this.ctx(user));
    }

    @Post(':id/confirm-payment')
    @Groups()
    confirmPayment(@Param('id', ParseUUIDPipe) id: string, @Query() q: ShopifyCredentialQueryDto, @User() user: any) {
        return this.service.confirmPayment(id, q.environment, this.ctx(user));
    }

    @Post(':id/fulfill')
    @Groups()
    fulfill(
        @Param('id', ParseUUIDPipe) id: string,
        @Query() q: ShopifyCredentialQueryDto,
        @Body() dto: FulfillShopifyOrderDto,
        @User() user: any,
    ) {
        return this.service.fulfill(id, q.environment, dto, this.ctx(user));
    }
}