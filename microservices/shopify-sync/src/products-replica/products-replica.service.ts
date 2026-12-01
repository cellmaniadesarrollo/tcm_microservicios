import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProductReplica } from './entities/product-replica.entity';
import { ProductSnapshot } from './types/product-snapshot';

const CHUNK = 500; // 22 columnas × 500 filas = 11 000 parámetros < 65 535

// Columnas (en orden exacto de inserción)
const INSERT_COLUMNS = [
    'id',
    'company_id',
    'code',
    'sku',
    'upc',
    'name',
    'description',
    'kind',
    'tracking_mode',
    'product_type_id',
    'product_type_code',
    'product_type_name',
    'color_id',
    'color_name',
    'quality_id',
    'quality_name',
    'model_ids',
    'status',
    'defaults',
    'created_at',
    'updated_at',
    'synced_at',
] as const;

// Columnas (nombre en BD) que se sobrescriben en el conflicto
const UPDATE_COLUMNS = INSERT_COLUMNS.filter((col) => col !== 'id');

@Injectable()
export class ProductsReplicaService {
    private readonly logger = new Logger(ProductsReplicaService.name);

    constructor(
        @InjectRepository(ProductReplica)
        private readonly repo: Repository<ProductReplica>,
    ) { }

    /**
     * Upsert idempotente. Solo pisa una fila si el evento NO es más viejo que lo guardado
     * (`updated_at <= EXCLUDED.updated_at`). Con `<=` un reenvío del mismo estado vuelve a aplicarse
     * (corrige nombres de catálogo cambiados sin que cambie updatedAt).
     * Devuelve cuántas filas distintas se procesaron.
     */
    async upsertMany(items: ProductSnapshot[]): Promise<number> {
        // Postgres falla si el mismo id aparece dos veces en un mismo INSERT ... ON CONFLICT: se deduplica
        const byId = new Map<string, ProductSnapshot>();
        for (const it of items ?? []) {
            if (!it?.id || !it.companyId || !it.updatedAt || !it.sku) {
                this.logger.warn(`Snapshot inválido ignorado: ${it?.id ?? 'sin id'}`);
                continue;
            }
            const prev = byId.get(it.id);
            const prevTime = prev ? new Date(prev.updatedAt).getTime() : -Infinity;
            const currTime = new Date(it.updatedAt).getTime();
            if (!prev || prevTime <= currTime) {
                byId.set(it.id, it);
            }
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
                const placeholders = Array.from({ length: colCount }, (_, j) => `$${base + j + 1}`);
                valueTuples.push(`(${placeholders.join(', ')})`);

                params.push(
                    s.id,
                    s.companyId,
                    s.code,
                    s.sku,
                    s.upc ?? null,
                    s.name,
                    s.description ?? null,
                    s.kind,
                    s.trackingMode,
                    s.productTypeId,
                    s.productTypeCode,
                    s.productTypeName,
                    s.colorId ?? null,
                    s.colorName ?? null,
                    s.qualityId ?? null,
                    s.qualityName ?? null,
                    s.modelIds ?? [],
                    s.status,
                    s.defaults ?? {},
                    new Date(s.createdAt),
                    new Date(s.updatedAt),
                    now,
                );
            });

            const sql = `
                INSERT INTO "products_replica" (${colsSql})
                VALUES ${valueTuples.join(', ')}
                ON CONFLICT ("id") DO UPDATE SET
                    ${setClause}
                WHERE "products_replica"."updated_at" <= EXCLUDED."updated_at"
            `;

            await this.repo.query(sql, params);
        }

        return list.length;
    }

    /** Mayor updated_at guardado, o null si la tabla está vacía (es lo que dispara el sync completo). */
    async getLastUpdatedAt(): Promise<Date | null> {
        const row = await this.repo
            .createQueryBuilder('p')
            .select('MAX(p.updated_at)', 'max')
            .getRawOne<{ max: Date | null }>();
        return row?.max ?? null;
    }

    findOne(companyId: string, id: string) {
        return this.repo.findOne({ where: { companyId, id } });
    }

    async search(companyId: string, q: { search?: string; limit?: number; offset?: number }) {
        const qb = this.repo.createQueryBuilder('p')
            .where('p.companyId = :companyId', { companyId })
            .andWhere('p.status = true');
        if (q.search?.trim()) {
            qb.andWhere('(p.name ILIKE :s OR p.sku ILIKE :s)', { s: `%${q.search.trim()}%` });
        }
        const [items, total] = await qb
            .orderBy('p.name', 'ASC')
            .take(Math.min(q.limit ?? 50, 200))
            .skip(q.offset ?? 0)
            .getManyAndCount();
        return { items, total };
    }
}