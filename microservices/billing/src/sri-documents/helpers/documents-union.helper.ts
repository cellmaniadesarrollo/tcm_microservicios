import { DOC_KINDS, SRI_CODE_BY_KIND } from '../constants/sri-documents-list.constants';
import { ListDocumentsQueryDto } from '../dto/list-sri-documents-query.dto';
import { escapeLike } from './sql-like.helper';

/**
 * Une sri_documents y receipts con columnas comunes y filtros ya aplicados.
 * Devuelve '' si ningún lado puede tener resultados.
 * Cada parámetro se usa al menos una vez (Postgres falla con parámetros sin usar).
 *
 * Las columnas de revisión de pago (is_checked ... payment_methods) van AL FINAL
 * y en el mismo orden en ambas ramas.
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

    const lc = q.lotCode ? add(Number(q.lotCode)) : null;
    const sk = lc ? add((q.search ?? '').trim().toUpperCase()) : null;
    // con lote, search es el SKU exacto y no se separa en palabras
    const tokens = lc ? [] : (q.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6)
        .map((t) => add(`%${escapeLike(t)}%`));

    const byLot = (table: string, fk: string, doc: string) => `EXISTS (
    SELECT 1 FROM ${table} x
    JOIN lots_replica lr ON lr.id = x.lot_id
    JOIN products_replica pr ON pr.id = lr.product_id
    WHERE x.${fk} = ${doc}.id AND lr.company_id = ${co}
      AND lr.code = ${lc} AND upper(pr.sku) = ${sk})`;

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
        if (lc) w.push(byLot('sri_document_lines', 'document_id', 'd'));
        if (q.checkStatus === 'PENDING') {
            w.push(`d.document_type_code = '01' AND d.status_code = 'AUT' AND pc.id IS NULL`);
        } else if (q.checkStatus === 'CHECKED') {
            w.push(`pc.id IS NOT NULL`);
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
             d.attempts::int AS attempts, d.authorization_number::text AS authorization_number,
             (pc.id IS NOT NULL) AS is_checked,
             pc.checked_by_name::text AS checked_by_name,
             pc.checked_at AS checked_at,
             pc.notes::text AS check_notes,
             (d.document_type_code = '01' AND d.status_code = 'AUT' AND pc.id IS NULL) AS can_check,
             (SELECT string_agg(DISTINCT sp.method_code::text, ',')
                FROM sri_document_payments sp WHERE sp.document_id = d.id) AS payment_methods
      FROM sri_documents d
      LEFT JOIN payment_checks pc
             ON pc.document_type = 'INVOICE' AND pc.document_id = d.id AND pc.company_id = ${co}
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
        if (lc) w.push(byLot('receipt_lines', 'receipt_id', 'r'));
        if (q.checkStatus === 'PENDING') {
            w.push(`r.kind = 'RECIBO' AND r.status_code = 'EMITIDO' AND pc.id IS NULL`);
        } else if (q.checkStatus === 'CHECKED') {
            w.push(`pc.id IS NOT NULL`);
        }
        branches.push(`
      SELECT 'rcp'::text AS tbl, r.kind::text AS kind,
             r.id, r.branch_id, r.series::text AS series, r.sequence::text AS sequence,
             r.status_code::text AS status_code,
             to_char(r.issue_date, 'YYYY-MM-DD') AS issue_date, r.created_at,
             r.buyer_name::text AS buyer_name, r.buyer_id_number::text AS buyer_id_number,
             NULL::text AS buyer_email, r.total,
             r.created_by_id, r.created_by_name::text AS created_by_name,
             NULL::text AS reason, r.related_receipt_id AS ref_id,
             NULL::text AS error_message,
             NULL::int AS attempts, NULL::text AS authorization_number,
             (pc.id IS NOT NULL) AS is_checked,
             pc.checked_by_name::text AS checked_by_name,
             pc.checked_at AS checked_at,
             pc.notes::text AS check_notes,
             (r.kind = 'RECIBO' AND r.status_code = 'EMITIDO' AND pc.id IS NULL) AS can_check,
             r.payment_method::text AS payment_methods
      FROM receipts r
      LEFT JOIN payment_checks pc
             ON pc.document_type = 'RECEIPT' AND pc.document_id = r.id AND pc.company_id = ${co}
      WHERE ${w.join(' AND ')}`);
    }

    return { sql: branches.join(' UNION ALL '), params };
}