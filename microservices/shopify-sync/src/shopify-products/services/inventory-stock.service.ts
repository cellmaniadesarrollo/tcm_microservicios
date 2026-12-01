import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable()
export class InventoryStockService {
    constructor(@Inject('INVENTORY_SYNC') private readonly inventory: ClientProxy) { }

    /** Stock disponible de TODA la compañía para un producto. */
    async getAvailable(companyId: string, productId: string): Promise<number> {
        // ⚠️ PLACEHOLDER: no he visto el comando real de inventory-core ni si usa
        // string o { cmd }. Hay que ajustarlo con products-sync.service.ts.
        const res: any = await firstValueFrom(
            this.inventory.send('get_product_stock', { companyId, productId }).pipe(timeout(15000)),
        );
        return Number(res?.available ?? 0);
    }
}