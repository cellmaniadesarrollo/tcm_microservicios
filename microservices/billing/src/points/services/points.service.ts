import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { PointsRule } from '../entities/points-rule.entity';
import { PointsLedger } from '../entities/points-ledger.entity';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';

export interface AwardParams {
  companyId: string;
  branchId?: string;
  customerId: string | number;
  driverId?: string;
  documentType: 'INVOICE' | 'RECEIPT';
  documentId: string;
  documentNumber: string;
  subtotal: number;
  total: number;
  createdBy?: string;
}

export interface ReverseParams {
  originalType: 'INVOICE' | 'RECEIPT';
  originalId: string;
  returnType: 'CREDIT_NOTE' | 'RETURN';
  returnId: string;
  returnNumber: string;
  returnedSubtotal: number;
  returnedTotal: number;
  createdBy?: string;
}

@Injectable()
export class PointsService {
  private readonly logger = new Logger(PointsService.name);

  /** Consumidor final: monto máximo permitido sin datos del cliente. */
  static readonly CF_LIMIT = 50;

  constructor(private readonly dataSource: DataSource) {}

  private round(v: number, mode: 'ROUND' | 'FLOOR'): number {
    const x = Math.round(v * 1e10) / 1e10; // evita errores de coma flotante
    return mode === 'FLOOR' ? Math.floor(x * 100) / 100 : Math.round(x * 100) / 100;
  }

  /**
   * Resuelve el id numérico del cliente a partir de la identificación del comprador.
   * Busca primero en customers_replica y luego en billing_data_replica (customer_ids[0]).
   * Devuelve null si no existe, está inactivo, es de otra empresa o es consumidor final.
   */
  async resolveCustomerId(
    em: EntityManager,
    companyId: string,
    idNumber?: string | null,
    idTypeCode?: string | null,
  ): Promise<number | null> {
    const num = idNumber?.trim();
    if (!num) return null;
    if (idTypeCode === '07' || num === '9999999999999') return null; // consumidor final

    const fromCustomers = await em.query(
      `SELECT id FROM customers_replica
       WHERE company_id = $1 AND id_number = $2 AND is_active = true
       LIMIT 1`,
      [companyId, num],
    );
    if (fromCustomers[0]?.id != null) {
      const n = Number(fromCustomers[0].id);
      if (Number.isFinite(n)) return n;
    }

    const fromBilling = await em.query(
      `SELECT customer_ids FROM billing_data_replica
       WHERE company_id = $1 AND id_number = $2 AND is_active = true
       LIMIT 1`,
      [companyId, num],
    );
    const ids: Array<number | string> | undefined = fromBilling[0]?.customer_ids;
    if (ids?.length) {
      const n = Number(ids[0]);
      if (Number.isFinite(n)) return n;
    }

    this.logger.warn(`PUNTOS: cliente no resuelto (company=${companyId}, id=${num})`);
    return null;
  }

  /**
   * Igual que awardForDocument pero un fallo NO rompe la transacción de la venta.
   * Usa un savepoint: si falla, se deshace solo lo de puntos.
   */
  async awardSafe(em: EntityManager, p: AwardParams): Promise<PointsLedger[]> {
    const qr = em.queryRunner;
    if (!qr) {
      try {
        return await this.awardForDocument(em, p);
      } catch (e: any) {
        this.logger.warn(`Puntos no asignados (${p.documentType} ${p.documentNumber}): ${e?.message}`);
        return [];
      }
    }

    await qr.query('SAVEPOINT points_sp');
    try {
      const rows = await this.awardForDocument(em, p);
      await qr.query('RELEASE SAVEPOINT points_sp');
      return rows;
    } catch (e: any) {
      await qr.query('ROLLBACK TO SAVEPOINT points_sp');
      this.logger.warn(`Puntos no asignados (${p.documentType} ${p.documentNumber}): ${e?.message}`);
      return [];
    }
  }

  /** Llamar DENTRO de la misma transacción que crea la factura/recibo. */
  async awardForDocument(em: EntityManager, p: AwardParams): Promise<PointsLedger[]> {
    const ledger = em.getRepository(PointsLedger);

    // idempotencia: este documento ya otorgó puntos
    const already = await ledger.count({
      where: { documentType: p.documentType, documentId: p.documentId, movementType: 'EARN' },
    });
    if (already > 0) return [];

    const now = new Date();
    const rule = await em
      .getRepository(PointsRule)
      .createQueryBuilder('r')
      .where('r.companyId = :c AND r.active = true', { c: p.companyId })
      .andWhere('(r.branchId IS NULL OR r.branchId = :b)', { b: p.branchId ?? null })
      .andWhere('(r.validFrom IS NULL OR r.validFrom <= :n)', { n: now })
      .andWhere('(r.validTo IS NULL OR r.validTo >= :n)', { n: now })
      .orderBy('r.branchId', 'ASC', 'NULLS LAST') // la regla de sucursal gana
      .getOne();

    // LOG TEMPORAL (quitar cuando funcione)
    this.logger.log(
      `PUNTOS regla=${rule?.id ?? 'NINGUNA'} appliesTo=${rule?.appliesTo} doc=${p.documentType} subtotal=${p.subtotal} total=${p.total} customer=${p.customerId}`,
    );

    if (!rule || !rule.appliesTo.includes(p.documentType)) return [];

    const base = rule.baseAmount === 'TOTAL' ? p.total : p.subtotal;
    if (base < Number(rule.minAmount)) return [];

    const total = this.round(base / Number(rule.amountPerPoint), rule.rounding);
    if (total <= 0) return [];

    const driverPts = p.driverId
      ? this.round((total * Number(rule.driverSharePct)) / 100, rule.rounding)
      : 0;
    const customerPts = this.round(total - driverPts, rule.rounding);

    const rows: Array<Pick<PointsLedger, 'beneficiaryId' | 'beneficiaryType' | 'points'>> = [];
    if (customerPts > 0) {
      rows.push({
        beneficiaryId: String(p.customerId),
        beneficiaryType: 'CUSTOMER',
        points: customerPts.toFixed(2),
      });
    }
    if (driverPts > 0) {
      rows.push({
        beneficiaryId: p.driverId!,
        beneficiaryType: 'DRIVER',
        points: driverPts.toFixed(2),
      });
    }
    if (!rows.length) return [];

    return ledger.save(
      rows.map((r) =>
        ledger.create({
          ...r,
          companyId: p.companyId,
          branchId: p.branchId ?? null,
          movementType: 'EARN',
          documentType: p.documentType,
          documentId: p.documentId,
          documentNumber: p.documentNumber,
          ruleId: rule.id,
          baseAmount: base.toFixed(2),
          createdBy: p.createdBy ?? null,
        }),
      ),
    );
  }

