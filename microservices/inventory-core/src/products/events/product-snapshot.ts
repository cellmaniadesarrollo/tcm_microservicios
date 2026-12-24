import { EntityManager, In } from 'typeorm';
import { Product } from '../entities/product.entity';
import { ProductImage } from '../entities/product-image.entity'; // Asegúrate de ajustar la ruta según corresponda
import { ModelTechnicalCode } from '../../devices-replica/entities/model-technical-code.entity'; // ajusta la ruta

export interface ProductModelSnapshot {
    id: number;
    name: string;
    brand: { id: number; name: string } | null;
    technicalCodes: string[];
}

export interface ProductSpecSnapshot {
    specDefinitionId: string;
    code: string;
    name: string;
    unit: string | null;
    value: string | null;
}

export interface ProductImageSnapshot {
    id: string;
    fileKey: string;      // KEY de S3, nunca URL firmada
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sortOrder: number;
    isPrimary: boolean;
    createdAt: string;    // ISO, ms
}

export interface ProductSnapshot {
    id: string;
    companyId: string;
    code: number;
    sku: string;
    upc: string | null;
    name: string;
    description: string | null;
    kind: string;
    trackingMode: string;
    productTypeId: string;
    productTypeCode: string;
    productTypeName: string;
    colorId: string | null;
    colorName: string | null;
    qualityId: string | null;
    qualityName: string | null;
    modelIds: number[];
    /** Nuevo: modelos compatibles con nombre. `modelIds` se mantiene por compatibilidad. */
    models: ProductModelSnapshot[];
    /** Especificaciones con su definición. */
    specs: ProductSpecSnapshot[];
    status: boolean;
    installationPrice: string | null;
    /** Solo informativos: precargan ingresos. Billing decide después si los usa. */
    defaults: {
        basePrice: string;
        hasTax: boolean;
        priceIncludesTax: boolean;
        billableInSales: boolean;
        billableInRepairOrders: boolean;
        warrantyDays: number;
    };
    images: ProductImageSnapshot[];
    createdAt: string; // ISO, precisión de ms
    updatedAt: string; // ISO, precisión de ms
    conditionId: string | null;
    conditionName: string | null;
}

/** Devuelve los snapshots en el mismo orden de `ids`. Los ids inexistentes se omiten. */
export async function buildProductSnapshots(
    em: EntityManager,
    ids: string[],
    companyId?: string,
): Promise<ProductSnapshot[]> {
    if (!ids.length) return [];

    const products = await em.find(Product, {
        where: companyId ? { id: In(ids), companyId } : { id: In(ids) },
        relations: {
            productName: true,
            productType: true,
            color: true,
            quality: true,
            condition: true,
            compatibleModels: { model: { brand: true } },
            specs: { specDefinition: true },
        },
    });

    const allModelIds = [
        ...new Set(products.flatMap((p) => (p.compatibleModels ?? []).map((m) => m.modelId))),
    ];

    const codeRows = allModelIds.length
        ? await em.find(ModelTechnicalCode, {
            where: { mtc_models_id: In(allModelIds) },
            order: { mtc_code: 'ASC' },
        })
        : [];

    const codesByModel = new Map<number, string[]>();
    for (const c of codeRows) {
        const list = codesByModel.get(c.mtc_models_id) ?? [];
        list.push(c.mtc_code);
        codesByModel.set(c.mtc_models_id, list);
    }

    const byId = new Map(products.map((p) => [p.id, p] as [string, Product]));

    // Una sola query para todas las imágenes de los productos de la página (evita N+1)
    const imageRows = ids.length
        ? await em.getRepository(ProductImage).find({
            where: { productId: In(ids) },
            order: { sortOrder: 'ASC', createdAt: 'ASC', id: 'ASC' },
        })
        : [];

    // Agrupamos las imágenes por productId
    const imagesByProduct = new Map<string, ProductImageSnapshot[]>();
    for (const img of imageRows) {
        const list = imagesByProduct.get(img.productId) ?? [];
        list.push({
            id: img.id,
            fileKey: img.fileKey,
            fileName: img.fileName,
            mimeType: img.mimeType,
            sizeBytes: img.sizeBytes,
            sortOrder: img.sortOrder,
            isPrimary: img.isPrimary,
            createdAt: img.createdAt.toISOString(),
        });
        imagesByProduct.set(img.productId, list);
    }

    return ids
        .map((id) => byId.get(id))
        .filter((p): p is Product => !!p)
        .map((p) => ({
            id: p.id,
            companyId: p.companyId,
            code: p.code,
            sku: p.sku,
            upc: p.upc ?? null,
            name: p.productName?.name ?? p.sku,
            description: p.description ?? null,
            kind: p.kind,
            trackingMode: p.trackingMode,
            productTypeId: p.productTypeId,
            productTypeCode: p.productType.code,
            productTypeName: p.productType.name,
            colorId: p.colorId ?? null,
            colorName: p.color?.name ?? null,
            qualityId: p.qualityId ?? null,
            qualityName: p.quality?.name ?? null,
            modelIds: (p.compatibleModels ?? []).map((m) => m.modelId).sort((a, b) => a - b),
            models: (p.compatibleModels ?? [])
                .map((m) => ({
                    id: m.modelId,
                    name: m.model?.models_name ?? '',
                    brand: m.model?.brand
                        ? { id: m.model.brand.brands_id, name: m.model.brand.brands_name }
                        : null,
                    technicalCodes: codesByModel.get(m.modelId) ?? [],
                }))
                .sort((a, b) => a.id - b.id),
            specs: (p.specs ?? [])
                .map((s) => ({
                    specDefinitionId: s.specDefinitionId,
                    code: s.specDefinition?.code ?? '',
                    name: s.specDefinition?.name ?? '',
                    unit: s.specDefinition?.unit ?? null,
                    value: s.value ?? null,
                }))
                .sort((a, b) => a.name.localeCompare(b.name) || a.specDefinitionId.localeCompare(b.specDefinitionId)),
            status: p.status,
            installationPrice: p.installationPrice ?? null,
            defaults: {
                basePrice: p.basePrice,
                hasTax: p.hasTax,
                priceIncludesTax: p.priceIncludesTax,
                billableInSales: p.billableInSales,
                billableInRepairOrders: p.billableInRepairOrders,
                warrantyDays: p.warrantyDays,
            },
            conditionId: p.conditionId ?? null,
            conditionName: p.condition?.name ?? null,
            images: imagesByProduct.get(p.id) ?? [],
            createdAt: p.createdAt.toISOString(),
            updatedAt: p.updatedAt.toISOString(),
        }));
}