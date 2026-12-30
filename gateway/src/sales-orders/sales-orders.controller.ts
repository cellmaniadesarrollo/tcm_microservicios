import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Groups } from '../common/auth/decorators/groups.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import {
    AddOrderPaymentDto, CreateSalesOrderDto, InvoiceSalesOrderDto, LinkOrderProductDto, OrderLineDto, PrintSalesOrderDto, VoidOrderPaymentDto,
} from './dto/sales-order-gateway.dto';
import { SalesOrdersService } from './sales-orders.service';
import { Req } from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { parseMultipartRequest } from '../common/helpers/multipart-request.helper';
import { parseJsonField } from '../common/helpers/parse-json-field.helper';
import { preparePaymentProof } from '../inventory-core/receipts/helpers/receipt-payment-proof.helper';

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
    async addPayment(@Param('id', ParseUUIDPipe) id: string, @Req() request: FastifyRequest, @User() user: any) {
        const { files, formData } = await parseMultipartRequest(request);
        const dto = await parseJsonField(AddOrderPaymentDto, formData.data);
        const proof = await preparePaymentProof(files);
        return this.service.addPayment(id, dto, proof, this.ctx(user));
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
            return this.service.linkProduct(id, lineId, dto, this.ctx(user));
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

    @Post(':id/invoice')
    invoice(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InvoiceSalesOrderDto, @User() user: any) {
        return this.service.invoice(id, dto, this.ctx(user));
    }

    @Post(':id/cancel')
    @Groups()
    cancel(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.cancel(id, this.ctx(user));
    }

    @Post(':id/print')
    print(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PrintSalesOrderDto, @User() user: any) {
        return this.service.print(id, dto, user.branchId, this.ctx(user));
    }
}