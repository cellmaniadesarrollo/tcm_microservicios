import { EntityManager } from 'typeorm';
import { OutboxService } from '../../outbox/services/outbox.service';
import { PRODUCT_EVENTS, PRODUCT_TOPICS } from '../../outbox/constants/outbox-topics';
import { buildProductSnapshots } from './product-snapshot';

/** Un PRODUCT_UPSERTED por producto, con el estado ya guardado. Usar con el `em` de la transacción. */
export async function enqueueProductUpserted(
    em: EntityManager,
    outbox: OutboxService,
    ids: string[],
): Promise<string[]> {
    const snaps = await buildProductSnapshots(em, ids);
    return outbox.enqueue(em, snaps.map((s) => ({
        companyId: s.companyId,
        topic: PRODUCT_TOPICS.UPSERTED,
        eventType: PRODUCT_EVENTS.UPSERTED,
        key: s.id,
        payload: s as unknown as Record<string, unknown>,
    })));
}