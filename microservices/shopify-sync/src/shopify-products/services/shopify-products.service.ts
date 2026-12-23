import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductsReplicaService } from '../../products-replica/products-replica.service';
import { InventoryStockService } from './inventory-stock.service';
import { ShopifyProductLink } from '../entities/shopify-product-link.entity';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { PublishRequest } from '../../shopify-publish-requests/entities/publish-request.entity';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import { ProductImageReplica } from '../../products-replica/entities/product-image-replica.entity';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';

/**
 * ShopifyProductsService
 * ----------------------
 * Publica productos del ERP en Shopify (Admin API), los despublica y
 * sincroniza su stock.
 *
 * publish():   idempotente. `productSet` crea o actualiza según exista un
 *              ShopifyProductLink. Sube imágenes (staged uploads), escribe el
 *              stock en la ubicación configurada, publica en los canales y,
 *              si el producto estaba en otra ubicación, deja esa en 0.
 * unpublish(): pasa el producto a DRAFT y lo saca de los canales. No borra.
 * syncStock(): actualiza solo el stock (sin tocar precio, imágenes, etc.).
 *
 * ENTORNO TESTING (empresa e72d7d55-a99f-46d5-999e-21af4c5e4831 / development)
 * - Ubicación: el stock DEBE ir a "Shop location", la que valida el carrito
 *   de la landing. No usar "My Custom Location"
 *   (gid://shopify/Location/85009662023): el stock quedaba ahí y el carrito
 *   lo veía agotado.
 * - Canales: "Teamcellmania Test Headless" (obligatorio, es el de la landing)
 *   y "Online Store" (opcional). `productSet` NO publica en canales por sí
 *   solo, por eso se usa `publishablePublish`.
 *
 * TODO al pulir:
 * - Mover TEST_LOCATION_ID y TEST_PUBLICATION_IDS a ShopifyCredential
 *   (`locationId`, `publicationIds`), elegibles desde la pantalla de
 *   credenciales listando `locations` y `publications`.
 * - Sin fallback a `locations(first: 1)`: si no hay ubicación configurada,
 *   lanzar error claro.
 * - Mapear peso (`inventoryItem.measurement`) si el ERP lo tiene.
 * - Scopes del token Admin: read_locations, write_inventory,
 *   read_publications, write_publications, write_products.
 */

export interface SerializedFile {
    buffer: string; // base64
    originalname: string;
    mimetype: string;
    size: number;
}

export interface ListQuery {
    search?: string;
    status?: string;
    productTypeId?: string;
    limit?: number;
    offset?: number;
}

const LISTED_STATUSES = ['PUBLISHED', 'DRAFT', 'UNPUBLISHED'] as const;
const STATUS_LABELS: Record<(typeof LISTED_STATUSES)[number], string> = {
    PUBLISHED: 'Publicado',
    DRAFT: 'Borrador',
    UNPUBLISHED: 'Dado de baja',
};
const MISSING_LABELS: Record<string, string> = {
    description: 'Falta la descripción',
    images: 'Faltan las imágenes',
};
const IMAGE_URL_TTL_SECONDS = 30 * 60;

const MAX_IMAGES = 10;
const MAX_STATUS_IDS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENDOR = 'TeamCellMania';
const COUNTRY_OF_ORIGIN = 'EC';

// TODO: mover a ShopifyCredential (locationId / publicationIds)
const TEST_LOCATION_ID = 'gid://shopify/Location/85009629255'; // Shop location
const TEST_PUBLICATION_IDS = [
    'gid://shopify/Publication/224846512199', // Teamcellmania Test Headless (landing)
    'gid://shopify/Publication/224397131847', // Online Store
];

const PRODUCT_SET = `
mutation ProductSet($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
  productSet(input: $input, identifier: $identifier, synchronous: true) {
    product {
      id
      variants(first: 1) { nodes { id inventoryItem { id } } }
    }
    userErrors { field message code }
  }
}`;

const PRODUCT_UPDATE = `
mutation ProductUpdate($product: ProductUpdateInput!) {
  productUpdate(product: $product) {
    product { id status }
    userErrors { field message }
  }
}`;

const PUBLISH = `
mutation Publish($id: ID!, $input: [PublicationInput!]!) {
  publishablePublish(id: $id, input: $input) {
    userErrors { field message }
  }
}`;

const UNPUBLISH = `
mutation Unpublish($id: ID!, $input: [PublicationInput!]!) {
  publishableUnpublish(id: $id, input: $input) {
    userErrors { field message }
  }
}`;

