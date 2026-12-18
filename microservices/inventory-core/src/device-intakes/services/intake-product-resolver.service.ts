// device-intakes/services/intake-product-resolver.service.ts
import { Injectable, Logger } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { Model } from '../../devices-replica/entities/model.entity';
import { ProductImage } from '../../products/entities/product-image.entity';
import { ProductSpec } from '../../products/entities/product-spec.entity';
import { Product } from '../../products/entities/product.entity';
import { TrackingMode } from '../../products/enums/product.enums'; // CAMBIO
import { SpecInput } from '../../products/helpers/product-spec.helpers';
import { ProductImagesService } from '../../products/images/product-images.service';
import { ProductsService } from '../../products/products.service';

/** Solo se descargan imágenes de estos hosts (la URL viene del scraper de GSMArena). */
const ALLOWED_IMAGE_HOSTS = /(^|\.)gsmarena\.com$/i;
const IMAGE_TIMEOUT_MS = 8_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const EXT_BY_MIME: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

@Injectable()
export class IntakeProductResolver {
    private readonly logger = new Logger(IntakeProductResolver.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly products: ProductsService,
        private readonly images: ProductImagesService,
        private readonly s3: AwsS3Service,
    ) { }

    /**
     * Busca el producto (nombre + tipo + modelo + color + calidad + condición + especificaciones). Si no existe, lo crea.
     * Con `trackingMode`, solo reutiliza productos con ese modo de seguimiento y, si crea uno, lo crea con él.
     * Con `attachModelImage` (equipo completo) le pone la foto del modelo si aún no tiene ninguna.
     * La foto es "best effort": si falla la descarga, el ingreso sigue sin ella.
     */
    async resolve(
        companyId: string, userId: string,
        p: {
            productNameId: string; productTypeId: string; modelId: number;
            colorId?: string; qualityId?: string; conditionId?: string; usageIds: string[]; basePrice: number;
            specs?: SpecInput[];
            attachModelImage?: boolean;
            /** CAMBIO: si se indica, solo se reutilizan/crean productos con este modo de seguimiento. */
            trackingMode?: TrackingMode;
        },
    ): Promise<string> {
        const specs = p.specs ?? [];

        const candidates = await this.dataSource.manager.find(Product, {
            where: {
                companyId,
                productNameId: p.productNameId,
                productTypeId: p.productTypeId,
                status: true,
                compatibleModels: { modelId: p.modelId },
                ...(p.colorId ? { colorId: p.colorId } : {}),
                ...(p.qualityId ? { qualityId: p.qualityId } : {}),
                ...(p.conditionId ? { conditionId: p.conditionId } : {}),
                ...(p.trackingMode ? { trackingMode: p.trackingMode } : {}), // CAMBIO
            },
            select: { id: true },
        });

        // Si se piden especificaciones, el producto debe tener ese mismo valor en cada una
        let foundId: string | undefined;
        if (!specs.length) {
            foundId = candidates[0]?.id;
        } else if (candidates.length) {
            const rows = await this.dataSource.manager.find(ProductSpec, {
                where: {
                    productId: In(candidates.map((c) => c.id)),
                    specDefinitionId: In(specs.map((s) => s.specDefinitionId)),
                },
            });
            const byProduct = new Map<string, Map<string, string | null>>();
            for (const r of rows) {
                if (!byProduct.has(r.productId)) byProduct.set(r.productId, new Map());
                byProduct.get(r.productId)!.set(r.specDefinitionId, r.value);
            }
            foundId = candidates.find((c) =>
                specs.every((s) => byProduct.get(c.id)?.get(s.specDefinitionId) === s.value),
            )?.id;
        }

        if (foundId) {
            if (p.attachModelImage) await this.attachModelImageIfMissing(foundId, p.modelId, companyId, userId);
            return foundId;
        }

        const created = await this.products.create(
            {
                productNameId: p.productNameId,
                productTypeId: p.productTypeId,
                colorId: p.colorId,
                qualityId: p.qualityId,
                conditionId: p.conditionId,
                modelIds: [p.modelId],
                usageIds: p.usageIds,
                basePrice: p.basePrice,
                specs,
                trackingMode: p.trackingMode, // CAMBIO (requiere que products.create lo acepte)
            } as any,
            companyId,
            userId,
        );
        if (p.attachModelImage) await this.attachModelImageIfMissing(created.id, p.modelId, companyId, userId);
        return created.id;
    }

