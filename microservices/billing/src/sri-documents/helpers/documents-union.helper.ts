
import { DOC_KINDS, SRI_CODE_BY_KIND } from '../constants/sri-documents-list.constants';
import { ListDocumentsQueryDto } from '../dto/list-sri-documents-query.dto';
import { escapeLike } from './sql-like.helper';

/**
 * Une sri_documents y receipts con columnas comunes y filtros ya aplicados.
 * Devuelve '' si ningún lado puede tener resultados.
 * Cada parámetro se usa al menos una vez (Postgres falla con parámetros sin usar).
 */
export function buildDocumentsUnion(companyId: string, q: ListDocumentsQueryDto) {
    const params: unknown[] = [];
    const add = (v: unknown) => { params.push(v); return `$${params.length}`; };

    const co = add(companyId);
    const kinds = q.kinds?.length ? q.kinds : [...DOC_KINDS];
    const sriCodes = kinds.map((k) => SRI_CODE_BY_KIND[k as keyof typeof SRI_CODE_BY_KIND]).filter(Boolean) as string[];
    const rcpKinds = kinds.filter((k) => !(k in SRI_CODE_BY_KIND));
    const includeReceipts = rcpKinds.length > 0 && (!q.source || q.source === 'DIRECT');
    const includeSri = sriCodes.length > 0;

    // Placeholders compartidos por ambos lados
    const st = q.statusCode ? add(q.statusCode) : null;
    const br = q.branchId ? add(q.branchId) : null;
    const cb = q.createdById ? add(q.createdById) : null;
    const df = q.dateFrom ? add(q.dateFrom) : null;
    const dt = q.dateTo ? add(q.dateTo) : null;
    const tokens = (q.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6)
        .map((t) => add(`%${escapeLike(t)}%`));

    const common = (a: string) => {
        const c = [`${a}.company_id = ${co}`];
        if (st) c.push(`${a}.status_code = ${st}`);
        if (br) c.push(`${a}.branch_id = ${br}`);
        if (cb) c.push(`${a}.created_by_id = ${cb}`);
        if (df) c.push(`${a}.issue_date >= ${df}::date`);
        if (dt) c.push(`${a}.issue_date <= ${dt}::date`);
        return c;
    };

    const L = `ESCAPE '\\'`;
    const branches: string[] = [];

    if (includeSri) {
        const w = common('d');
        w.push(`d.document_type_code = ANY(${add(sriCodes)})`);
        if (q.source === 'DIRECT') {
            w.push(`NOT EXISTS (SELECT 1 FROM sri_document_links lk WHERE lk.document_id = d.id)`);
        } else if (q.source) {
            w.push(`EXISTS (SELECT 1 FROM sri_document_links lk WHERE lk.document_id = d.id AND lk.source = ${add(q.source)})`);
        }
        for (const t of tokens) {
            w.push(`(
        d.buyer_name ILIKE ${t} ${L}
        OR d.buyer_id_number ILIKE ${t} ${L}
        OR d.created_by_name ILIKE ${t} ${L}
        OR d.access_key ILIKE ${t} ${L}
        OR d.authorization_number ILIKE ${t} ${L}
        OR d.reason ILIKE ${t} ${L}
        OR (substr(d.series,1,3) || '-' || substr(d.series,4,3) || '-' || d.sequence) ILIKE ${t} ${L}
        OR EXISTS (SELECT 1 FROM sri_document_lines sl WHERE sl.document_id = d.id
                   AND (sl.description ILIKE ${t} ${L} OR sl.main_code ILIKE ${t} ${L}))
        OR EXISTS (SELECT 1 FROM sri_document_links lk2 WHERE lk2.document_id = d.id
                   AND lk2.source_id ILIKE ${t} ${L})
      )`);
        }
        branches.push(`
      SELECT 'sri'::text AS tbl,
             CASE d.document_type_code WHEN '04' THEN 'NOTA_CREDITO' WHEN '05' THEN 'NOTA_DEBITO' ELSE 'FACTURA' END::text AS kind,
             d.id, d.branch_id, d.series::text AS series, d.sequence::text AS sequence,
             d.status_code::text AS status_code,
             to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date, d.created_at,
             d.buyer_name::text AS buyer_name, d.buyer_id_number::text AS buyer_id_number,
             d.buyer_email::text AS buyer_email, d.total,
             d.created_by_id, d.created_by_name::text AS created_by_name,
             d.reason::text AS reason, d.modified_document_id AS ref_id,
             d.last_error_message::text AS error_message,
             d.attempts::int AS attempts, d.authorization_number::text AS authorization_number
      FROM sri_documents d
      WHERE ${w.join(' AND ')}`);
    }

    if (includeReceipts) {
        const w = common('r');
        w.push(`r.kind = ANY(${add(rcpKinds)})`);
        for (const t of tokens) {
            w.push(`(
        r.buyer_name ILIKE ${t} ${L}
        OR r.buyer_id_number ILIKE ${t} ${L}
        OR r.created_by_name ILIKE ${t} ${L}
        OR r.kind ILIKE ${t} ${L}
        OR (substr(r.series,1,3) || '-' || substr(r.series,4,3) || '-' || r.sequence) ILIKE ${t} ${L}
        OR EXISTS (SELECT 1 FROM receipt_lines rl WHERE rl.receipt_id = r.id
                   AND (rl.description ILIKE ${t} ${L} OR rl.main_code ILIKE ${t} ${L}))
      )`);
        }
        branches.push(`
      SELECT 'rcp'::text AS tbl, r.kind::text AS kind,
             r.id, r.branch_id, r.series::text, r.sequence::text,
             r.status_code::text,
             to_char(r.issue_date, 'YYYY-MM-DD'), r.created_at,
             r.buyer_name::text, r.buyer_id_number::text,
             NULL::text, r.total,
             r.created_by_id, r.created_by_name::text,
             NULL::text, r.related_receipt_id,
             NULL::text,
             NULL::int, NULL::text
      FROM receipts r
      WHERE ${w.join(' AND ')}`);
    }

    return { sql: branches.join(' UNION ALL '), params };
}