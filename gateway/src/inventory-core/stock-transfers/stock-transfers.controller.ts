import { Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { User } from '../../common/auth/decorators/user.decorator';
import { parseMultipartRequest } from '../../common/helpers/multipart-request.helper';
import { parseJsonField } from '../../common/helpers/parse-json-field.helper';
import { CreateStockTransferGatewayDto } from './dto/create-stock-transfer-gateway.dto';
import { ListStockTransfersQueryDto } from './dto/list-stock-transfers-query.dto';
import { ReceiveStockTransferGatewayDto } from './dto/receive-stock-transfer-gateway.dto';
import { prepareStockTransferFiles } from './helpers/stock-transfer-attachments.helper';
import { StockTransfersService } from './stock-transfers.service';

@Controller('stock-transfers')
@Auth()
export class StockTransfersController {
    constructor(private readonly service: StockTransfersService) { }

    private ctx(user: any) {
        return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
    }

    // Rutas literales primero (antes de ':id')

    @Get('new-data')
    async getNewData(@User() user: any) {
        return this.service.getNewData(this.ctx(user));
    }

    @Get('products/:productId/lots')
    async searchLots(@Param('productId', ParseUUIDPipe) productId: string, @User() user: any) {
        return this.service.searchLots(productId, this.ctx(user));
    }

    @Post()
    async create(@Req() request: FastifyRequest, @User() user: any) {
        const { files, formData } = await parseMultipartRequest(request);
        const dto = await parseJsonField(CreateStockTransferGatewayDto, formData.data);
        const attachments = await prepareStockTransferFiles(files, dto.lines?.length ?? 0);
        return this.service.create(dto, attachments, this.ctx(user));
    }

    @Get()
    async list(@Query() query: ListStockTransfersQueryDto, @User() user: any) {
        return this.service.list(query, this.ctx(user));
    }

    @Get(':id')
    async getDetail(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
        return this.service.getDetail(id, this.ctx(user));
    }

    @Post(':id/receive')
    async receive(@Param('id', ParseUUIDPipe) id: string, @Req() request: FastifyRequest, @User() user: any) {
        const { files, formData } = await parseMultipartRequest(request);
        const dto = await parseJsonField(ReceiveStockTransferGatewayDto, formData.data);
        const attachments = await prepareStockTransferFiles(files, dto.lines?.length ?? 0);
        return this.service.receive(id, dto, attachments, this.ctx(user));
    }
}
