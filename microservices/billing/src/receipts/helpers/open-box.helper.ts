import { DataSource, In } from 'typeorm';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';

export type OpenBoxCondition = 'OPEN_BOX' | 'ORIGINAL_OPEN_BOX' | 'ORIGINAL_CELL';

const norm = (s?: string | null) => (s ?? '').trim().toUpperCase().replace(/[\s_-]+/g, ' ');
const QUALITY_TO_CONDITION: Record<string, OpenBoxCondition> = {
  'OPEN BOX': 'OPEN_BOX',
  'ORIGINAL OPEN BOX': 'ORIGINAL_OPEN_BOX',
  'ORIGINAL CELL': 'ORIGINAL_CELL',
};

/** Líneas cuyo producto da garantía: OPEN BOX, ORIGINAL OPEN BOX u ORIGINAL CELL. */
export async function findOpenBoxItems(
  ds: DataSource,
  companyId: string,
  lines: { productId?: string | null; description: string; mainCode: string; lineTotal: any }[],
) {
  const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
  if (!ids.length) return [];

  const products = await ds.getRepository(ProductReplica).find({ where: { id: In(ids), companyId } });

  const condById = new Map<string, OpenBoxCondition>();
  for (const p of products) {
    const c = QUALITY_TO_CONDITION[norm(p.qualityName)];
    if (c) condById.set(p.id, c);
  }

  return lines
    .filter((l) => l.productId && condById.has(l.productId))
    .map((l) => ({
      description: l.description,
      mainCode: l.mainCode,
      total: Number(l.lineTotal),
      condition: condById.get(l.productId!)!,
    }));
}