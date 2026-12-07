import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';

interface ShopifyLine {
    productId?: string;
    affectsInventory?: boolean;
    publishToShopify?: unknown;
}

@Injectable()
export class ReceiptShopifyService {
    private readonly logger = new Logger(ReceiptShopifyService.name);

    /** Valida las líneas y devuelve los productos a publicar, sin repetir. */
    collectProductIds(lines: ShopifyLine[]): string[] {
        const ids = new Set<string>();
        lines.forEach((l, i) => {
            const value = l.publishToShopify;
            if (value === undefined || value === null || value === false) return;

            const label = `Línea ${i + 1}`;
            if (value !== true) {
                throw new RpcException(new BadRequestException(`${label}: publishToShopify debe ser verdadero o falso`));
            }
            if (l.affectsInventory === false) {
                throw new RpcException(new BadRequestException(`${label}: una línea sin inventario no se publica en Shopify`));
            }
            ids.add(l.productId!);
        });
        return [...ids];
    }

    /** Se llama tras el commit. NUNCA lanza: el ingreso ya está guardado. */
    async publishAfterReceipt(companyId: string, receiptId: string, productIds: string[]) {
        if (!productIds.length) return null;
        try {
            // TODO: solicitar la publicación al MS de Shopify. Por ahora es simulado.
            return {
                ok: true,
                items: productIds.map((productId) => ({ productId, status: 'PUBLISHED' })),
            };
        } catch (error: any) {
            this.logger.warn(`Shopify, ingreso ${receiptId} (empresa ${companyId}): ${error?.message}`);
            return {
                ok: false,
                items: [],
                message: 'El ingreso se guardó, pero no se pudo solicitar la publicación en Shopify.',
            };
        }
    }
}