  /** Nota de crédito / devolución: reversa proporcional al monto devuelto. */
  async reverseForDocument(em: EntityManager, p: ReverseParams): Promise<PointsLedger[]> {
    const repo = em.getRepository(PointsLedger);

    // idempotencia: esta NC/retorno ya reversó
    const done = await repo.count({
      where: { documentType: p.returnType, documentId: p.returnId, movementType: 'REVERSAL' },
    });
    if (done > 0) return [];

    const earns = await repo.find({
      where: { documentType: p.originalType, documentId: p.originalId, movementType: 'EARN' },
    });
    if (!earns.length) return [];

    const out: PointsLedger[] = [];
    for (const e of earns) {
      const rule = e.ruleId
        ? await em.getRepository(PointsRule).findOne({ where: { id: e.ruleId } })
        : null;

      const returnedBase = rule?.baseAmount === 'TOTAL' ? p.returnedTotal : p.returnedSubtotal;
      const earnedBase = Number(e.baseAmount ?? 0);
      if (earnedBase <= 0) continue;

      const ratio = Math.min(1, returnedBase / earnedBase);

      // lo ya revertido por devoluciones anteriores de este mismo EARN
      const raw = await repo
        .createQueryBuilder('l')
        .select('COALESCE(SUM(l.points),0)', 'sum')
        .where('l.reversesLedgerId = :id', { id: e.id })
        .getRawOne<{ sum: string }>();
      const remaining = Number(e.points) - Math.abs(Number(raw?.sum ?? 0));

      const toReverse = Math.min(remaining, this.round(Number(e.points) * ratio, 'ROUND'));
      if (toReverse <= 0) continue;

      out.push(
        await repo.save(
          repo.create({
            companyId: e.companyId,
            branchId: e.branchId,
            beneficiaryId: e.beneficiaryId,
            beneficiaryType: e.beneficiaryType,
            movementType: 'REVERSAL',
            points: (-toReverse).toFixed(2),
            documentType: p.returnType,
            documentId: p.returnId,
            documentNumber: p.returnNumber,
            reversesLedgerId: e.id,
            ruleId: e.ruleId,
            baseAmount: returnedBase.toFixed(2),
            createdBy: p.createdBy ?? null,
          }),
        ),
      );
    }
    return out;
  }

  /** Documentos SRI: llamar UNA vez cuando el SRI autoriza (AUT). */
  async handleAuthorized(em: EntityManager, doc: SriDocument): Promise<PointsLedger[]> {
    const number = `${doc.series.slice(0, 3)}-${doc.series.slice(3)}-${String(doc.sequence).padStart(9, '0')}`;

    if (doc.documentTypeCode === '01') {
      if (!doc.customerId) {
        this.logger.log(`PUNTOS factura ${number} sin customerId: no se asignan puntos`);
        return []; // consumidor final o cliente no resuelto
      }
      return this.awardSafe(em, {
        companyId: doc.companyId,
        branchId: doc.branchId ?? undefined,
        customerId: String(doc.customerId),
        driverId: doc.driverId ?? undefined,
        documentType: 'INVOICE',
        documentId: doc.id,
        documentNumber: number,
        subtotal: Number(doc.subtotal),
        total: Number(doc.total),
      });
    }

    if (doc.documentTypeCode === '04' && doc.modifiedDocumentId) {
      return this.reverseForDocument(em, {
        originalType: 'INVOICE',
        originalId: doc.modifiedDocumentId,
        returnType: 'CREDIT_NOTE',
        returnId: doc.id,
        returnNumber: number,
        returnedSubtotal: Number(doc.subtotal),
        returnedTotal: Number(doc.total),
      });
    }
    return [];
  }

  async getBalance(companyId: string, beneficiaryId: string, em?: EntityManager): Promise<number> {
    const manager = em ?? this.dataSource.manager;
    const r = await manager
      .getRepository(PointsLedger)
      .createQueryBuilder('l')
      .select('COALESCE(SUM(l.points),0)', 'balance')
      .where('l.companyId = :companyId AND l.beneficiaryId = :beneficiaryId', {
        companyId,
        beneficiaryId,
      })
      .getRawOne<{ balance: string }>();
    return Number(r?.balance ?? 0);
  }

  async getHistory(companyId: string, beneficiaryId: string, limit = 50, offset = 0) {
    return this.dataSource.getRepository(PointsLedger).find({
      where: { companyId, beneficiaryId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
  }
}