import { BadRequestException, Controller, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';
import { MessagePattern, RpcException } from '@nestjs/microservices';
import { StockTransfersService, TransferCtx } from '../services/stock-transfers.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (msg: string) => new RpcException(new BadRequestException(msg));

@Controller()
export class StockTransfersController {
    private readonly logger = new Logger(StockTransfersController.name);

    constructor(private readonly service: StockTransfersService) { }

    private async run<T>(name: string, fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (error: any) {
            if (error instanceof RpcException) throw error;
            if (error instanceof HttpException) throw new RpcException(error);
            this.logger.error(`${name}: ${error?.message}`, error?.stack);
            throw new RpcException(new InternalServerErrorException('Error interno en transferencias'));
        }
    }

    private uuid(value: unknown, label: string): string {
        if (typeof value !== 'string' || !UUID_RE.test(value)) throw bad(`${label} no es válido`);
        return value.toLowerCase();
    }

    private ctx(data: any): TransferCtx {
        const companyId = data?.user?.companyId;
        const userId = data?.user?.userId;
        if (!companyId || !userId) throw bad('Usuario sin empresa asignada');
        return { companyId, userId, branchId: this.uuid(data?.user?.branchId, 'La sucursal') };
    }

    @MessagePattern({ cmd: 'get_stock_transfer_new_data' })
    newData(data: any) {
        return this.run('new_data', async () => this.service.getNewData(this.ctx(data)));
    }

    @MessagePattern({ cmd: 'search_stock_transfer_lots' })
    lots(data: any) {
        return this.run('lots', async () =>
            this.service.searchLots(this.ctx(data), this.uuid(data?.productId, 'El producto')));
    }

    @MessagePattern({ cmd: 'create_stock_transfer' })
    create(data: any) {
        return this.run('create', async () => this.service.create(data?.dto, this.ctx(data), data?.files ?? {}));
    }

    @MessagePattern({ cmd: 'receive_stock_transfer' })
    receive(data: any) {
        return this.run('receive', async () => this.service.receive(
            this.uuid(data?.id, 'La transferencia'), data?.dto, this.ctx(data), data?.files ?? {}));
    }

    @MessagePattern({ cmd: 'list_stock_transfers' })
    list(data: any) {
        return this.run('list', async () => this.service.list(this.ctx(data), data?.query ?? {}));
    }

    @MessagePattern({ cmd: 'get_stock_transfer_detail' })
    detail(data: any) {
        return this.run('detail', async () =>
            this.service.getDetail(this.ctx(data), this.uuid(data?.id, 'La transferencia')));
    }
}
