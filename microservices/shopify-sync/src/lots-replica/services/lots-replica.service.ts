import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LotReplica } from '../entities/lot-replica.entity';

export interface LotSnapshot {
    id: string; companyId: string; productId: string; code: number; originType: string;
    quantityReceived: number; salePrice: string; warrantyDays: number;
    hasTax: boolean; priceIncludesTax: boolean;
    billableInSales: boolean; billableInRepairOrders: boolean;
    createdAt: string;
}

const CHUNK = 500;

const INSERT_COLUMNS = [
    'id', 'company_id', 'product_id', 'code', 'origin_type', 'quantity_received', 'sale_price',
    'warranty_days', 'has_tax', 'price_includes_tax', 'billable_in_sales',
    'billable_in_repair_orders', 'created_at', 'synced_at',
] as const;

const UPDATE_COLUMNS = INSERT_COLUMNS.filter((c) => c !== 'id');
@Injectable()
export class LotsReplicaService {
    private readonly logger = new Logger(LotsReplicaService.name);

    constructor(@InjectRepository(LotReplica) private readonly repo: Repository<LotReplica>) { }

    /** Upsert idempotente. Los lotes no cambian, así que un reenvío simplemente reescribe lo mismo. */
    async upsertMany(items: LotSnapshot[]): Promise<number> {
        const byId = new Map<string, LotSnapshot>();
        for (const it of items ?? []) {
            if (!it?.id || !it.companyId || !it.productId || !it.createdAt) {
                this.logger.warn(`Lote inválido ignorado: ${it?.id ?? 'sin id'}`);
                continue;
            }
            byId.set(it.id, it);
        }
        const list = [...byId.values()];
        if (!list.length) return 0;

        const colsSql = INSERT_COLUMNS.map((c) => `"${c}"`).join(', ');
        const setClause = UPDATE_COLUMNS.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ');
        const colCount = INSERT_COLUMNS.length;

        for (let i = 0; i < list.length; i += CHUNK) {
            const batch = list.slice(i, i + CHUNK);
            const now = new Date();
            const params: unknown[] = [];
            const valueTuples: string[] = [];

            batch.forEach((s, rowIdx) => {
                const base = rowIdx * colCount;
                valueTuples.push(
                    `(${Array.from({ length: colCount }, (_, j) => `$${base + j + 1}`).join(', ')})`,
                );
                params.push(
                    s.id,
                    s.companyId,
                    s.productId,
                    s.code,
                    s.originType,
                    s.quantityReceived,
                    s.salePrice,
                    s.warrantyDays,
                    s.hasTax,
                    s.priceIncludesTax,
                    s.billableInSales,
                    s.billableInRepairOrders,
                    new Date(s.createdAt),
                    now,
                );
            });

            await this.repo.query(
                `INSERT INTO "lots_replica" (${colsSql})
             VALUES ${valueTuples.join(', ')}
             ON CONFLICT ("id") DO UPDATE SET ${setClause}`,
                params,
            );
        }
        return list.length;
    }

    async getLastCreatedAt(): Promise<Date | null> {
        const row = await this.repo.createQueryBuilder('l')
            .select('MAX(l.created_at)', 'max').getRawOne<{ max: Date | null }>();
        return row?.max ?? null;
    }
} 