import { Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource, In } from 'typeorm';
import { SriDocument } from '../entities/sri-document.entity';
import { SriDocumentLine } from '../entities/sri-document-line.entity';
import { SriDocumentLink } from '../entities/sri-document-link.entity';
import { Receipt } from '../../receipts/entities/receipt.entity';
import { ReceiptLine } from '../../receipts/entities/receipt-line.entity';
import { BranchReplica } from '../../companies/entities/branch-replica.entity';

import {
    DOC_KIND_OPTIONS, DOC_SORT_COLUMNS, DOC_SORT_DIRECTIONS, DOC_SORT_OPTIONS, DOC_SOURCES, DOC_STATUSES,
} from '../constants/sri-documents-list.constants';
import { buildDocumentsUnion } from '../helpers/documents-union.helper';
import { formatDocumentNumber } from '../helpers/document-number.helper';
import { formatReceiptNumber } from '../../receipts/helpers/receipt-number.helper';
import { ListDocumentsQueryDto } from '../dto/list-sri-documents-query.dto';
import { LotReplica } from '../../lots-replica/entities/lot-replica.entity';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';

@Injectable()
export class SriDocumentsQueryService {
    constructor(private readonly ds: DataSource) { }

    async list(companyId: string, q: ListDocumentsQueryDto) {
        if (q.lotCode && !q.search?.trim()) {
            throw new RpcException({ status: 400, message: 'Para buscar por lote se necesita el SKU' });
        }
        if (q.dateFrom && q.dateTo && q.dateFrom > q.dateTo) {
            throw new RpcException({ status: 400, message: 'dateFrom no puede ser mayor que dateTo' });
        }
        const page = q.page ?? 1;
        const limit = q.limit ?? 20;

        const { sql, params } = buildDocumentsUnion(companyId, q);
        const filters = q.includeFilters ? { filters: await this.filters(companyId) } : {};
        if (!sql) {
            return { items: [], meta: { page, limit, total: 0, totalPages: 0 }, ...filters };
        }

        const col = DOC_SORT_COLUMNS[q.sortBy ?? 'createdAt'] ?? 'created_at';
        const dir = q.sortDir === 'ASC' ? 'ASC' : 'DESC';

        const [rows, cnt] = await Promise.all([
            this.ds.query(
                `SELECT * FROM (${sql}) u ORDER BY u.${col} ${dir}, u.id ASC LIMIT ${Number(limit)} OFFSET ${(page - 1) * limit}`,
                params,
            ),
            this.ds.query(`SELECT COUNT(*)::int AS n FROM (${sql}) u`, params),
        ]);
        const total: number = cnt[0]?.n ?? 0;

        const items = await this.enrich(rows);

        return {
            items,
            meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
            ...filters,
        };
    }

