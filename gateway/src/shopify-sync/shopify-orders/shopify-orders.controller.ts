import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { Groups } from '../../common/auth/decorators/groups.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { ListShopifyOrdersQueryDto } from './dto/list-shopify-orders-query.dto';
import { ShopifyOrdersGatewayService } from './shopify-orders.service';
import { FulfillShopifyOrderDto } from './dto/fulfill-shopify-order.dto';

@Controller('shopify/orders')
@Auth()
export class ShopifyOrdersGatewayController {
    private ctx(user: any) { return { userId: user.sub, companyId: user.companyId }; }
    constructor(private readonly service: ShopifyOrdersGatewayService) { }

    @Get()
    @Groups('ECOMMERCE_MANAGER')
    list(@Query() q: ListShopifyOrdersQueryDto, @User() user: any) {
        return this.service.list(q, { companyId: user.companyId });
    }

    @Post('sync')
    @Groups('ECOMMERCE_MANAGER')
    sync(@User() user: any) {
        return this.service.sync({ companyId: user.companyId });
    }

    @Get('sync-status')
    @Groups('ECOMMERCE_MANAGER')
    syncStatus(@User() user: any) {
        return this.service.syncStatus({ companyId: user.companyId });
    }

    @Get(':id')
    @Groups('ECOMMERCE_MANAGER')
    detail(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.detail(id, this.ctx(user));
    }

    @Post(':id/confirm-payment')
    @Groups('ECOMMERCE_MANAGER')
    confirmPayment(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.confirmPayment(id, this.ctx(user));
    }

    @Post(':id/fulfill')
    @Groups('ECOMMERCE_MANAGER')
    fulfill(
        @Param('id', ParseUUIDPipe) id: string,
        @Body() dto: FulfillShopifyOrderDto,
        @User() user: any,
    ) {
        return this.service.fulfill(id, dto, this.ctx(user));
    }
}