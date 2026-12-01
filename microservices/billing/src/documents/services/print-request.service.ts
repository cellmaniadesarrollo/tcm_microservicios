import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { Receipt } from '../../receipts/entities/receipt.entity';
import { formatReceiptNumber } from '../../receipts/helpers/receipt-number.helper';

const TOPIC_PRINT = 'ms.billing.document.print';

@Injectable()
export class PrintRequestService {
  constructor(private readonly ds: DataSource, private readonly kafka: KafkaProducerService) {}

  async request(companyId: string, id: string, type: 'INVOICE' | 'RECEIPT') {
    const printRequestId = randomUUID();
    const event = type === 'INVOICE'
      ? await this.invoiceEvent(companyId, id)
      : await this.receiptEvent(companyId, id);

    const ok = await this.kafka.emit(
      TOPIC_PRINT,
      'billing.document.print',
      { ...event, printRequestId },
      id,
      `doc-print-${printRequestId}`,
    );
    if (!ok) throw new BadRequestException('No se pudo encolar la impresión.');
    return { queued: true };
  }

  private async invoiceEvent(companyId: string, id: string) {
    const d = await this.ds.getRepository(SriDocument).findOne({ where: { id, companyId } });
    if (!d) throw new NotFoundException('Factura no encontrada.');
    if (d.documentTypeCode !== '01' || d.statusCode !== 'AUT' || !d.xmlAuthorized)
      throw new BadRequestException('Solo se imprimen facturas autorizadas.');
    return {
      id: d.id,
      documentId: d.id,
      companyId: d.companyId,
      kind: 'FACTURA',
      number: `${d.series.slice(0, 3)}-${d.series.slice(3, 6)}-${d.sequence}`,
      authorizedAt: d.authorizedAt,
      xml: d.xmlAuthorized,
    };
  }

  private async receiptEvent(companyId: string, id: string) {
    const r = await this.ds.getRepository(Receipt).findOne({
      where: { id, companyId },
      relations: { lines: true },
      order: { lines: { position: 'ASC' } },
    });
    if (!r) throw new NotFoundException('Recibo no encontrado.');
    if (r.kind !== 'RECIBO' || r.statusCode !== 'EMITIDO')
      throw new BadRequestException('Solo se imprimen recibos emitidos.');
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