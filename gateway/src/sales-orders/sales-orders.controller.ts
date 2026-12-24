import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Groups } from '../common/auth/decorators/groups.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import {
    AddOrderPaymentDto, CreateSalesOrderDto, LinkOrderProductDto, OrderLineDto, VoidOrderPaymentDto,
} from './dto/sales-order-gateway.dto';
import { SalesOrdersService } from './sales-orders.service';

@Controller('sales-orders')
@Auth()
export class SalesOrdersController {
    constructor(private readonly service: SalesOrdersService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId };
    }

    @Get()
    list(@User() user: any) {
        return this.service.list(this.ctx(user));
    }

    @Get(':id')
    findOne(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.findOne(id, this.ctx(user));
    }

    @Post()
    create(@Body() dto: CreateSalesOrderDto, @User() user: any) {
        return this.service.create(dto, this.ctx(user));
    }

    @Post(':id/payments')
    addPayment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddOrderPaymentDto, @User() user: any) {
        return this.service.addPayment(id, dto, this.ctx(user));
    }

    @Post(':id/payments/:paymentId/void')
    @Groups()
    voidPayment(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('paymentId', ParseUUIDPipe) paymentId: string,
        @Body() dto: VoidOrderPaymentDto,
        @User() user: any,
    ) {
        return this.service.voidPayment(id, paymentId, dto.reason, this.ctx(user));
    }

    @Post(':id/lines/:lineId/link-product')
    linkProduct(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('lineId', ParseUUIDPipe) lineId: string,
        @Body() dto: LinkOrderProductDto,
        @User() user: any,
    ) {
        return this.service.linkProduct(id, lineId, dto.productId, this.ctx(user));
    }

    @Post(':id/lines/:lineId/change-product')
    changeProduct(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('lineId', ParseUUIDPipe) lineId: string,
        @Body() dto: OrderLineDto,
        @User() user: any,
    ) {
        return this.service.changeProduct(id, lineId, dto, this.ctx(user));
    }

    @Post(':id/cancel')
    @Groups()
    cancel(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.cancel(id, this.ctx(user));
    }
}