import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductsReplicaService } from '../../products-replica/products-replica.service';
import { InventoryStockService } from './inventory-stock.service';
import { ShopifyProductLink } from '../entities/shopify-product-link.entity';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';

export interface SerializedFile {
    buffer: string; // base64
    originalname: string;
    mimetype: string;
    size: number;
}

const MAX_IMAGES = 10;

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

const LOCATIONS = `{ locations(first: 1, query: "active:true") { nodes { id name } } }`;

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
        try {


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
            const locationId = existing?.locationId ?? (await this.getLocationId(companyId, environment));
            const quantity = await this.stock.getAvailable(companyId, productId);
            const media = await this.uploadImages(companyId, environment, files);

            const input: Record<string, unknown> = {
                title: product.name,
                descriptionHtml: product.description ? `<p>${esc(product.description)}</p>` : '',
                productType: product.productTypeName,
                tags: [product.colorName, product.qualityName].filter(Boolean),
                status: 'ACTIVE',
                productOptions: [{ name: 'Title', position: 1, values: [{ name: 'Default Title' }] }],
                variants: [
                    {
                        optionValues: [{ optionName: 'Title', name: 'Default Title' }],
                        sku: product.sku,
                        barcode: product.upc ?? undefined,
                        price: price.toFixed(2),
                        taxable: !!defaults.hasTax,
                        inventoryItem: { tracked: true },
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
        } catch (err) {
            console.log('=== DEBUG PUBLISH MICROSERVICE ===', err);
            throw err;
        }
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

        link.publishStatus = 'UNPUBLISHED';
        link.lastSyncedAt = new Date();
        await this.links.save(link);
        return { productId, publishStatus: link.publishStatus };
    }

    // ───────── Privados ─────────
    private async getLocationId(companyId: string, env: ShopifyEnvironment): Promise<string> {
        const data = await this.gql.request<any>(companyId, env, LOCATIONS);
        const loc = data.locations.nodes[0];
        if (!loc) {
            throw new RpcException(new BadRequestException('La tienda Shopify no tiene locations activas'));
        }
        return loc.id;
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