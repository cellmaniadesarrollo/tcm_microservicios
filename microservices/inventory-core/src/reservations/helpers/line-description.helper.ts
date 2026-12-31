import { DataSource } from 'typeorm';
import { Product } from '../../products/entities/product.entity';

/** Misma descripción que invoice-form: nombre · modelos · color · specs (S/N o IMEI). */
export async function loadDescriber(ds: DataSource, companyId: string, productIds: string[], unitIds: string[]) {
    const products: any[] = productIds.length
        ? await ds.createQueryBuilder(Product, 'p')
            .innerJoin('p.productName', 'pn')
            .leftJoin('p.color', 'co')
            .select('p.id', 'id')
            .addSelect('pn.name', 'name')
            .addSelect('co.name', 'colorName')
            .where('p.companyId = :companyId', { companyId })
            .andWhere('p.id IN (:...productIds)', { productIds })
            .getRawMany()
        : [];

    const models: any[] = productIds.length
        ? await ds.query(
            `SELECT pm.product_id AS "productId", br.brands_name AS "brand", mo.models_name AS "model"
               FROM product_models pm
               JOIN models mo ON mo.models_id = pm.model_id
               JOIN brands br ON br.brands_id = mo.models_brands_id
              WHERE pm.product_id = ANY($1)
              ORDER BY br.brands_name, mo.models_name`, [productIds])
        : [];

    const specs: any[] = productIds.length
        ? await ds.query(
            `SELECT ps.product_id AS "productId", sd.unit, ps.value
               FROM product_specs ps
               JOIN spec_definitions sd ON sd.id = ps.spec_definition_id
              WHERE ps.product_id = ANY($1)
              ORDER BY sd.name`, [productIds])
        : [];

    const units: any[] = unitIds.length
        ? await ds.query(
            `SELECT u.id AS "unitId", u.serial, s.value
               FROM stock_units u
               LEFT JOIN stock_unit_serials s ON s.unit_id = u.id
              WHERE u.company_id = $1 AND u.id = ANY($2)
              ORDER BY s.position ASC`, [companyId, unitIds])
        : [];

    return (productId: string, unitId?: string | null): string | null => {
        const p = products.find((x) => x.id === productId);
        if (!p) return null;

        const modelsText = models.filter((m) => m.productId === productId)
            .map((m) => `${m.brand} ${m.model}`).join(', ');
        const specsText = specs.filter((s) => s.productId === productId && s.value)
            .map((s) => (s.unit ? `${s.value} ${s.unit}` : s.value)).join(' | ');

        let text = [p.name, modelsText, p.colorName, specsText]
            .filter((x) => !!x && x.trim().length > 0).join(' · ');

        const own = units.filter((u) => u.unitId === unitId);
        if (own.length) {
            const serials = own.map((u) => u.value).filter(Boolean);
            const list = serials.length ? serials : [own[0].serial];
            text += ` (${list.length > 1 ? 'IMEI' : 'S/N'}: ${list.join(' / ')})`;
        }
        return text.slice(0, 300); // máximo del SRI
    };
}