const SET_QTY = `
mutation SetQty($input: InventorySetQuantitiesInput!) {
  inventorySetQuantities(input: $input) {
    userErrors { field message }
  }
}`;

const STAGED_UPLOADS = `
mutation Staged($input: [StagedUploadInput!]!) {
  stagedUploadsCreate(input: $input) {
    stagedTargets { url resourceUrl parameters { name value } }
    userErrors { field message }
  }
}`;

const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

@Injectable()
export class ShopifyProductsService {
    private readonly logger = new Logger(ShopifyProductsService.name);

    constructor(
        @InjectRepository(ShopifyProductLink)
        private readonly links: Repository<ShopifyProductLink>,
        @InjectRepository(PublishRequest)
        private readonly requests: Repository<PublishRequest>,
        private readonly products: ProductsReplicaService,
        private readonly stock: InventoryStockService,
        private readonly gql: ShopifyGraphqlService,
        private readonly s3: AwsS3Service,
    ) { }

    // ───────── Listar lo que existe en Shopify (publicado, borrador, dado de baja) ─────────
    /**
     * Parte de shopify_product_links, no de la réplica: solo aparecen productos que ya
     * están en Shopify. INCOMPLETE (a medias) no se lista.
     * Devuelve también los filtros para los selects y una imagen firmada (30 min) de S3.
     */
    async list(companyId: string, environment: ShopifyEnvironment, q: ListQuery = {}) {
        const status = q.status?.trim() || undefined;
        if (status && !(LISTED_STATUSES as readonly string[]).includes(status)) {
            throw new RpcException(new BadRequestException(`status debe ser uno de: ${LISTED_STATUSES.join(', ')}`));
        }
        const productTypeId = q.productTypeId?.trim() || undefined;
        if (productTypeId && !UUID_RE.test(productTypeId)) {
            throw new RpcException(new BadRequestException('productTypeId inválido'));
        }
        const search = q.search?.trim() || undefined;
        const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
        const offset = Math.max(Number(q.offset) || 0, 0);

        const base = () =>
            this.links
                .createQueryBuilder('l')
                .innerJoin(ProductReplica, 'p', 'p.id = l.productId AND p.companyId = l.companyId')
                .where('l.companyId = :companyId AND l.environment = :environment', { companyId, environment })
                .andWhere('l.publishStatus IN (:...listed)', { listed: LISTED_STATUSES });

        const filtered = base();
        if (status) filtered.andWhere('l.publishStatus = :status', { status });
        if (productTypeId) filtered.andWhere('p.productTypeId = :productTypeId', { productTypeId });
        if (search) filtered.andWhere('(p.name ILIKE :s OR p.sku ILIKE :s)', { s: `%${search}%` });

        const [total, rows, statusRows, typeRows] = await Promise.all([
            filtered.clone().getCount(),
            filtered
                .clone()
                .select('l.productId', 'productId')
                .addSelect('p.sku', 'sku')
                .addSelect('p.name', 'name')
                .addSelect('p.description', 'description')
                .addSelect('p.defaults', 'defaults')
                .addSelect('p.status', 'inventoryActive')
                .addSelect('p.productTypeId', 'productTypeId')
                .addSelect('p.productTypeName', 'productTypeName')
                .addSelect('l.publishStatus', 'publishStatus')
                .addSelect('l.shopifyProductId', 'shopifyProductId')
                .addSelect('l.lastSyncedAt', 'lastSyncedAt')
                .addSelect('l.missing', 'missing')
                .orderBy('l.updatedAt', 'DESC')
                .addOrderBy('p.name', 'ASC')
                .offset(offset)
                .limit(limit)
                .getRawMany(),
            // Opciones de los selects: no dependen de los filtros activos, para que no cambien al filtrar
            base().select('l.publishStatus', 'status').addSelect('COUNT(*)', 'n').groupBy('l.publishStatus').getRawMany(),
            base()
                .select('p.productTypeId', 'id')
                .addSelect('p.productTypeName', 'name')
                .addSelect('COUNT(*)', 'n')
                .groupBy('p.productTypeId')
                .addGroupBy('p.productTypeName')
                .orderBy('p.productTypeName', 'ASC')
                .getRawMany(),
        ]);

        const images = await this.products.getPrimaryImages(rows.map((r) => r.productId));
        const urls = await Promise.all(rows.map((r) => this.signImage(images.get(r.productId))));

        const counts = new Map<string, number>(statusRows.map((r) => [r.status, Number(r.n)]));

        return {
            total,
            items: rows.map((r, i) => {
                const hasImage = images.has(r.productId);
                return {
                    productId: r.productId,
                    sku: r.sku,
                    name: r.name,
                    basePrice: r.defaults?.basePrice ?? null,
                    inventoryActive: r.inventoryActive,
                    productTypeId: r.productTypeId,
                    productTypeName: r.productTypeName,
                    publishStatus: r.publishStatus,
                    shopifyProductId: r.shopifyProductId,
                    lastSyncedAt: r.lastSyncedAt,
                    imageUrl: urls[i],
                    missing:
                        r.publishStatus === 'DRAFT'
                            ? this.missingOf(r.missing, !!r.description?.trim(), hasImage)
                            : [],
                };
            }),
            filters: {
                statuses: LISTED_STATUSES.map((value) => ({
                    value,
                    label: STATUS_LABELS[value],
                    count: counts.get(value) ?? 0,
                })),
                productTypes: typeRows.map((r) => ({ id: r.id, name: r.name, count: Number(r.n) })),
            },
        };
    }

