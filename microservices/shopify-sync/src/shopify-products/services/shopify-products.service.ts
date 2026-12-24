import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import sanitizeHtml from 'sanitize-html';
import { ProductsReplicaService } from '../../products-replica/products-replica.service';
import { InventoryStockService } from './inventory-stock.service';
import { ShopifyProductLink } from '../entities/shopify-product-link.entity';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { PublishRequest } from '../../shopify-publish-requests/entities/publish-request.entity';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import { ProductImageReplica } from '../../products-replica/entities/product-image-replica.entity';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';
import { ShopifyMetaService } from './shopify-meta.service';

export interface SearchQuery {
    search?: string;
    limit?: number;
}

export type ImageRef =
    | { kind: 'erp'; erpImageId: string }
    | { kind: 'shopify'; mediaId: string }
    | { kind: 'upload'; fileIndex: number };

interface LiveMedia { id: string; url: string | null }
interface StoredImage { mediaId: string; erpImageId: string | null }
interface ImageEntry {
    keepId?: string;                                                       // ya existe en Shopify
    src?: { originalSource: string; contentType: 'IMAGE'; alt: string };   // nueva del ERP
    uploadSlot?: number;                                                   // nueva subida
    erpImageId: string | null;
}

export interface PublishFormInput {
    title: string;
    descriptionHtml?: string;
    vendor?: string;
    productType?: string;
    tags?: string[];
    handle?: string;
    status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED';
    publicationIds: string[];
    locationId: string;
    price: string;
    compareAtPrice?: string | null;
    cost?: string | null;
    taxable: boolean;
    barcode?: string | null;
    tracked: boolean;
    inventoryPolicy: 'DENY' | 'CONTINUE';
    quantity: number;
    weight?: { value: number; unit: 'GRAMS' | 'KILOGRAMS' } | null;
    requiresShipping: boolean;
    collectionIds?: string[];
    images?: ImageRef[]; // undefined = no tocar las imágenes
}

const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 50;
const MAX_SEARCH_TOKENS = 8;

// escapa % _ \ para que el usuario no los use como comodines
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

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
 *   `locationId`, `publicationIds`), elegibles desde la pantalla de
 *   credenciales listando `locations` y `publications`.
 * - Sin fallback a `locations(first: 1)`: si no hay ubicación configurada,
 *   lanzar error claro.
 * - Mapear peso `inventoryItem.measurement`) si el ERP lo tiene.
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

const WEIGHT_SPEC_CODES = ['PESO', 'WEIGHT']; // ajusta al código real de tu spec
const FORM_IMAGE_TTL_SECONDS = 60 * 60; // Shopify descarga las imágenes de forma asíncrona

const slugify = (s: string) =>
    s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 255);

const cleanHtml = (html?: string) => {
    const out = sanitizeHtml(html ?? '', {
        allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'a', 'blockquote'],
        allowedAttributes: { a: ['href', 'target', 'rel'] },
        allowedSchemes: ['http', 'https', 'mailto'],
        transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }) },
    }).trim();
    return out.replace(/<[^>]*>/g, '').trim() ? out : ''; // solo etiquetas vacías = sin descripción
};

const PRODUCT_SET = `
mutation ProductSet($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
  productSet(input: $input, identifier: $identifier, synchronous: true) {
    product {
      id
      handle
      variants(first: 1) { nodes { id inventoryItem { id } } }
      media(first: 50) { nodes { id mediaContentType } }
    }
    userErrors { field message code }
  }
}`;

