import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, In } from 'typeorm';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { Receipt } from '../../receipts/entities/receipt.entity';
import { formatReceiptNumber } from '../../receipts/helpers/receipt-number.helper';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';

const TOPIC_PRINT = 'ms.billing.document.print';

export type PrintFormat = 'FULL' | 'MINIMAL' | 'WARRANTY';
export type OpenBoxCondition = 'OPEN_BOX' | 'ORIGINAL_OPEN_BOX';

const norm = (s?: string | null) => (s ?? '').trim().toUpperCase().replace(/[\s_-]+/g, ' ');
const QUALITY_TO_CONDITION: Record<string, OpenBoxCondition> = {
  'OPEN BOX': 'OPEN_BOX',
  'ORIGINAL OPEN BOX': 'ORIGINAL_OPEN_BOX',
};

// Calidades que dan garantía en FACTURAS
const INVOICE_WARRANTY_QUALITIES = new Set(['OPEN BOX', 'ORIGINAL OPEN BOX', 'ORIGINAL CELL']);

@Injectable()
export class PrintRequestService {
  constructor(private readonly ds: DataSource, private readonly kafka: KafkaProducerService) {}

  async request(companyId: string, id: string, type: 'INVOICE' | 'RECEIPT', format: PrintFormat = 'FULL') {
    const printRequestId = randomUUID();
    const event = type === 'INVOICE'
      ? await this.invoiceEvent(companyId, id, format)
      : await this.receiptEvent(companyId, id, format);

    const ok = await this.kafka.emit(
      TOPIC_PRINT,
      'billing.document.print',
      { ...event, printRequestId, format },
      id,
      `doc-print-${printRequestId}`,
    );
    if (!ok) throw new BadRequestException('No se pudo encolar la impresión.');
    return { queued: true };
  }

  /** Recibos: el front muestra "Solo garantía" si hay Open Box. */
  async printOptions(companyId: string, id: string) {
    const r = await this.loadReceipt(companyId, id);
    const items = await this.openBoxItems(r);
    return { hasOpenBox: items.length > 0 };
  }

  /** Facturas: el front muestra "Solo garantía" si hay Original Cell u Open Box. */
  async invoicePrintOptions(companyId: string, id: string) {
    const d = await this.ds.getRepository(SriDocument).findOne({ where: { id, companyId } });
    if (!d?.xmlAuthorized) throw new NotFoundException('Factura no encontrada.');
    const q = await this.invoiceQualities(companyId, d.xmlAuthorized);
    const vals = Object.values(q).map(norm);
    return {
      hasOriginalCell: vals.includes('ORIGINAL CELL'),
      hasOpenBox: vals.some((v) => v === 'OPEN BOX' || v === 'ORIGINAL OPEN BOX'),
      hasWarranty: vals.some((v) => INVOICE_WARRANTY_QUALITIES.has(v)),
    };
  }

  /** codigoPrincipal (sku) -> calidad. El XML puede venir escapado. */
  private async invoiceQualities(companyId: string, xml: string): Promise<Record<string, string>> {
    const codes = [
      ...xml.matchAll(/(?:<|&lt;)codigoPrincipal(?:>|&gt;)(.*?)(?:<|&lt;)\/codigoPrincipal/g),
    ].map((m) => m[1].trim()).filter(Boolean);
    const products = codes.length
      ? await this.ds.getRepository(ProductReplica).find({ where: { companyId, sku: In(codes) } })
      : [];
    const qualityByCode: Record<string, string> = {};
    for (const p of products) if (p.qualityName) qualityByCode[p.sku] = p.qualityName;
    return qualityByCode;
  }

  private async invoiceEvent(companyId: string, id: string, format: PrintFormat = 'FULL') {
    const d = await this.ds.getRepository(SriDocument).findOne({ where: { id, companyId } });
    if (!d) throw new NotFoundException('Factura no encontrada.');
    if (d.documentTypeCode !== '01' || d.statusCode !== 'AUT' || !d.xmlAuthorized)
      throw new BadRequestException('Solo se imprimen facturas autorizadas.');

    const qualityByCode = await this.invoiceQualities(companyId, d.xmlAuthorized);

    if (format === 'WARRANTY') {
      const has = Object.values(qualityByCode).some((v) => INVOICE_WARRANTY_QUALITIES.has(norm(v)));
      if (!has) throw new BadRequestException('Esta factura no tiene productos con garantía.');
    }

    console.log('INVOICE print', { format, qualityByCode });

    return {
      id: d.id,
      documentId: d.id,
      companyId: d.companyId,
      kind: 'FACTURA',
      number: `${d.series.slice(0, 3)}-${d.series.slice(3, 6)}-${d.sequence}`,
      authorizedAt: d.authorizedAt,
      xml: d.xmlAuthorized,
      qualityByCode,
    };
  }

  private async loadReceipt(companyId: string, id: string) {
    const r = await this.ds.getRepository(Receipt).findOne({
      where: { id, companyId },
      relations: { lines: true },
      order: { lines: { position: 'ASC' } },
    });
    if (!r) throw new NotFoundException('Recibo no encontrado.');
    return r;
  }

  /** Líneas cuyo producto tiene calidad OPEN BOX u ORIGINAL OPEN BOX. */
  private async openBoxItems(r: Receipt) {
    const lines = r.lines ?? [];
    const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
    if (!ids.length) return [];

    const products = await this.ds
      .getRepository(ProductReplica)
      .find({ where: { id: In(ids), companyId: r.companyId } });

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

  private async receiptEvent(companyId: string, id: string, format: PrintFormat) {
    const r = await this.loadReceipt(companyId, id);
    if (r.kind !== 'RECIBO' || r.statusCode !== 'EMITIDO')
      throw new BadRequestException('Solo se imprimen recibos emitidos.');

    const openBoxItems = await this.openBoxItems(r);
    if (format === 'WARRANTY' && !openBoxItems.length)
      throw new BadRequestException('Este recibo no tiene productos Open Box.');

    console.log('RECEIPT print', { format, openBoxItems });

    return {
      id: r.id,
      documentId: r.id,
      companyId: r.companyId,
      kind: 'RECIBO',
      number: formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
      series: r.series,
      issueDate: r.issueDate,
      buyerIdNumber: r.buyerIdNumber,
      buyerName: r.buyerName,
      paymentMethod: r.paymentMethod,
      subtotal: r.subtotal,
      total: r.total,
      createdByName: r.createdByName,
      openBoxItems,
      lines: r.lines.map((l) => ({
        position: l.position,
        mainCode: l.mainCode,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discount: l.discount,
        lineTotal: l.lineTotal,
      })),
    };
  }
}