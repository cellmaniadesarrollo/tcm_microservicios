import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
// import { firstValueFrom, timeout } from 'rxjs';

/**
 * Servicio encargado de consultar el stock disponible en tiempo real
 * frente al microservicio de inventario.
 *
 * TODO [ms-inventory]: Implementar el consumidor/handler del mensaje
 * correspondiente para devolver el stock real disponible de la compañía
 * para un producto dado, y reactivar la llamada RPC real en `getAvailable`.
 */
@Injectable()
export class InventoryStockService {
    private readonly logger = new Logger(InventoryStockService.name);

    /**
     * Stock fijo temporal mientras no existe el listener en `ms-inventory`.
     * Configurable vía `TEMP_INVENTORY_STOCK` (por defecto `10`).
     */
    private readonly fixedStock = Number(process.env.TEMP_INVENTORY_STOCK ?? 10);

    constructor(@Inject('INVENTORY_SYNC') private readonly inventory: ClientProxy) { }

    /**
     * Obtiene el stock disponible de TODA la compañía para un producto.
     *
     * @param companyId ID de la compañía en el dominio de inventario.
     * @param productId ID del producto a consultar.
     * @returns Cantidad disponible (temporalmente un valor fijo).
     *
     * --- GUÍA DE IMPLEMENTACIÓN FUTURA ---
     * 1. En `ms-inventory`, crear el `@MessagePattern(...)` que reciba
     *    `{ companyId, productId }` (o el contrato acordado con `products-sync.service.ts`).
     * 2. Calcular el stock disponible real (considerando ubicaciones/reservas según regla de negocio)
     *    y retornar un objeto con la forma esperada, por ejemplo: `{ available: number }`.
     * 3. Verificar si el patrón usa string (ej. `'get_product_stock'`) o patrón objeto
     *    (ej. `{ cmd: 'get_product_stock' }`), revisando `products-sync.service.ts`.
     * 4. Reemplazar el retorno fijo de este método por la llamada `this.inventory.send(...)`
     *    y mapear la respuesta a `number`.
     */
    async getAvailable(companyId: string, productId: string): Promise<number> {
        this.logger.warn(
            `[TEMP STOCK] Devolviendo stock fijo (${this.fixedStock}) para companyId=${companyId}, productId=${productId} hasta implementar el handler en ms-inventory.`,
        );

        return this.fixedStock;

        // Implementación RPC pendiente cuando exista el handler en ms-inventory:
        // const res: any = await firstValueFrom(
        //     this.inventory
        //         .send('get_product_stock', { companyId, productId })
        //         .pipe(timeout(15000)),
        // );
        // return Number(res?.available ?? 0);
    }
}