    // ───────────────────────── Foto del ingreso (por partes) ─────────────────────────

    /**
     * Foto de una pieza del ingreso por partes: se COPIA al producto (sube un archivo nuevo
     * a su carpeta) solo si el producto aún no tiene imágenes. Best effort: nunca rompe el ingreso.
     */
    async attachIntakePhotoIfMissing(productId: string, photoKey: string, companyId: string, userId: string) {
        try {
            if (!photoKey.startsWith(`device-intakes/${companyId}/`)) return;

            const hasImages = await this.dataSource.manager.exists(ProductImage, { where: { productId } });
            if (hasImages) return;

            const { buffer, contentType } = await this.s3.getObjectBuffer(photoKey);
            const ext = EXT_BY_MIME[contentType];
            if (!ext) {
                this.logger.warn(`Tipo de foto no soportado (${contentType}) en ${photoKey}`);
                return;
            }
            if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
                this.logger.warn(`Tamaño de foto inválido (${buffer.length}) en ${photoKey}`);
                return;
            }

            await this.images.addImages(
                productId,
                [{
                    buffer: buffer.toString('base64'),
                    originalname: `ingreso-${productId}.${ext}`,
                    mimetype: contentType,
                    size: buffer.length,
                }],
                { userId, companyId },
            );
        } catch (err: any) {
            this.logger.warn(`No se pudo adjuntar la foto del ingreso al producto ${productId}: ${err?.message ?? err}`);
        }
    }

    // ───────────────────────── Imagen del modelo ─────────────────────────

    private async attachModelImageIfMissing(productId: string, modelId: number, companyId: string, userId: string) {
        try {
            const hasImages = await this.dataSource.manager.exists(ProductImage, { where: { productId } });
            if (hasImages) return;

            const model = await this.dataSource.manager.findOne(Model, {
                where: { models_id: modelId },
                select: { models_id: true, models_img_url: true },
            });
            if (!model?.models_img_url) return;

            const file = await this.downloadImage(model.models_img_url, modelId);
            if (!file) return;

            await this.images.addImages(productId, [file], { userId, companyId });
        } catch (err: any) {
            // Nunca debe romper el ingreso
            this.logger.warn(`No se pudo adjuntar la foto del modelo ${modelId}: ${err?.message ?? err}`);
        }
    }

    private async downloadImage(url: string, modelId: number) {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            this.logger.warn(`URL de imagen inválida (modelo ${modelId})`);
            return null;
        }
        if (parsed.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.test(parsed.hostname)) {
            this.logger.warn(`Host de imagen no permitido: ${parsed.hostname}`);
            return null;
        }

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), IMAGE_TIMEOUT_MS);
        try {
            const res = await fetch(parsed, {
                signal: ctrl.signal,
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TCM-Inventory/1.0)' },
            });
            if (!res.ok) {
                this.logger.warn(`Descarga de imagen falló (${res.status}) modelo ${modelId}`);
                return null;
            }
            const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
            const ext = EXT_BY_MIME[mime];
            if (!ext) {
                this.logger.warn(`Tipo de imagen no soportado (${mime}) modelo ${modelId}`);
                return null;
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (!buf.length || buf.length > MAX_IMAGE_BYTES) {
                this.logger.warn(`Tamaño de imagen inválido (${buf.length}) modelo ${modelId}`);
                return null;
            }
            return {
                buffer: buf.toString('base64'),
                originalname: `modelo-${modelId}.${ext}`,
                mimetype: mime,
                size: buf.length,
            };
        } finally {
            clearTimeout(timer);
        }
    }
}