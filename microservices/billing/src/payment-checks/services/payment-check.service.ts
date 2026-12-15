import { Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { Receipt } from '../../receipts/entities/receipt.entity';
import { PaymentCheck, PaymentCheckDocType } from '../entities/payment-check.entity';
import { PAYMENT_CHECK_DOC_TYPES } from '../dto/check-payment.dto';
import { creatorFields } from '../../users-employees-events/helpers/creator.helper';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PaymentChecksService {
  constructor(private readonly ds: DataSource) {}

  /** Marca un documento como revisado. Inmutable: no hay update ni delete. */
  async check(
    companyId: string,
    userId: string,
    dto: { documentType: PaymentCheckDocType; documentId: string; notes?: string },
  ) {
    this.validate(companyId, userId, dto);

    const snap = await this.loadSnapshot(companyId, dto.documentType, dto.documentId);
    const { createdByName } = await creatorFields(this.ds, userId);

    try {
      await this.ds.getRepository(PaymentCheck).insert({
        companyId,
        branchId: snap.branchId,
        documentType: dto.documentType,
        documentId: dto.documentId,
        checkedTotal: snap.total,
        checkedMethods: snap.methods,
        checkedById: userId,
        checkedByName: createdByName ?? 'Sin nombre',
        checkedAt: new Date(),
        notes: dto.notes?.trim() || null,
      });
    } catch (e: any) {
      // El índice único cubre la carrera de dos admins revisando a la vez.
      if (e?.code === '23505')
        throw new RpcException({ status: 409, message: 'Este documento ya fue revisado.' });
      throw e;
    }

    return { ok: true };
  }

  /** Consulta puntual del check de un documento (para el detalle). */
  async findOne(companyId: string, documentType: PaymentCheckDocType, documentId: string) {
    const row = await this.ds.getRepository(PaymentCheck).findOne({
      where: { companyId, documentType, documentId },
    });
    if (!row) return { checked: false };
    return {
      checked: true,
      checkedById: row.checkedById,
      checkedByName: row.checkedByName,
      checkedAt: row.checkedAt,
      checkedTotal: row.checkedTotal,
      checkedMethods: row.checkedMethods,
      notes: row.notes,
    };
  }

  private validate(
    companyId: string,
    userId: string,
    dto: { documentType: string; documentId: string; notes?: string },
  ) {
    const bad = (message: string) => new RpcException({ status: 400, message });
    if (!companyId || !UUID_RE.test(companyId)) throw bad('companyId inválido.');
    if (!userId || !UUID_RE.test(userId)) throw bad('Usuario revisor inválido.');
    if (!PAYMENT_CHECK_DOC_TYPES.includes(dto.documentType as any)) throw bad('documentType inválido.');
    if (!dto.documentId || !UUID_RE.test(dto.documentId)) throw bad('documentId inválido.');
    if (dto.notes && dto.notes.length > 500) throw bad('Las notas no pueden superar 500 caracteres.');
  }

  private async loadSnapshot(companyId: string, type: PaymentCheckDocType, id: string) {
    if (type === 'INVOICE') {
      const d = await this.ds.getRepository(SriDocument).findOne({
        where: { id, companyId },
        relations: { payments: true },
      });
      if (!d || d.documentTypeCode !== '01')
        throw new RpcException({ status: 404, message: 'Factura no encontrada.' });
      if (d.statusCode !== 'AUT')
        throw new RpcException({ status: 400, message: 'Solo se pueden revisar facturas autorizadas.' });
      return {
        branchId: d.branchId,
        total: d.total,
        methods: [...new Set(d.payments.map((x) => x.methodCode))].join(',') || null,
      };
    }

    const r = await this.ds.getRepository(Receipt).findOne({ where: { id, companyId } });
    if (!r || r.kind !== 'RECIBO')
      throw new RpcException({ status: 404, message: 'Recibo no encontrado.' });
    if (r.statusCode !== 'EMITIDO')
      throw new RpcException({ status: 400, message: 'Solo se pueden revisar recibos emitidos.' });
    return { branchId: r.branchId, total: r.total, methods: r.paymentMethod };
  }
}