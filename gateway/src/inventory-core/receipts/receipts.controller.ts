// receipts.controller.ts
import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { User } from '../../common/auth/decorators/user.decorator';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { ReceiptsService } from './receipts.service';
import { SearchReceiptProductsQueryDto } from './dto/search-receipt-products-query.dto';
import { SearchSuppliersQueryDto } from './dto/search-suppliers-query.dto';
import { CreateReceiptGatewayDto } from './dto/create-receipt-gateway.dto';
import { validate, ValidationError } from 'class-validator';
import { parseMultipartRequest } from '../../common/helpers/multipart-request.helper';
import { prepareReceiptFiles } from './helpers/receipt-attachments.helper';
import { plainToInstance } from 'class-transformer';
import { FastifyRequest } from 'fastify';
import { ListReceiptsQueryDto } from './dto/list-receipts-query.dto';
import { CreateReceiptPaymentGatewayDto } from './dto/create-receipt-payment-gateway.dto';
import { preparePaymentProof } from './helpers/receipt-payment-proof.helper';
import { VoidReceiptPaymentGatewayDto } from './dto/void-receipt-payment-gateway.dto';
import { parseJsonField } from '../../common/helpers/parse-json-field.helper';
import { AddReceiptLineGatewayDto, UpdateReceiptHeaderGatewayDto, UpdateReceiptLineGatewayDto } from './dto/update-receipt-gateway.dto';


@Controller('receipts')
@Auth()
export class ReceiptsController {
    constructor(private readonly receiptsService: ReceiptsService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
    }

    @Get('new-data')
    async getNewData(@User() user: any) {
        return this.receiptsService.getNewData(this.ctx(user));
    }
    @Get('products/search')
    async searchProducts(@Query() query: SearchReceiptProductsQueryDto, @User() user: any) {
        return this.receiptsService.searchProducts(query, this.ctx(user));
    }
    @Get('suppliers/search')
    async search(@Query() query: SearchSuppliersQueryDto, @User() user: any) {
        return await this.receiptsService.search(query, this.ctx(user));
    }
    @Post()
    async create(@Req() request: FastifyRequest, @User() user: any) {
        const { files, formData } = await parseMultipartRequest(request);
        const dto = await parseJsonField(CreateReceiptGatewayDto, formData.data);
        const attachments = await prepareReceiptFiles(files, dto.lines.length, dto.payments?.length ?? 0);
        return this.receiptsService.create(dto, attachments, this.ctx(user));
    }

    @Get()
    async list(@Query() query: ListReceiptsQueryDto, @User() user: any) {
        return this.receiptsService.list(query, this.ctx(user));
    }



    @Post(':id/payments')
    async addPayment(@Param('id', ParseUUIDPipe) id: string, @Req() request: FastifyRequest, @User() user: any) {
        const { files, formData } = await parseMultipartRequest(request);
        const dto = await parseJsonField(CreateReceiptPaymentGatewayDto, formData.data);
        const proof = await preparePaymentProof(files);
        return this.receiptsService.addPayment(id, dto, proof, this.ctx(user));
    }

    @Patch(':id/payments/:paymentId/void')
    async voidPayment(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('paymentId', ParseUUIDPipe) paymentId: string,
        @Body() dto: VoidReceiptPaymentGatewayDto,
        @User() user: any,
    ) {
        return this.receiptsService.voidPayment(id, paymentId, dto, this.ctx(user));
    }


    @Get(':id')
    async getDetail(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.receiptsService.getDetail(id, this.ctx(user));
    }



    @Patch(':id/header')
    async updateHeader(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateReceiptHeaderGatewayDto, @User() user: any) {
        return this.receiptsService.updateHeader(id, dto, this.ctx(user));
    }

    @Post(':id/lines')
    async addLine(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddReceiptLineGatewayDto, @User() user: any) {
        return this.receiptsService.addLine(id, dto, this.ctx(user));
    }

    @Patch(':id/lines/:lineId')
    async updateLine(
        @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string,
        @Body() dto: UpdateReceiptLineGatewayDto, @User() user: any,
    ) {
        return this.receiptsService.updateLine(id, lineId, dto, this.ctx(user));
    }

    @Delete(':id/lines/:lineId')
    async removeLine(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @User() user: any) {
        return this.receiptsService.removeLine(id, lineId, this.ctx(user));
    }

    @Post(':id/lines/:lineId/photos')
    async addLinePhotos(
        @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string,
        @Req() request: FastifyRequest, @User() user: any,
    ) {
        const { files } = await parseMultipartRequest(request);
        const att = await prepareReceiptFiles(files, 1, 0);       // las fotos llegan con lineIndex 0
        if (!att.photos?.length) throw new BadRequestException('Adjunta al menos una foto');
        return this.receiptsService.addLinePhotos(id, lineId, att.photos, this.ctx(user));
    }

    @Delete(':id/lines/:lineId/photos/:attachmentId')
    async removeLinePhoto(
        @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string,
        @Param('attachmentId', ParseUUIDPipe) attachmentId: string, @User() user: any,
    ) {
        return this.receiptsService.removeLinePhoto(id, lineId, attachmentId, this.ctx(user));
    }

    @Post(':id/documents')
    async addDocuments(@Param('id', ParseUUIDPipe) id: string, @Req() request: FastifyRequest, @User() user: any) {
        const { files } = await parseMultipartRequest(request);
        const att = await prepareReceiptFiles(files, 0, 0);
        if (!att.documents?.length) throw new BadRequestException('Adjunta al menos un documento');
        return this.receiptsService.addDocuments(id, att.documents, this.ctx(user));
    }

    @Delete(':id/documents/:attachmentId')
    async removeDocument(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
        @User() user: any,
    ) {
        return this.receiptsService.removeDocument(id, attachmentId, this.ctx(user));
    }
}