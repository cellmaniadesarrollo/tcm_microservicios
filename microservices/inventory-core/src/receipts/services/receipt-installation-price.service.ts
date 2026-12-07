import { Injectable } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { enqueueProductUpserted } from '../../products/events/enqueue-product-upserted';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/enums/audit-action.enum';
import { OutboxService } from '../../outbox/services/outbox.service';

interface InstallationLine {
    productId?: string;
    installationPrice?: number | null;
}

@Injectable()
export class ReceiptInstallationPriceService {
    constructor(
        private readonly audit: AuditLogService,
        private readonly outbox: OutboxService,
    ) { }

    /**
     * Actualiza el precio de instalación de los PRODUCTOS (no del lote).
     * undefined = no tocar; null = quitar. Devuelve los ids del outbox.
     */
    async apply(em: EntityManager, companyId: string, userId: string, lines: InstallationLine[]) {
        const wanted = new Map<string, string | null>();
        for (const l of lines) {
            if (!l.productId || l.installationPrice === undefined) continue;
            wanted.set(l.productId, l.installationPrice === null ? null : l.installationPrice.toFixed(2));
        }
        if (!wanted.size) return [];

        // NO KEY UPDATE: no choca con la FK de los lotes que inserten otros ingresos
        const products = await em.find(Product, {
            where: { id: In([...wanted.keys()]), companyId },
            select: { id: true, installationPrice: true },
            order: { id: 'ASC' },
            lock: { mode: 'for_no_key_update' },
        });

        const changed: string[] = [];
        for (const p of products) {
            const before = p.installationPrice ?? null;
            const after = wanted.get(p.id)!;
            if (before === after) continue;

            await em.update(Product, { id: p.id, companyId }, { installationPrice: after, updatedAt: new Date() });
            await this.audit.log(em, {
                companyId, entity: Product, entityId: p.id,
                action: AuditAction.UPDATED, userId,
                before: { installationPrice: before },
                after: { installationPrice: after },
            });
            changed.push(p.id);
        }

        return changed.length ? enqueueProductUpserted(em, this.outbox, changed) : [];
    }
}