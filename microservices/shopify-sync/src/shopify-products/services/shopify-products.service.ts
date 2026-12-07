import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductsReplicaService } from '../../products-replica/products-replica.service';
import { InventoryStockService } from './inventory-stock.service';
import { ShopifyProductLink } from '../entities/shopify-product-link.entity';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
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

const MAX_IMAGES = 10;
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
        private readonly products: ProductsReplicaService,
        private readonly stock: InventoryStockService,
        private readonly gql: ShopifyGraphqlService,
    ) { }

    // ───────── Listar productos de la réplica con su estado de publicación ─────────
    async list(
        companyId: string,
        environment: ShopifyEnvironment,
        q: { search?: string; limit?: number; offset?: number },
    ) {
        const { items, total } = await this.products.search(companyId, q);
        const links = items.length
            ? await this.links.find({
                where: { companyId, environment, productId: In(items.map((p) => p.id)) },
            })
            : [];
        const byProduct = new Map(links.map((l) => [l.productId, l]));

        return {
            total,
            items: items.map((p) => {
                const l = byProduct.get(p.id);
                return {
                    id: p.id,
                    sku: p.sku,
                    name: p.name,
                    basePrice: (p.defaults as any)?.basePrice ?? null,
                    published: l?.publishStatus === 'PUBLISHED',
                    publishStatus: l?.publishStatus ?? 'NOT_PUBLISHED',
                    shopifyProductId: l?.shopifyProductId ?? null,
                    lastSyncedAt: l?.lastSyncedAt ?? null,
                };
            }),
        };
    }

    // ───────── Publicar o actualizar (idempotente) ─────────
    async publish(
        companyId: string,
        productId: string,
        environment: ShopifyEnvironment,
        files: SerializedFile[] = [],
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
            descriptionHtml: product.description ? `<p>${esc(product.description)}</p>` : '',
            productType: product.productTypeName,
            vendor: VENDOR,
            tags: [product.colorName, product.qualityName].filter(Boolean),
            status: 'ACTIVE',
            seo: {
                title: product.name,
                description: product.description?.slice(0, 160) ?? '',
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

        // productSet no publica en canales: se hace aquí
        const pub = await this.gql.request<any>(companyId, environment, PUBLISH, {
            id: sp.id,
            input: TEST_PUBLICATION_IDS.map((publicationId) => ({ publicationId })),
        });
        this.throwUserErrors(pub.publishablePublish.userErrors);

        // Si el producto estaba en otra ubicación, se deja en 0 (no es fatal si falla)
        const oldLocationId = existing?.locationId;
        if (existing?.inventoryItemId && oldLocationId && oldLocationId !== locationId) {
            await this.zeroOldLocation(companyId, environment, existing.inventoryItemId, oldLocationId);
        }

        const link = existing ?? this.links.create({ companyId, environment, productId });
        link.shopifyProductId = sp.id;
        link.shopifyVariantId = variant.id;
        link.inventoryItemId = variant.inventoryItem.id;
        link.locationId = locationId;
        link.publishStatus = 'PUBLISHED';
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

    private throwUserErrors(errors?: Array<{ field?: string[]; message: string }>) {
        if (errors?.length) {
            throw new RpcException(
                new BadRequestException(`Shopify: ${errors.map((e) => e.message).join('; ')}`),
            );
        }
    }
}