    // ───────── Estado de publicación de uno o varios productos ─────────
    /**
     * Para listas, detalle de producto y check del ingreso (un solo id = arreglo de uno).
     * Devuelve un elemento por id pedido, en el mismo orden.
     * - publishStatus: del link (NOT_PUBLISHED si no existe).
     * - requestState: de la ÚLTIMA solicitud por Kafka; PENDING = se está publicando,
     *   FAILED = agotó reintentos, null = sin solicitud o ya terminada.
     */
    async status(companyId: string, environment: ShopifyEnvironment, productIds: string[]) {
        const ids = [...new Set((productIds ?? []).map((x) => String(x).trim()))];
        if (!ids.length) {
            throw new RpcException(new BadRequestException('Debes enviar al menos un productId'));
        }
        if (ids.length > MAX_STATUS_IDS) {
            throw new RpcException(new BadRequestException(`Máximo ${MAX_STATUS_IDS} productos por consulta`));
        }
        if (ids.some((x) => !UUID_RE.test(x))) {
            throw new RpcException(new BadRequestException('productIds contiene un id inválido'));
        }

        const [links, latest] = await Promise.all([
            this.links.find({ where: { companyId, environment, productId: In(ids) } }),
            this.requests
                .createQueryBuilder('r')
                .distinctOn(['r.productId'])
                .where('r.companyId = :companyId AND r.environment = :environment', { companyId, environment })
                .andWhere('r.productId IN (:...ids)', { ids })
                .orderBy('r.productId')
                .addOrderBy('r.createdAt', 'DESC')
                .getMany(),
        ]);
        const linkBy = new Map(links.map((l) => [l.productId, l]));
        const reqBy = new Map(latest.map((r) => [r.productId, r]));

        return ids.map((productId) => {
            const l = linkBy.get(productId);
            const r = reqBy.get(productId);
            return {
                productId,
                publishStatus: l?.publishStatus ?? 'NOT_PUBLISHED',
                requestState: r && r.status !== 'DONE' ? r.status : null,
                shopifyProductId: l?.shopifyProductId ?? null,
                lastSyncedAt: l?.lastSyncedAt ?? null,
            };
        });
    }

