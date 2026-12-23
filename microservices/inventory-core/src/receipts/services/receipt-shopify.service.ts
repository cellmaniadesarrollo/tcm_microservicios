import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { KafkaProducerService } from '../../kafka/kafka.producer';

const PUBLISH_TOPIC = 'ms.inventory.core.product.publish.requested';

export interface ShopifyLine {
    productId?: string;
    affectsInventory?: boolean;
    publishToShopify?: unknown;
}

@Injectable()
export class ReceiptShopifyService {
    private readonly logger = new Logger(ReceiptShopifyService.name);

    // KafkaModule es @Global, no hace falta importarlo en el módulo
    constructor(private readonly kafka: KafkaProducerService) { }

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
            if (l.affectsInventory === false || !l.productId) {
                throw new RpcException(new BadRequestException(`${label}: una línea sin producto de inventario no se publica en Shopify`));
            }
            ids.add(l.productId);
        });
        return [...ids];
    }

    /** Se llama tras el commit. NUNCA lanza: el ingreso ya está guardado. */
    async publishAfterReceipt(companyId: string, receiptId: string, productIds: string[]) {
        if (!productIds.length) return null;
        try {
            const sent = await this.kafka.emit(
                PUBLISH_TOPIC,
                'PRODUCT_PUBLISH_REQUESTED',
                {
                    companyId,
                    environment: process.env.SHOPIFY_ENVIRONMENT ?? 'development',
                    source: { type: 'RECEIPT', id: receiptId },
                    products: productIds.map((productId) => ({ productId })),
                },
                companyId,
                `receipt:${receiptId}`,
            );
            if (!sent) throw new Error('Kafka no aceptó el evento');

            // Es asíncrono: aquí solo se sabe que se solicitó, no que ya se publicó
            return {
                ok: true,
                items: productIds.map((productId) => ({ productId, status: 'REQUESTED' })),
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