import { Product } from '../entities/product.entity';
import { ProductModel } from '../entities/product-model.entity';
import { ProductUsageLink } from '../entities/product-usage-link.entity';
import { groupBy, indexBy } from '../helpers/group.helpers';
import { mapBranchStock } from './branch-stock.mapper';
import {
    mapBrands,
    mapColor,
    mapCondition,
    mapProductDefaults,
    mapQuality,
    mapStock,
    mapType,
    mapUsages,
} from './product-common.mapper';
import { ProductSpec } from '../entities/product-spec.entity';

/** Datos de la página actual que se consultan aparte de los productos. */
export interface ProductListExtras {
    links: ProductModel[];
    usageLinks: ProductUsageLink[];
    specRows: ProductSpec[];
    imageUrls: Map<string, string | null>;
    stockRows: any[];
    lastLotRows: any[];
    branchRows: any[];
    branchNames: Map<string, string>;
}

export function mapProductListItems(rows: Product[], extras: ProductListExtras) {
    const modelsByProduct = groupBy(extras.links, (l) => l.productId);
    const usagesByProduct = groupBy(extras.usageLinks, (ul) => ul.productId);
    const stockByProduct = indexBy(extras.stockRows, (r) => r.productId as string);
    const lastLotByProduct = indexBy(extras.lastLotRows, (r) => r.productId as string);
    const specsByProduct = groupBy(extras.specRows, (s) => s.productId);

    return rows.map((p) => {
        const productLinks = modelsByProduct.get(p.id) ?? [];
        const lastLot = lastLotByProduct.get(p.id);

        return {
            id: p.id,
            code: p.code,
            sku: p.sku,
            upc: p.upc ?? null,
            name: p.productName.name,
            description: p.description ?? null,
            kind: p.kind,
            trackingMode: p.trackingMode,
            type: mapType(p),
            color: mapColor(p),
            quality: mapQuality(p),
            condition: mapCondition(p),
            brands: mapBrands(productLinks),
            models: productLinks.map((l) => ({ id: l.model.models_id, name: l.model.models_name })),
            usages: mapUsages(usagesByProduct.get(p.id) ?? []),
            specs: mapSpecs(specsByProduct.get(p.id) ?? []),
            ...mapProductDefaults(p),
            installationPrice: p.installationPrice ?? null,
            status: p.status,
            imageUrl: extras.imageUrls.get(p.id) ?? null,
            createdAt: p.createdAt,
            stock: mapStock(stockByProduct.get(p.id), p.minStock),
            stockByBranch: mapBranchStock(
                extras.branchRows.filter((r) => r.productId === p.id),
                extras.branchNames,
            ),
            lastLot: lastLot
                ? {
                    code: Number(lastLot.code),
                    unitCost: lastLot.unitCost,
                    salePrice: lastLot.salePrice,
                    createdAt: lastLot.createdAt,
                }
                : null,
        };
    });


}
export function mapSpecs(specs: ProductSpec[]) {
    return specs
        .map((s) => ({
            id: s.specDefinition.id,
            code: s.specDefinition.code,
            name: s.specDefinition.name,
            unit: s.specDefinition.unit ?? null,
            value: s.value ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}