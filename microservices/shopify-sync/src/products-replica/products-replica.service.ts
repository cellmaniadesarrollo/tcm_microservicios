import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductReplica } from './entities/product-replica.entity';
import { ProductSnapshot } from './types/product-snapshot';
import { ProductImageReplica } from './entities/product-image-replica.entity';

const CHUNK = 500;
const IMAGE_CHUNK = 1000; // 9 columnas × 1000 = 9 000 parámetros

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
    'models',
    'specs',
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
        @InjectRepository(ProductImageReplica)
        private readonly imagesRepo: Repository<ProductImageReplica>,
    ) { }

    /**
- Upsert idempotente. Solo pisa una fila si el evento NO es más viejo que lo guardado
- `updated_at <= EXCLUDED.updated_at`). Con `<=` un reenvío del mismo estado vuelve a aplicarse
- (corrige nombres de catálogo cambiados sin que cambie updatedAt).
- Devuelve cuántas filas distintas se procesaron.
     */
    async upsertMany(items: ProductSnapshot[]): Promise<number> {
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

        return this.repo.manager.transaction(async (em) => {
            const appliedIds = new Set<string>();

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
                        JSON.stringify(s.models ?? []),
                        JSON.stringify(s.specs ?? []),
                        s.status,
                        s.defaults ?? {},
                        new Date(s.createdAt),
                        new Date(s.updatedAt),
                        now,
                    );
                });

                // RETURNING solo devuelve las filas realmente insertadas/actualizadas (las que pasaron el guard)
                const sql = `
                INSERT INTO "products_replica" (${colsSql})
                VALUES ${valueTuples.join(', ')}
                ON CONFLICT ("id") DO UPDATE SET
                    ${setClause}
                WHERE "products_replica"."updated_at" <= EXCLUDED."updated_at"
                RETURNING "id"
            `;

                const rows: Array<{ id: string }> = await em.query(sql, params);
                for (const r of rows) appliedIds.add(r.id);
            }

            // Imágenes: solo de productos aplicados y solo si el snapshot trae `images`
            // (undefined = productor viejo, no se toca; [] = sin imágenes, se borran)
            const withImages = list.filter((s) => appliedIds.has(s.id) && Array.isArray(s.images));

            if (withImages.length) {
                const ids = withImages.map((s) => s.id);
                for (let i = 0; i < ids.length; i += CHUNK) {
                    await em.delete(ProductImageReplica, { productId: In(ids.slice(i, i + CHUNK)) });
                }

                const imgs = withImages.flatMap((s) =>
                    s.images!.map((img) => ({ productId: s.id, img })),
                );

                for (let i = 0; i < imgs.length; i += IMAGE_CHUNK) {
                    const batch = imgs.slice(i, i + IMAGE_CHUNK);
                    const params: unknown[] = [];
                    const tuples: string[] = [];

                    batch.forEach(({ productId, img }, rowIdx) => {
                        const base = rowIdx * 9;
                        tuples.push(`(${Array.from({ length: 9 }, (_, j) => `$${base + j + 1}`).join(', ')})`);
                        params.push(
                            img.id,
                            productId,
                            img.fileKey,
                            img.fileName,
                            img.mimeType,
                            img.sizeBytes,
                            img.sortOrder,
                            img.isPrimary,
                            new Date(img.createdAt),
                        );
                    });

                    await em.query(
                        `INSERT INTO "product_images_replica"
                        ("id","product_id","file_key","file_name","mime_type","size_bytes","sort_order","is_primary","created_at")
                     VALUES ${tuples.join(', ')}
                     ON CONFLICT ("id") DO UPDATE SET
                        "product_id" = EXCLUDED."product_id",
                        "file_key" = EXCLUDED."file_key",
                        "file_name" = EXCLUDED."file_name",
                        "mime_type" = EXCLUDED."mime_type",
                        "size_bytes" = EXCLUDED."size_bytes",
                        "sort_order" = EXCLUDED."sort_order",
                        "is_primary" = EXCLUDED."is_primary",
                        "created_at" = EXCLUDED."created_at"`,
                        params,
                    );
                }
            }

            return appliedIds.size;
        });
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

    /** Imagen principal (o la primera) de cada producto. */
    async getPrimaryImages(productIds: string[]): Promise<Map<string, ProductImageReplica>> {
        if (!productIds.length) return new Map();
        const rows = await this.imagesRepo
            .createQueryBuilder('i')
            .distinctOn(['i.productId'])
            .where('i.productId IN (:...ids)', { ids: productIds })
            .orderBy('i.productId')
            .addOrderBy('i.isPrimary', 'DESC')
            .addOrderBy('i.sortOrder', 'ASC')
            .getMany();
        return new Map(rows.map((r) => [r.productId, r]));
    }

    getImages(productId: string) {
        return this.imagesRepo.find({
            where: { productId },
            order: { isPrimary: 'DESC', sortOrder: 'ASC' },
        });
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