    // ───────── Publicar o actualizar (idempotente) ─────────
    async publish(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        files: SerializedFile[] = [],
        opts: { status?: 'ACTIVE' | 'DRAFT'; description?: string } = {},
    ) {
        const product = await this.products.findOne(companyId, productId);
        if (!product) {
            throw new RpcException(new NotFoundException('Producto no encontrado en esta compañía'));
        }
        if (!product.status) {
            throw new RpcException(new BadRequestException('El producto está inactivo en inventario'));
        }
        if (files.length > MAX_IMAGES) {
            throw new RpcException(new BadRequestException(`Máximo ${MAX_IMAGES} imágenes`));
        }

        const status = opts.status ?? 'ACTIVE';
        const description = opts.description?.trim() || product.description?.trim() || '';
        const defaults = (product.defaults ?? {}) as any;
        const price = Number(defaults.basePrice);
        if (!Number.isFinite(price) || price < 0) {
            throw new RpcException(new BadRequestException('El producto no tiene precio base válido'));
        }

        const existing = await this.links.findOne({ where: { companyId, environment, productId } });
        const locationId = TEST_LOCATION_ID; // se ignora el locationId guardado para poder corregirlo al republicar
        const quantity = await this.stock.getAvailable(companyId, productId);
        const media = await this.uploadImages(companyId, environment, files);

        const input: Record<string, unknown> = {
            title: product.name,
            // Si no hay descripción no se envía, para no borrar la que hayan puesto en Shopify
            ...(description ? { descriptionHtml: `<p>${esc(description)}</p>` } : {}),
            productType: product.productTypeName,
            vendor: VENDOR,
            tags: [product.colorName, product.qualityName].filter(Boolean),
            status,
            seo: {
                title: product.name,
                ...(description ? { description: description.slice(0, 160) } : {}),
            },
            metafields: [
                { namespace: 'erp', key: 'product_id', type: 'single_line_text_field', value: productId },
            ],
            productOptions: [{ name: 'Title', position: 1, values: [{ name: 'Default Title' }] }],
            variants: [
                {
                    optionValues: [{ optionName: 'Title', name: 'Default Title' }],
                    sku: product.sku,
                    barcode: product.upc ?? undefined,
                    price: price.toFixed(2),
                    taxable: !!defaults.hasTax,
                    inventoryPolicy: 'DENY', // no vender sin stock
                    inventoryItem: {
                        tracked: true,
                        requiresShipping: true,
                        countryCodeOfOrigin: COUNTRY_OF_ORIGIN,
                    },
                    inventoryQuantities: [{ locationId, name: 'available', quantity }],
                },
            ],
        };
        if (media.length) input.files = media;

        const data = await this.gql.request<any>(companyId, environment, PRODUCT_SET, {
            input,
            identifier: existing ? { id: existing.shopifyProductId } : undefined,
        });
        this.throwUserErrors(data.productSet.userErrors);

        const sp = data.productSet.product;
        const variant = sp.variants.nodes[0];

        // El link se guarda apenas existe el producto en Shopify: si algo falla
        // más abajo, el reintento actualiza este producto en vez de crear otro
        const oldLocationId = existing?.locationId;
        const link = existing ?? this.links.create({ companyId, environment, productId });
        link.shopifyProductId = sp.id;
        link.shopifyVariantId = variant.id;
        link.inventoryItemId = variant.inventoryItem.id;
        link.locationId = locationId;
        link.publishStatus = 'INCOMPLETE';
        await this.links.save(link);

        // productSet no publica en canales: se hace aquí
        const pub = await this.gql.request<any>(companyId, environment, PUBLISH, {
            id: sp.id,
            input: TEST_PUBLICATION_IDS.map((publicationId) => ({ publicationId })),
        });
        this.throwUserErrors(pub.publishablePublish.userErrors);

        // Si el producto estaba en otra ubicación, se deja en 0 (no es fatal si falla)
        if (oldLocationId && oldLocationId !== locationId) {
            await this.zeroOldLocation(companyId, environment, link.inventoryItemId, oldLocationId);
        }

        // Lo que no se envió en esta llamada se considera ya presente si antes no estaba marcado como faltante
        const had = (k: string) => !!existing && Array.isArray(existing.missing) && !existing.missing.includes(k);
        link.missing =
            status === 'DRAFT'
                ? [
                    ...(!description && !had('description') ? ['description'] : []),
                    ...(!media.length && !had('images') ? ['images'] : []),
                ]
                : [];
        link.publishStatus = status === 'DRAFT' ? 'DRAFT' : 'PUBLISHED';
        link.lastSyncedAt = new Date();
        await this.links.save(link);

        return {
            productId,
            shopifyProductId: sp.id,
            publishStatus: link.publishStatus,
            stockSent: quantity,
            priceSent: price.toFixed(2),
            imagesUploaded: media.length,
        };
    }

    // ───────── Quitar publicación (NO borra nada) ─────────
    async unpublish(companyId: string, productId: string, environment: ShopifyEnvironment) {
        const link = await this.links.findOne({ where: { companyId, environment, productId } });
        if (!link) {
            throw new RpcException(new NotFoundException('Este producto no está publicado en Shopify'));
        }
        if (link.publishStatus === 'UNPUBLISHED') {
            return { productId, publishStatus: link.publishStatus };
        }

        const data = await this.gql.request<any>(companyId, environment, PRODUCT_UPDATE, {
            product: { id: link.shopifyProductId, status: 'DRAFT' },
        });
        this.throwUserErrors(data.productUpdate.userErrors);

        const out = await this.gql.request<any>(companyId, environment, UNPUBLISH, {
            id: link.shopifyProductId,
            input: TEST_PUBLICATION_IDS.map((publicationId) => ({ publicationId })),
        });
        this.throwUserErrors(out.publishableUnpublish.userErrors);

        link.publishStatus = 'UNPUBLISHED';
        link.lastSyncedAt = new Date();
        await this.links.save(link);
        return { productId, publishStatus: link.publishStatus };
    }