const PRODUCT_MEDIA = `
query ProductMedia($id: ID!) {
  product(id: $id) {
    media(first: 50) {
      nodes { id mediaContentType ... on MediaImage { image { url } } }
    }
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

const THUMBS = `
query Thumbs($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Product {
      id
      featuredMedia { preview { image { url(transform: { maxWidth: 200, maxHeight: 200 }) } } }
    }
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
        @InjectRepository(ProductReplica)
        private readonly replica: Repository<ProductReplica>,
        private readonly meta: ShopifyMetaService,
    ) { }

    private readonly locks = new Map<string, Promise<unknown>>();

    /** Serializa operaciones sobre el mismo producto (evita duplicados por dos publicaciones simultáneas). */
    private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const prev = this.locks.get(key) ?? Promise.resolve();
        const run = prev.catch(() => undefined).then(fn);
        const tail = run.catch(() => undefined);
        this.locks.set(key, tail);
        try {
            return await run;
        } finally {
            if (this.locks.get(key) === tail) this.locks.delete(key);
        }
    }

    private async liveMedia(companyId: string, env: ShopifyEnvironment, shopifyProductId: string): Promise<LiveMedia[]> {
        const d = await this.gql.request<any>(companyId, env, PRODUCT_MEDIA, { id: shopifyProductId });
        return (d.product?.media?.nodes ?? [])
            .filter((m: any) => m.mediaContentType === 'IMAGE')
            .map((m: any) => ({ id: m.id, url: m.image?.url ?? null }));
    }

    // ───────── Listar lo que existe en Shopify (publicado, borrador, dado de baja) ─────────
    /**
     * Parte de shopify_product_links, no de la réplica: solo aparecen productos que ya
     * están en Shopify. INCOMPLETE (a medias) no se lista.
     * Devuelve también los filtros para los selects y una imagen firmada (30 min) de S3.
     */
    async list(companyId: string, environment: ShopifyEnvironment, q: ListQuery = {}) {
        const status = q.status?.trim() || undefined;
        if (status && !(LISTED_STATUSES as readonly string[]).includes(status)) {
            throw new RpcException(
                new BadRequestException(`status debe ser uno de: ${LISTED_STATUSES.join(', ')}`),
            );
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

        const [thumbs, images] = await Promise.all([
            this.shopifyThumbs(companyId, environment, rows.map((r: any) => r.shopifyProductId)),
            this.products.getPrimaryImages(rows.map((r: any) => r.productId)),
        ]);
        // Shopify manda; el ERP (S3 firmada) solo es respaldo y se firma solo si hace falta
        const urls = await Promise.all(
            rows.map((r: any) => thumbs.get(r.shopifyProductId) ?? this.signImage(images.get(r.productId))),
        );

        const counts = new Map<string, number>(statusRows.map((r: any) => [r.status, Number(r.n)] as [string, number]));

        return {
            total,
            items: rows.map((r: any, i: number) => {
                const hasImage = thumbs.has(r.shopifyProductId) || images.has(r.productId);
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
                    imageSource: thumbs.has(r.shopifyProductId) ? 'SHOPIFY' : images.has(r.productId) ? 'ERP' : null,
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
                productTypes: typeRows.map((r: any) => ({ id: r.id, name: r.name, count: Number(r.n) })),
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
            throw new RpcException(
                new BadRequestException(`Máximo ${MAX_STATUS_IDS} productos por consulta`),
            );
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
        const linkBy = new Map<string, ShopifyProductLink>(links.map((l) => [l.productId, l] as [string, ShopifyProductLink]));
        const reqBy = new Map<string, PublishRequest>(latest.map((r) => [r.productId, r] as [string, PublishRequest]));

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

    // ───────── Publicar (vía Kafka): solo crea o reintenta un INCOMPLETE ─────────
    publish(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        files: SerializedFile[] = [],
        opts: { status?: 'ACTIVE' | 'DRAFT'; description?: string } = {},
    ) {
        return this.withLock(`${companyId}:${environment}:${productId}`, () =>
            this.publishUnlocked(companyId, productId, environment, files, opts),
        );
    }

    private async publishUnlocked(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        files: SerializedFile[],
        opts: { status?: 'ACTIVE' | 'DRAFT'; description?: string },
    ) {
        const product = await this.products.findOne(companyId, productId);
        if (!product) {
            throw new RpcException(new NotFoundException('Producto no encontrado en esta compañía'));
        }
        if (!product.status) {
            throw new RpcException(new BadRequestException('El producto está inactivo en inventario'));
        }

        // BLINDAJE: esta vía (Kafka) nunca edita. Solo crea o reintenta un INCOMPLETE.
        const existing = await this.links.findOne({ where: { companyId, environment, productId } });
        if (existing && existing.publishStatus !== 'INCOMPLETE') {
            throw new RpcException(
                new ConflictException(
                    `El producto ya existe en Shopify (${existing.publishStatus}). La edición solo se permite desde el formulario.`,
                ),
            );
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
        if (media.length) input['files'] = media;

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

    // ───────── Datos para armar el formulario de publicación ─────────
    async getPublishForm(companyId: string, environment: ShopifyEnvironment, productId: string) {
        const product = await this.products.findOne(companyId, productId);
        if (!product) throw new RpcException(new NotFoundException('Producto no encontrado en esta compañía'));

        const [link, stock, images, meta] = await Promise.all([
            this.links.findOne({ where: { companyId, environment, productId } }),
            this.stock.getAvailable(companyId, productId),
            this.products.getImages(productId),
            this.meta.get(companyId, environment),
        ]);
        const urls = await Promise.all(images.map((i: any) => this.signImage(i)));
        const urlOf = new Map<string, string | null>(images.map((img: any, i: number) => [img.id, urls[i]] as [string, string | null]));

        // Galería: si ya existe en Shopify, manda lo que hay allá (en vivo); si no, las del ERP
        const stored: StoredImage[] = link?.lastPayload?.images ?? [];
        const gallery: { ref: ImageRef; erpImageId: string | null; url: string | null }[] = link
            ? (await this.liveMedia(companyId, environment, link.shopifyProductId)).map((m) => ({
                ref: { kind: 'shopify', mediaId: m.id } as ImageRef,
                erpImageId: stored.find((s) => s.mediaId === m.id)?.erpImageId ?? null,
                url: m.url,
            }))
            : images.map((i: any) => ({
                ref: { kind: 'erp', erpImageId: i.id } as ImageRef,
                erpImageId: i.id,
                url: urlOf.get(i.id) ?? null,
            }));
        const inGallery = new Set(gallery.map((g) => g.erpImageId).filter(Boolean));

        const defaults = (product.defaults ?? {}) as any;
        const basePrice = Number(defaults.basePrice);

        // Peso desde las specs del ERP
        const spec = (product.specs ?? []).find((s: any) => WEIGHT_SPEC_CODES.includes(s.code?.toUpperCase()));
        const wValue = spec?.value != null ? Number(spec.value) : NaN;
        const wUnit = spec?.unit?.toLowerCase();
        const weight =
            Number.isFinite(wValue) && (wUnit === 'g' || wUnit === 'kg')
                ? { value: wValue, unit: wUnit === 'g' ? 'GRAMS' : 'KILOGRAMS' }
                : null;

        // Defaults de ubicación/canales: solo si existen en Shopify (TODO: mover a ShopifyCredential)
        const defLocation =
            meta.locations.find((l: any) => l.id === TEST_LOCATION_ID)?.id ??
            meta.locations.find((l: any) => l.fulfillsOnlineOrders)?.id ??
            null;
        const defPublications = TEST_PUBLICATION_IDS.filter((id) => meta.publications.some((p: any) => p.id === id));

        const tags = [
            ...new Set(
                [
                    product.colorName,
                    product.qualityName,
                    ...(product.models ?? []).flatMap((m: any) => [m.name, m.brand?.name]),
                ].filter((t): t is string => !!t),
            ),
        ].slice(0, 250);

        const base: PublishFormInput = {
            title: product.name,
            descriptionHtml: product.description?.trim() ? `<p>${esc(product.description.trim())}</p>` : '',
            vendor: VENDOR,
            productType: product.productTypeName,
            tags,
            handle: slugify(product.name),
            status: 'ACTIVE',
            publicationIds: defPublications,
            locationId: defLocation ?? '',
            price: Number.isFinite(basePrice) ? basePrice.toFixed(2) : '',
            compareAtPrice: null,
            cost: null,
            taxable: !!defaults.hasTax,
            barcode: product.upc ?? null,
            tracked: true,
            inventoryPolicy: 'DENY',
            quantity: stock,
            weight: weight as PublishFormInput['weight'],
            requiresShipping: true,
            collectionIds: [],
        };

        // Si ya se publicó, lo último enviado manda sobre los valores del ERP
        const saved = link?.lastPayload?.form as Partial<PublishFormInput> | undefined;
        const form: PublishFormInput = { ...base, ...(saved ?? {}), images: gallery.map((g) => g.ref) };
        form.quantity = Math.min(Number(form.quantity) || 0, stock); // nunca más que el ERP

        return {
            product: { productId, sku: product.sku, name: product.name, active: product.status },
            erp: {
                stock,
                basePrice: Number.isFinite(basePrice) ? basePrice.toFixed(2) : null,
                images: images.map((img: any) => ({
                    id: img.id,
                    fileName: img.fileName,
                    isPrimary: img.isPrimary,
                    sortOrder: img.sortOrder,
                    url: urlOf.get(img.id) ?? null,
                    inGallery: inGallery.has(img.id),
                })),
            },
            gallery, // alineada con form.images: mismo orden, con la URL para previsualizar
            published: link
                ? {
                    publishStatus: link.publishStatus,
                    shopifyProductId: link.shopifyProductId,
                    handle: link.handle,
                    missing: link.missing ?? [],
                    lastSyncedAt: link.lastSyncedAt,
                }
                : null,
            form,
            options: {
                locations: meta.locations,
                publications: meta.publications,
                collections: meta.collections,
                statuses: ['ACTIVE', 'DRAFT', 'ARCHIVED'],
                inventoryPolicies: ['DENY', 'CONTINUE'],
                weightUnits: ['GRAMS', 'KILOGRAMS'],
            },
        };
    }

    // ───────── Publicar desde el formulario (idempotente) ─────────
    publishFromForm(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        form: PublishFormInput,
        files: SerializedFile[] = [],
    ) {
        return this.withLock(`${companyId}:${environment}:${productId}`, () =>
            this.publishFromFormUnlocked(companyId, productId, environment, form, files),
        );
    }

    private async publishFromFormUnlocked(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        form: PublishFormInput,
        files: SerializedFile[],
    ) {
        const bad = (m: string) => new RpcException(new BadRequestException(m));

        const product = await this.products.findOne(companyId, productId);
        if (!product) throw new RpcException(new NotFoundException('Producto no encontrado en esta compañía'));
        if (!product.status) throw bad('El producto está inactivo en inventario');

        // ── Validaciones de negocio ──
        const price = Number(form.price);
        if (!Number.isFinite(price) || price < 0) throw bad('Precio inválido');
        if (form.compareAtPrice != null && !(Number(form.compareAtPrice) > price)) {
            throw bad('El precio de comparación debe ser mayor al precio de venta');
        }
        if (form.cost != null && !(Number(form.cost) >= 0)) throw bad('Costo inválido');

        const [meta, erpStock, erpImages, existing] = await Promise.all([
            this.meta.get(companyId, environment),
            this.stock.getAvailable(companyId, productId),
            this.products.getImages(productId),
            this.links.findOne({ where: { companyId, environment, productId } }),
        ]);

        if (!meta.locations.some((l: any) => l.id === form.locationId)) throw bad('Ubicación inválida o inactiva');
        const pubIds = [...new Set(form.publicationIds ?? [])];
        if (pubIds.some((id) => !meta.publications.some((p: any) => p.id === id))) throw bad('Canal de venta inválido');
        const collectionIds = [...new Set(form.collectionIds ?? [])];
        if (collectionIds.some((id) => !meta.collections.some((c: any) => c.id === id))) throw bad('Colección inválida');
        if (form.tracked && (!Number.isInteger(form.quantity) || form.quantity < 0 || form.quantity > erpStock)) {
            throw bad(`El stock a enviar debe ser un entero entre 0 y ${erpStock}`);
        }

        // ── Imágenes: la lista `images` es la galería final ──
        const refs = form.images; // undefined = no tocar
        if (refs) {
            if (refs.length > MAX_IMAGES) throw bad(`Máximo ${MAX_IMAGES} imágenes`);
            const idx = refs.flatMap((r) => (r.kind === 'upload' ? [r.fileIndex] : []));
            if (
                new Set(idx).size !== idx.length ||
                idx.some((i) => i < 0 || i >= files.length) ||
                idx.length !== files.length
            ) {
                throw bad('Los archivos enviados no coinciden con las imágenes del payload');
            }
        } else if (files.length) {
            throw bad('Se enviaron archivos pero no se indicaron en images');
        }

        const stored: StoredImage[] = existing?.lastPayload?.images ?? [];
        const live = existing ? await this.liveMedia(companyId, environment, existing.shopifyProductId) : [];
        const liveIds = new Set(live.map((m) => m.id));

        let entries: ImageEntry[] | null = null;
        let filesInput: Record<string, unknown>[] | null = null;
        if (refs) {
            const erpById = new Map<string, any>(erpImages.map((i: any) => [i.id, i] as [string, any]));
            const seen = new Set<string>();
            const uploads: SerializedFile[] = [];
            entries = [];

            for (const r of refs) {
                if (r.kind === 'shopify') {
                    if (!liveIds.has(r.mediaId)) throw bad('Una imagen ya no existe en Shopify. Recarga el formulario.');
                    if (seen.has(r.mediaId)) throw bad('Hay una imagen repetida');
                    seen.add(r.mediaId);
                    entries.push({
                        keepId: r.mediaId,
                        erpImageId: stored.find((s) => s.mediaId === r.mediaId)?.erpImageId ?? null,
                    });
                } else if (r.kind === 'erp') {
                    const img = erpById.get(r.erpImageId);
                    if (!img) throw bad('Una imagen seleccionada no pertenece al producto');
                    const prev = stored.find((s) => s.erpImageId === img.id && liveIds.has(s.mediaId));
                    const key = prev ? prev.mediaId : `erp:${img.id}`;
                    if (seen.has(key)) throw bad('Hay una imagen repetida');
                    seen.add(key);
                    if (prev) {
                        entries.push({ keepId: prev.mediaId, erpImageId: img.id });
                    } else {
                        const url = await this.s3.getPresignedUrl(img.fileKey, FORM_IMAGE_TTL_SECONDS);
                        if (!url.startsWith('http')) throw bad(`No se pudo firmar la imagen ${img.fileName}`);
                        entries.push({
                            src: { originalSource: url, contentType: 'IMAGE', alt: product.name },
                            erpImageId: img.id,
                        });
                    }
                } else {
                    uploads.push(files[r.fileIndex]);
                    entries.push({ uploadSlot: uploads.length - 1, erpImageId: null });
                }
            }

            const uploaded = await this.uploadImages(companyId, environment, uploads);
            filesInput = entries.map((e) =>
                e.keepId ? { id: e.keepId, contentType: 'IMAGE' } : e.src ? e.src : uploaded[e.uploadSlot!],
            );
        }

        // ── Armado del input ──
        const description = cleanHtml(form.descriptionHtml);
        const title = form.title.trim();
        const handle = form.handle?.trim() || undefined;
        const input: Record<string, unknown> = {
            title,
            ...(description ? { descriptionHtml: description } : {}),
            productType: form.productType?.trim() || product.productTypeName,
            vendor: form.vendor?.trim() || VENDOR,
            tags: form.tags ?? [],
            status: form.status,
            ...(handle && handle !== existing?.handle
                ? { handle, ...(existing ? { redirectNewHandle: true } : {}) }
                : {}),
            seo: {
                title: title.slice(0, 70),
                ...(description
                    ? { description: description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) }
                    : {}),
            },
            metafields: [{ namespace: 'erp', key: 'product_id', type: 'single_line_text_field', value: productId }],
            collections: collectionIds,
            productOptions: [{ name: 'Title', position: 1, values: [{ name: 'Default Title' }] }],
            variants: [
                {
                    optionValues: [{ optionName: 'Title', name: 'Default Title' }],
                    sku: product.sku,
                    barcode: form.barcode?.trim() || undefined,
                    price: price.toFixed(2),
                    compareAtPrice: form.compareAtPrice ?? null,
                    taxable: form.taxable,
                    inventoryPolicy: form.inventoryPolicy,
                    inventoryItem: {
                        tracked: form.tracked,
                        requiresShipping: form.requiresShipping,
                        countryCodeOfOrigin: COUNTRY_OF_ORIGIN,
                        ...(form.cost != null ? { cost: Number(form.cost).toFixed(2) } : {}),
                        ...(form.weight ? { measurement: { weight: form.weight } } : {}),
                    },
                    ...(form.tracked
                        ? { inventoryQuantities: [{ locationId: form.locationId, name: 'available', quantity: form.quantity }] }
                        : {}),
                },
            ],
        };
        if (filesInput && (filesInput.length || existing)) input['files'] = filesInput; // [] en existente = borrar todas

        const data = await this.gql.request<any>(companyId, environment, PRODUCT_SET, {
            input,
            identifier: existing ? { id: existing.shopifyProductId } : undefined,
        });
        this.throwUserErrors(data.productSet.userErrors);
        const sp = data.productSet.product;
        const variant = sp.variants.nodes[0];

        // Galería resultante (ids reales de Shopify)
        const newIds: string[] = (sp.media?.nodes ?? [])
            .filter((n: any) => n.mediaContentType === 'IMAGE')
            .map((n: any) => n.id);
        let imagesState: StoredImage[];
        if (!entries) {
            imagesState = stored.filter((s) => newIds.includes(s.mediaId));
        } else if (newIds.length === entries.length) {
            imagesState = entries.map((e, i) => ({ mediaId: newIds[i], erpImageId: e.erpImageId }));
        } else {
            this.logger.warn(`Galería inesperada: se enviaron ${entries.length} y Shopify devolvió ${newIds.length}`);
            imagesState = newIds.map((id) => ({
                mediaId: id,
                erpImageId: entries!.find((e) => e.keepId === id)?.erpImageId ?? null,
            }));
        }

        // Link apenas existe el producto. En un producto ya publicado NO se baja a INCOMPLETE
        const oldLocationId = existing?.locationId;
        const prevPubs: string[] = (existing?.lastPayload?.form?.publicationIds as string[]) ?? [];
        const link = existing ?? this.links.create({ companyId, environment, productId });
        link.shopifyProductId = sp.id;
        link.shopifyVariantId = variant.id;
        link.inventoryItemId = variant.inventoryItem.id;
        link.locationId = form.locationId;
        link.handle = sp.handle;
        if (!existing) link.publishStatus = 'INCOMPLETE';
        await this.links.save(link);

        // Canales: publicar los elegidos y retirar los que se desmarcaron (archivado = sin canales)
        const wanted = form.status === 'ARCHIVED' ? [] : pubIds;
        if (wanted.length) {
            const pub = await this.gql.request<any>(companyId, environment, PUBLISH, {
                id: sp.id,
                input: wanted.map((publicationId) => ({ publicationId })),
            });
            this.throwUserErrors(pub.publishablePublish.userErrors);
        }
        const remove = prevPubs.filter((id) => !wanted.includes(id));
        if (remove.length) {
            const out = await this.gql.request<any>(companyId, environment, UNPUBLISH, {
                id: sp.id,
                input: remove.map((publicationId) => ({ publicationId })),
            });
            this.throwUserErrors(out.publishableUnpublish.userErrors);
        }

        if (oldLocationId && oldLocationId !== form.locationId) {
            await this.zeroOldLocation(companyId, environment, link.inventoryItemId, oldLocationId);
        }

        // ── Estado final ──
        const hadDescription = !!existing && Array.isArray(existing.missing) && !existing.missing.includes('description');
        link.missing =
            form.status === 'DRAFT'
                ? [
                    ...(!description && !hadDescription ? ['description'] : []),
                    ...(newIds.length === 0 ? ['images'] : []),
                ]
                : [];
        link.publishStatus = form.status === 'ACTIVE' ? 'PUBLISHED' : form.status === 'DRAFT' ? 'DRAFT' : 'UNPUBLISHED';
        link.lastSyncedAt = new Date();
        const { images: _omit, ...formRest } = form;
        link.lastPayload = {
            form: { ...formRest, price: price.toFixed(2), descriptionHtml: description, publicationIds: pubIds, collectionIds },
            images: imagesState,
        };
        await this.links.save(link);

        const keptIds = new Set((entries ?? []).map((e) => e.keepId).filter(Boolean));
        return {
            productId,
            shopifyProductId: sp.id,
            handle: sp.handle,
            publishStatus: link.publishStatus,
            stockSent: form.tracked ? form.quantity : null,
            priceSent: price.toFixed(2),
            images: {
                total: newIds.length,
                added: entries ? entries.filter((e) => !e.keepId).length : 0,
                removed: entries ? live.filter((m) => !keptIds.has(m.id)).length : 0,
            },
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
                throw new RpcException(
                    new BadRequestException(`No se pudo subir la imagen ${f.originalname}`),
                );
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

    /** Imagen destacada que hay HOY en Shopify (URL pública del CDN). Si falla, devuelve un mapa vacío. */
    private async shopifyThumbs(
        companyId: string,
        env: ShopifyEnvironment,
        shopifyProductIds: string[],
    ): Promise<Map<string, string>> {
        const ids = [...new Set(shopifyProductIds.filter(Boolean))];
        if (!ids.length) return new Map();
        try {
            const d = await this.gql.request<any>(companyId, env, THUMBS, { ids });
            const out = new Map<string, string>();
            for (const n of d.nodes ?? []) {
                const url = n?.featuredMedia?.preview?.image?.url;
                if (n?.id && url) out.set(n.id, url);
            }
            return out;
        } catch (e: any) {
            this.logger.warn(`No se pudieron leer las miniaturas de Shopify: ${e?.message ?? e}`);
            return new Map(); // la lista sigue funcionando con las imágenes del ERP
        }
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

    // ───────── Buscador: productos candidatos a publicar ─────────
    /**
     * Productos activos que NO están publicados en Shopify (sin link, DRAFT,
     * UNPUBLISHED o INCOMPLETE). Sin texto: los últimos creados.
     * Con texto: cada palabra debe coincidir (AND) con sku, nombre, tipo, color,
     * calidad o modelos/marcas (OR), sin importar el orden.
     */
    async search(companyId: string, environment: ShopifyEnvironment, q: SearchQuery = {}) {
        const limit = Math.min(Math.max(Number(q.limit) || SEARCH_DEFAULT_LIMIT, 1), SEARCH_MAX_LIMIT);
        const tokens = (q.search ?? '')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, MAX_SEARCH_TOKENS);

        const qb = this.replica
            .createQueryBuilder('p')
            .leftJoin(
                ShopifyProductLink,
                'l',
                'l.productId = p.id AND l.companyId = p.companyId AND l.environment = :environment',
                { environment },
            )
            .where('p.companyId = :companyId', { companyId })
            .andWhere('p.status = true')
            .andWhere(`(l.productId IS NULL OR l.publishStatus <> 'PUBLISHED')`);

        tokens.forEach((tok, i) => {
            const key = `t${i}`;
            qb.andWhere(
                new Brackets((w) => {
                    w.where(`p.sku ILIKE :${key}`)
                        .orWhere(`p.name ILIKE :${key}`)
                        .orWhere(`p.productTypeName ILIKE :${key}`)
                        .orWhere(`p.colorName ILIKE :${key}`)
                        .orWhere(`p.qualityName ILIKE :${key}`)
                        .orWhere(`p.models::text ILIKE :${key}`); // modelo, marca, códigos técnicos
                }),
                { [key]: `%${likeEscape(tok)}%` },
            );
        });

        const rows = await qb
            .select('p.id', 'productId')
            .addSelect('p.sku', 'sku')
            .addSelect('p.name', 'name')
            .addSelect('p.productTypeName', 'productTypeName')
            .addSelect('p.colorName', 'colorName')
            .addSelect('p.qualityName', 'qualityName')
            .addSelect('p.models', 'models')
            .addSelect('p.defaults', 'defaults')
            .addSelect('p.description', 'description')
            .addSelect('l.publishStatus', 'publishStatus')
            .orderBy('p.createdAt', 'DESC')
            .addOrderBy('p.id', 'ASC') // desempate estable
            .limit(limit)
            .getRawMany();

        const images = await this.products.getPrimaryImages(rows.map((r: any) => r.productId));
        const urls = await Promise.all(rows.map((r: any) => this.signImage(images.get(r.productId))));

        return {
            items: rows.map((r: any, i: number) => ({
                productId: r.productId,
                sku: r.sku,
                name: r.name,
                productTypeName: r.productTypeName,
                colorName: r.colorName,
                qualityName: r.qualityName,
                models: (r.models ?? []).map((m: any) => ({ name: m.name, brand: m.brand?.name ?? null })),
                basePrice: r.defaults?.basePrice ?? null,
                hasDescription: !!r.description?.trim(),
                hasImage: images.has(r.productId),
                imageUrl: urls[i],
                publishStatus: r.publishStatus ?? 'NOT_PUBLISHED',
            })),
        };
    }
}