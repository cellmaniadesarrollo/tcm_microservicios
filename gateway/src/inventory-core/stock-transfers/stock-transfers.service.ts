import { Injectable } from '@nestjs/common';
import { InventoryCoreServiceClient } from '../../common/microservices/inventory-core-service-client';
import { CreateStockTransferGatewayDto } from './dto/create-stock-transfer-gateway.dto';
import { ListStockTransfersQueryDto } from './dto/list-stock-transfers-query.dto';
import { ReceiveStockTransferGatewayDto } from './dto/receive-stock-transfer-gateway.dto';
import { StockTransferFilesPayload } from './helpers/stock-transfer-attachments.helper';

type UserCtx = { userId: string; companyId: string; branchId?: string };

@Injectable()
export class StockTransfersService {
    constructor(private readonly inventoryClient: InventoryCoreServiceClient) { }

    async getNewData(user: UserCtx) {
        return this.inventoryClient.send('get_stock_transfer_new_data', { user });
    }

    async searchLots(productId: string, user: UserCtx) {
        return this.inventoryClient.send('search_stock_transfer_lots', { productId, user });
    }

    async create(dto: CreateStockTransferGatewayDto, files: StockTransferFilesPayload, user: UserCtx) {
        return this.inventoryClient.send('create_stock_transfer', { dto, files, user });
    }

    async receive(id: string, dto: ReceiveStockTransferGatewayDto, files: StockTransferFilesPayload, user: UserCtx) {
        return this.inventoryClient.send('receive_stock_transfer', { id, dto, files, user });
    }

    async list(query: ListStockTransfersQueryDto, user: UserCtx) {
        return this.inventoryClient.send('list_stock_transfers', { query, user });
    }

    async getDetail(id: string, user: UserCtx) {
        return this.inventoryClient.send('get_stock_transfer_detail', { id, user });
    }
}