    // ───────── Sincronizar solo el stock (sin republicar) ─────────
    async syncStock(companyId: string, productId: string, environment: ShopifyEnvironment) {
        const link = await this.links.findOne({ where: { companyId, environment, productId } });
        if (!link || !link.inventoryItemId) {
            throw new RpcException(new NotFoundException('Este producto no está publicado en Shopify'));
        }

        const quantity = await this.stock.getAvailable(companyId, productId);
        const locationId = TEST_LOCATION_ID;

        const r = await this.gql.request<any>(companyId, environment, SET_QTY, {
            input: {
                name: 'available',
                reason: 'correction',
                ignoreCompareQuantity: true,
                quantities: [{ inventoryItemId: link.inventoryItemId, locationId, quantity }],
            },
        });
        this.throwUserErrors(r.inventorySetQuantities.userErrors);

        link.locationId = locationId;
        link.lastSyncedAt = new Date();
        await this.links.save(link);
        return { productId, stockSent: quantity };
    }

    // ───────── Privados ─────────

    /** Pone en 0 el stock de la ubicación anterior. No interrumpe la publicación si falla. */
    private async zeroOldLocation(
        companyId: string,
        env: ShopifyEnvironment,
        inventoryItemId: string,
        locationId: string,
    ) {
        try {
            const r = await this.gql.request<any>(companyId, env, SET_QTY, {
                input: {
                    name: 'available',
                    reason: 'correction',
                    ignoreCompareQuantity: true,
                    quantities: [{ inventoryItemId, locationId, quantity: 0 }],
                },
            });
            this.throwUserErrors(r.inventorySetQuantities.userErrors);
        } catch (e: any) {
            this.logger.warn(`No se pudo limpiar la ubicación anterior ${locationId}: ${e?.message ?? e}`);
        }
    }

    /** Sube los buffers a Shopify (staged upload) y devuelve los `files` para productSet. */
    private async uploadImages(companyId: string, env: ShopifyEnvironment, files: SerializedFile[]) {
        if (!files.length) return [];

        const data = await this.gql.request<any>(companyId, env, STAGED_UPLOADS, {
            input: files.map((f) => ({
                resource: 'IMAGE',
                filename: f.originalname,
                mimeType: f.mimetype,
                httpMethod: 'POST',
            })),
        });
        this.throwUserErrors(data.stagedUploadsCreate.userErrors);
        const targets = data.stagedUploadsCreate.stagedTargets;

        const out: Array<{ originalSource: string; contentType: 'IMAGE'; alt: string }> = [];
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            const t = targets[i];
            const form = new FormData();
            for (const p of t.parameters) form.append(p.name, p.value);
            form.append('file', new Blob([Buffer.from(f.buffer, 'base64')], { type: f.mimetype }), f.originalname);

            const res = await fetch(t.url, { method: 'POST', body: form });
            if (!res.ok) {
                this.logger.error(`Staged upload falló (${res.status}) para ${f.originalname}`);
                throw new RpcException(new BadRequestException(`No se pudo subir la imagen ${f.originalname}`));
            }
            out.push({ originalSource: t.resourceUrl, contentType: 'IMAGE', alt: f.originalname });
        }
        return out;
    }

    /** Qué le falta a un borrador. Si el link es anterior a la columna `missing`, se infiere de la réplica. */
    private missingOf(stored: string[] | null, hasDescription: boolean, hasImage: boolean) {
        const codes = stored ?? [...(hasDescription ? [] : ['description']), ...(hasImage ? [] : ['images'])];
        return codes.map((code) => ({ code, label: MISSING_LABELS[code] ?? code }));
    }

    /** URL firmada de la imagen en S3, o null si no hay imagen o no se pudo firmar. */
    private async signImage(img?: ProductImageReplica): Promise<string | null> {
        if (!img) return null;
        const url = await this.s3.getPresignedUrl(img.fileKey, IMAGE_URL_TTL_SECONDS);
        return url.startsWith('http') ? url : null; // ante un error getPresignedUrl devuelve la key
    }

    private throwUserErrors(errors?: Array<{ field?: string[]; message: string }>) {
        if (errors?.length) {
            throw new RpcException(
                new BadRequestException(`Shopify: ${errors.map((e) => e.message).join('; ')}`),
            );
        }
    }
}