    /** Completa solo las filas de la página: origen, conteos, referencias y sucursal. */
    private async enrich(rows: any[]) {
        if (!rows.length) return [];

        const sriRows = rows.filter((r) => r.tbl === 'sri');
        const rcpRows = rows.filter((r) => r.tbl === 'rcp');
        const sriIds = sriRows.map((r) => r.id);
        const rcpIds = rcpRows.map((r) => r.id);
        const sriRefIds = [...new Set(sriRows.map((r) => r.ref_id).filter(Boolean))] as string[];
        const rcpRefIds = [...new Set(rcpRows.map((r) => r.ref_id).filter(Boolean))] as string[];
        const branchIds = [...new Set(rows.map((r) => r.branch_id).filter(Boolean))] as string[];

        const [links, sriAgg, rcpAgg, sriRefs, rcpRefs, branches] = await Promise.all([
            sriIds.length
                ? this.ds.getRepository(SriDocumentLink).find({ where: { documentId: In(sriIds) } })
                : Promise.resolve([] as SriDocumentLink[]),
            sriIds.length
                ? this.ds.getRepository(SriDocumentLine).createQueryBuilder('l')
                    .select('l.documentId', 'id')
                    .addSelect('COUNT(*)::int', 'linesCount')
                    .addSelect('COALESCE(SUM(l.quantity),0)', 'itemsCount')
                    .where('l.documentId IN (:...ids)', { ids: sriIds })
                    .groupBy('l.documentId').getRawMany()
                : Promise.resolve([] as any[]),
            rcpIds.length
                ? this.ds.getRepository(ReceiptLine).createQueryBuilder('l')
                    .select('l.receiptId', 'id')
                    .addSelect('COUNT(*)::int', 'linesCount')
                    .addSelect('COALESCE(SUM(l.quantity),0)', 'itemsCount')
                    .where('l.receiptId IN (:...ids)', { ids: rcpIds })
                    .groupBy('l.receiptId').getRawMany()
                : Promise.resolve([] as any[]),
            sriRefIds.length
                ? this.ds.getRepository(SriDocument).find({
                    select: { id: true, series: true, sequence: true }, where: { id: In(sriRefIds) }
                })
                : Promise.resolve([] as SriDocument[]),
            rcpRefIds.length
                ? this.ds.getRepository(Receipt).find({
                    select: { id: true, kind: true, series: true, sequence: true }, where: { id: In(rcpRefIds) }
                })
                : Promise.resolve([] as Receipt[]),
            branchIds.length
                ? this.ds.getRepository(BranchReplica).find({ select: { id: true, name: true }, where: { id: In(branchIds) } })
                : Promise.resolve([] as BranchReplica[]),
        ]);

        const linkBy = new Map<string, SriDocumentLink>(
            links.map((l): [string, SriDocumentLink] => [l.documentId, l]),
        );
        const aggBy = new Map<string, any>(
            [...sriAgg, ...rcpAgg].map((a: any): [string, any] => [a.id, a]),
        );
        const refNum = new Map<string, string>([
            ...sriRefs.map((d): [string, string] => [d.id, formatDocumentNumber(d.series, d.sequence)]),
            ...rcpRefs.map((r): [string, string] => [r.id, formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence })]),
        ]);
        const branchName = new Map<string, string>(
            branches.map((b): [string, string] => [b.id, b.name]),
        );

        const productsBy = await this.loadProducts(sriIds, rcpIds);

        return rows.map((r) => {
            const isSri = r.tbl === 'sri';
            const link = isSri ? linkBy.get(r.id) : undefined;
            const agg = aggBy.get(r.id);
            return {
                id: r.id,
                kind: r.kind,
                number: isSri
                    ? formatDocumentNumber(r.series, r.sequence)
                    : formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
                statusCode: r.status_code,
                issueDate: r.issue_date,
                createdAt: r.created_at,
                buyerName: r.buyer_name,
                buyerIdNumber: r.buyer_id_number,
                buyerEmail: r.buyer_email,
                total: r.total,
                createdById: r.created_by_id,
                createdByName: r.created_by_name,
                branchId: r.branch_id,
                branchName: branchName.get(r.branch_id) ?? null,
                reason: r.reason,
                /** NC/ND: factura modificada. RETORNO: recibo devuelto. */
                refId: r.ref_id,
                refNumber: r.ref_id ? refNum.get(r.ref_id) ?? null : null,
                errorMessage: r.error_message,
                attempts: r.attempts,
                authorizationNumber: r.authorization_number,
                source: link?.source ?? 'DIRECT',
                sourceId: link?.sourceId ?? null,
                linesCount: agg?.linesCount ?? 0,
                itemsCount: Number(agg?.itemsCount ?? 0),
                products: productsBy.get(r.id) ?? [],
                // Revisión de pagos
                isChecked: !!r.is_checked,
                checkedByName: r.checked_by_name ?? null,
                checkedAt: r.checked_at ?? null,
                checkNotes: r.check_notes ?? null,
                canCheck: !!r.can_check,
                paymentMethods: r.payment_methods
                    ? String(r.payment_methods).split(',').filter(Boolean)
                    : [],
            };
        });
    }

    private async loadProducts(sriIds: string[], rcpIds: string[]) {
        const [sri, rcp] = await Promise.all([
            sriIds.length
                ? this.ds.getRepository(SriDocumentLine).find({ where: { documentId: In(sriIds) }, order: { position: 'ASC' } })
                : Promise.resolve([] as SriDocumentLine[]),
            rcpIds.length
                ? this.ds.getRepository(ReceiptLine).find({ where: { receiptId: In(rcpIds) }, order: { position: 'ASC' } })
                : Promise.resolve([] as ReceiptLine[]),
        ]);
        const lines = [
            ...sri.map((l) => ({ docId: l.documentId, line: l })),
            ...rcp.map((l) => ({ docId: l.receiptId, line: l })),
        ];
        const lotIds = [...new Set(lines.map((x) => x.line.lotId).filter(Boolean))] as string[];
        const productIds = [...new Set(lines.map((x) => x.line.productId).filter(Boolean))] as string[];

        const [lots, products] = await Promise.all([
            lotIds.length ? this.ds.getRepository(LotReplica).findBy({ id: In(lotIds) }) : Promise.resolve([] as LotReplica[]),
            productIds.length ? this.ds.getRepository(ProductReplica).findBy({ id: In(productIds) }) : Promise.resolve([] as ProductReplica[]),
        ]);
        const lotBy = new Map(lots.map((l) => [l.id, l.code] as const));
        const skuBy = new Map(products.map((p) => [p.id, p.sku] as const));

        const result = new Map<string, any[]>();
        for (const { docId, line } of lines) {
            const list = result.get(docId) ?? [];
            list.push({
                id: line.id,
                sku: (line.productId && skuBy.get(line.productId)) || line.mainCode,
                name: line.description,
                quantity: Number(line.quantity),
                lotCode: (line.lotId && lotBy.get(line.lotId)) || null,
            });
            result.set(docId, list);
        }
        return result;
    }

    /** Opciones para los selects. Van por compañía, no por los filtros activos. */
    private async filters(companyId: string) {
        const [kindRows, creators, branchRows, range] = await Promise.all([
            this.ds.query(
                `SELECT kind, status_code, COUNT(*)::int AS n FROM (
           SELECT CASE document_type_code WHEN '04' THEN 'NOTA_CREDITO' WHEN '05' THEN 'NOTA_DEBITO' ELSE 'FACTURA' END AS kind, status_code
             FROM sri_documents WHERE company_id = $1
           UNION ALL
           SELECT kind, status_code FROM receipts WHERE company_id = $1
         ) t GROUP BY kind, status_code`, [companyId]),
            this.ds.query(
                `SELECT created_by_id AS id, MAX(created_by_name) AS name FROM (
           SELECT created_by_id, created_by_name FROM sri_documents WHERE company_id = $1 AND created_by_id IS NOT NULL
           UNION ALL
           SELECT created_by_id, created_by_name FROM receipts WHERE company_id = $1 AND created_by_id IS NOT NULL
         ) t GROUP BY created_by_id ORDER BY MAX(created_by_name)`, [companyId]),
            this.ds.query(
                `SELECT branch_id AS id, COUNT(*)::int AS count FROM (
           SELECT branch_id FROM sri_documents WHERE company_id = $1 AND branch_id IS NOT NULL
           UNION ALL
           SELECT branch_id FROM receipts WHERE company_id = $1
         ) t GROUP BY branch_id`, [companyId]),
            this.ds.query(
                `SELECT to_char(MIN(issue_date),'YYYY-MM-DD') AS "dateMin", to_char(MAX(issue_date),'YYYY-MM-DD') AS "dateMax" FROM (
           SELECT issue_date FROM sri_documents WHERE company_id = $1
           UNION ALL
           SELECT issue_date FROM receipts WHERE company_id = $1
         ) t`, [companyId]),
        ]);

        const sum = (key: 'kind' | 'status_code') => {
            const m = new Map<string, number>();
            for (const r of kindRows) m.set(r[key], (m.get(r[key]) ?? 0) + r.n);
            return m;
        };
        const byKind = sum('kind');
        const byStatus = sum('status_code');

        const ids = branchRows.map((b: any) => b.id);
        const names: Pick<BranchReplica, 'id' | 'name'>[] = ids.length
            ? await this.ds.getRepository(BranchReplica).find({ select: { id: true, name: true }, where: { id: In(ids) } })
            : [];
        const nameBy = new Map<string, string>(
            names.map((b): [string, string] => [b.id, b.name]),
        );

        return {
            kinds: DOC_KIND_OPTIONS.map((k) => ({ ...k, count: byKind.get(k.value) ?? 0 })),
            statuses: DOC_STATUSES.map((s) => ({ ...s, count: byStatus.get(s.value) ?? 0 })),
            sources: DOC_SOURCES,
            createdBy: creators,
            branches: branchRows.map((b: any) => ({ id: b.id, name: nameBy.get(b.id) ?? 'Sucursal', count: b.count })),
            sortOptions: DOC_SORT_OPTIONS,
            sortDirections: DOC_SORT_DIRECTIONS,
            ranges: { dateMin: range[0]?.dateMin ?? null, dateMax: range[0]?.dateMax ?? null },
        };
    }
}