import { DataSource, In, SelectQueryBuilder } from 'typeorm';
import { AwsS3Service } from '../../aws-s3/aws-s3.service'; // ajusta la ruta si difiere
import { StockVoucherAttachment } from '../entities/stock-voucher-attachment.entity';
import { StockVoucherLine } from '../entities/stock-voucher-line.entity';
import { StockVoucher } from '../entities/stock-voucher.entity';

/**
 * ACC-ACC-GEN-000001, con lote opcional:
 * "…-3", "… 3", "…/3", "…|3", "…#3", "… L3", "… LOTE 3"
 */
const SKU_LOT_RE =
    /^([A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+)-(\d{1,9})(?:(?:\s*[-\/|#]\s*|\s+)(?:(?:LOTE|L)\s*[:#-]?\s*)?(\d{1,9}))?$/i;

export function parseSkuLot(search: string): { sku: string; lotCode: number | null } | null {
    const match = SKU_LOT_RE.exec(search.trim());
    if (!match) return null;
    const [, prefix, code, lot] = match;
    return {
        sku: `${prefix.toUpperCase()}-${code.padStart(6, '0')}`,
        lotCode: lot ? Number(lot) : null,
    };
}

/** Vales con alguna línea de ese producto (y de ese lote, si viene). */
export function applySkuLotFilter(
    qb: SelectQueryBuilder<StockVoucher>,
    { sku, lotCode }: { sku: string; lotCode: number | null },
) {
    qb.andWhere(
        `EXISTS (SELECT 1
                   FROM stock_voucher_lines sl
                   JOIN products sp ON sp.id = sl.product_id
                   JOIN lots lt ON lt.id = sl.lot_id
                  WHERE sl.voucher_id = v.id
                    AND sp.company_id = v.company_id
                    AND sp.sku = :sku
                    ${lotCode != null ? 'AND lt.code = :lotCode' : ''})`,
        { sku, ...(lotCode != null ? { lotCode } : {}) },
    );
}

/** Líneas y foto de portada de los vales de la página (no afecta la paginación). */
export async function loadVoucherExtras(
    dataSource: DataSource,
    s3: AwsS3Service,
    companyId: string,
    voucherIds: string[],
) {
    const lines = new Map<string, ReturnType<typeof toLine>[]>();
    const covers = new Map<string, string>();
    if (!voucherIds.length) return { lines, covers };

    const [lineRows, photos] = await Promise.all([
        dataSource.getRepository(StockVoucherLine).find({
            where: { voucherId: In(voucherIds) },
            relations: {
                lot: true,
                product: {
                    productName: true,
                    color: true,
                    quality: true,
                    compatibleModels: { model: { brand: true } },
                },
            },
            order: { lineNo: 'ASC' },
        }),
        dataSource.getRepository(StockVoucherAttachment).find({
            where: { companyId, voucherId: In(voucherIds) },
            relations: { line: true },
            order: { line: { lineNo: 'ASC' }, sortOrder: 'ASC', createdAt: 'ASC' },
        }),
    ]);

    for (const l of lineRows) {
        const list = lines.get(l.voucherId) ?? [];
        list.push(toLine(l));
        lines.set(l.voucherId, list);
    }

    // La primera foto de cada vale: línea más baja y, dentro de ella, sortOrder
    const firstKeys = new Map<string, string>();
    for (const p of photos) {
        if (!firstKeys.has(p.voucherId)) firstKeys.set(p.voucherId, p.fileKey);
    }
    await Promise.all(
        [...firstKeys].map(async ([voucherId, key]) => {
            covers.set(voucherId, await s3.getPresignedUrl(key));
        }),
    );

    return { lines, covers };
}

function toLine(l: StockVoucherLine) {
    const p = l.product;
    return {
        id: l.id,
        lineNo: l.lineNo,
        productId: l.productId,
        sku: p.sku,
        name: p.productName?.name ?? null,
        color: p.color?.name ?? null,
        quality: p.quality?.name ?? null,
        models: (p.compatibleModels ?? []).map((pm) => ({
            id: pm.modelId,
            name: pm.model?.models_name ?? null,
            brand: pm.model?.brand?.brands_name ?? null,
        })),
        lotId: l.lotId,
        lotCode: l.lot.code,
        quantity: l.quantity,
        salePrice: Number(l.salePrice),
    };
}
