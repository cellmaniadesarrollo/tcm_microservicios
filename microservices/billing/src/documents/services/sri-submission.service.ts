import { In } from 'typeorm';
import { SriDocumentLine } from '../../sri-documents/entities/sri-document-line.entity';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { BroadcastService } from '../../broadcast/service/broadcast.service';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { SriEnvironment } from '../../sri-catalogs/entities/sri-environment.entity';
import { SRI_BUCKET, sriXmlKey } from '../helpers/xml-storage.helper';
import { SriClientService, SriMessage } from './sri-client.service';
import { StockClientService } from './stock-client.service';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { PointsService } from '../../points/services/points.service';
import { OrderInvoiceReporter } from '../../order-invoicing/services/order-invoice.reporter';

const ST = {
  RECEIVED: 'RECIBIDO',
  PENDING: 'PPR',
  AUTHORIZED: 'AUT',
  NOT_AUTHORIZED: 'NAT',
  RETURNED: 'DEVUELTO',
} as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Mensajes del SRI -> columnas de error (código de 4 chars + texto completo). */
const errorFields = (msgs: SriMessage[]) => ({
  lastErrorCode: msgs[0]?.id?.slice(0, 4) ?? null,
  lastErrorMessage: msgs.length
    ? msgs.map((m) => `[${m.id}] ${m.message}${m.extra ? ` - ${m.extra}` : ''}`).join(' | ')
    : null,
});

const TOPIC_DOC_AUTHORIZED = 'ms.billing.document.authorized';
const fmtNumber = (series: string, sequence: string) =>
  `${series.slice(0, 3)}-${series.slice(3, 6)}-${sequence}`;

@Injectable()
export class SriSubmissionService {
  private readonly logger = new Logger(SriSubmissionService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly s3: AwsS3Service,
    private readonly sri: SriClientService,
    private readonly stock: StockClientService,
    private readonly broadcast: BroadcastService,
    private readonly kafka: KafkaProducerService,
    private readonly points: PointsService,
    private readonly orderReporter: OrderInvoiceReporter,
  ) { }

  /** Relee el documento ya guardado y avisa a la lista en vivo. Nunca lanza. */
  private async notify(companyId: string, id: string) {
    try {
      const d = await this.ds.getRepository(SriDocument).findOne({ where: { id, companyId } });
      if (!d) return;
      await this.broadcast.publishInvoiceUpdated({
        company_id: d.companyId,
        id: d.id,
        documentTypeCode: d.documentTypeCode,
        series: d.series,
        sequence: d.sequence,
        buyerName: d.buyerName,
        buyerIdNumber: d.buyerIdNumber,
        issueDate: d.issueDate,
        createdAt: d.createdAt,
        total: d.total,
        statusCode: d.statusCode,
        lastErrorMessage: d.lastErrorMessage ?? null,
      });
    } catch (e: any) {
      this.logger.warn(`notify falló: ${e?.message}`);
    }
  }

  /** Arma el payload del evento a partir del documento. */
  private toEvent(d: SriDocument, modified: SriDocument | null) {
    return {
      id: d.id,
      documentId: d.id,
      companyId: d.companyId,
      kind: d.documentTypeCode === '01' ? 'FACTURA' : 'NOTA_CREDITO',
      number: fmtNumber(d.series, d.sequence),
      accessKey: d.accessKey,
      authorizationNumber: d.authorizationNumber,
      authorizedAt: d.authorizedAt,
      issueDate: d.issueDate,
      buyerIdNumber: d.buyerIdNumber,
      buyerName: d.buyerName,
      buyerEmail: d.buyerEmail,
      total: d.total,
      reason: d.reason,
      modified: modified
        ? { number: fmtNumber(modified.series, modified.sequence), issueDate: modified.issueDate }
        : null,
      xml: d.xmlAuthorized,
      autoPrint: d.autoPrint ?? false,
    };
  }

  /** mainCode del XML -> calidad del producto (solo líneas con producto). */
  private async qualityByCode(companyId: string, documentId: string): Promise<Record<string, string>> {
    const lines = await this.ds
      .getRepository(SriDocumentLine)
      .find({ where: { documentId } });

    const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
    if (!ids.length) return {};

    const products = await this.ds
      .getRepository(ProductReplica)
      .find({ where: { id: In(ids), companyId } });
    const qualityById = new Map(
      products.filter((p) => p.qualityName).map((p) => [p.id, p.qualityName!.trim().toUpperCase()]),
    );

    const map: Record<string, string> = {};
    for (const l of lines) {
      const q = l.productId ? qualityById.get(l.productId) : undefined;
      if (q) map[l.mainCode] = q;
    }
    return map;
  }

  /** Publica el evento de documento autorizado (factura/NC). Nunca lanza. */
  private async publishAuthorized(companyId: string, id: string) {
    try {
      const repo = this.ds.getRepository(SriDocument);
      const d = await repo.findOne({ where: { id, companyId } });
      if (!d || !['01', '04'].includes(d.documentTypeCode)) return;

      let inv: SriDocument | null = null;
      if (d.documentTypeCode === '04' && d.modifiedDocumentId) {
        inv = await repo.findOne({ where: { id: d.modifiedDocumentId, companyId } });
      }

      const event: any = this.toEvent(d, inv);
      if (d.documentTypeCode === '01') {
        event.qualityByCode = await this.qualityByCode(companyId, d.id);
      }
      // La NC lleva su factura completa para que el dispatcher la envíe primero si falta.
      if (inv && inv.statusCode === ST.AUTHORIZED) {
        event.invoice = this.toEvent(inv, null);
        event.invoice.qualityByCode = await this.qualityByCode(companyId, inv.id);
      }

      await this.kafka.emit(
        TOPIC_DOC_AUTHORIZED,
        'billing.document.authorized',
        event,
        d.id,
        `doc-authorized-${d.id}`,
      );
    } catch (e: any) {
      this.logger.warn(`publishAuthorized falló: ${e?.message}`);
    }
  }

  /**
   * Puntos al autorizar: factura (01) suma, nota de crédito (04) resta.
   * Idempotente. Nunca rompe la autorización: si falla, solo se registra el error.
   */
  private async applyPoints(companyId: string, id: string) {
    try {
      await this.ds.transaction(async (m) => {
        const d = await m.findOne(SriDocument, { where: { id, companyId } });
        if (!d || d.statusCode !== ST.AUTHORIZED) return;
        await this.points.handleAuthorized(m, d);
      });
    } catch (e: any) {
      this.logger.error(`Puntos no aplicados al documento ${id}: ${e?.message}`, e?.stack);
    }
  }

  /** Envía al SRI y consulta la autorización. Se puede repetir sin riesgo. */
  async send(companyId: string, documentId: string) {
    const repo = this.ds.getRepository(SriDocument);
    const doc = await repo.findOne({ where: { id: documentId, companyId } });
    if (!doc) throw new NotFoundException('Documento no encontrado.');
    if (!doc.xmlSigned) throw new BadRequestException('El documento no está firmado.');
    if (!doc.accessKey) throw new BadRequestException('El documento no tiene clave de acceso.');
    if (doc.statusCode === ST.AUTHORIZED)
      return { id: doc.id, statusCode: doc.statusCode, authorizationNumber: doc.authorizationNumber };

    const envRow = await this.ds
      .getRepository(SriEnvironment)
      .findOne({ where: { code: doc.environmentCode } });
    if (!envRow?.receptionUrl || !envRow?.authorizationUrl)
      throw new BadRequestException(`Ambiente SRI sin URLs configuradas (${doc.environmentCode}).`);

    await repo.update({ id: doc.id, companyId }, { attempts: () => 'attempts + 1' });

    // 1) Recepción (se omite si ya fue recibida y solo falta autorizar)
    const alreadyReceived = doc.statusCode === ST.RECEIVED || doc.statusCode === ST.PENDING;
    if (!alreadyReceived) {
      let rec;
      try {
        rec = await this.sri.receive(envRow.receptionUrl, doc.xmlSigned);
      } catch (e: any) {
        this.logger.error(`SRI recepción no respondió: ${e?.message}`);
        throw new BadRequestException(`El SRI no respondió: ${e?.message}`);
      }

      // 43 = clave ya registrada, 70 = en procesamiento: se sigue a autorización.
      const continueToAuth = rec.messages.some((m) => m.id === '43' || m.id === '70');
      if (rec.state !== 'RECIBIDA' && !continueToAuth) {
        await repo.update(
          { id: doc.id, companyId },
          { statusCode: ST.RETURNED, ...errorFields(rec.messages) },
        );
        await this.notify(companyId, doc.id);
        void this.orderReporter.reportResult(doc.id); // 1) DEVUELTO
        this.logger.warn(`Documento ${doc.id} DEVUELTO: ${JSON.stringify(rec.messages)}`);
        return { id: doc.id, statusCode: ST.RETURNED, messages: rec.messages };
      }
      await repo.update(
        { id: doc.id, companyId },
        { statusCode: ST.RECEIVED, lastErrorCode: null, lastErrorMessage: null },
      );
      await this.notify(companyId, doc.id);
    }

    // 2) Autorización: hasta 4 consultas, 2 s entre cada una
    for (let i = 0; i < 4; i++) {
      await sleep(2000);
      const a = await this.sri.authorize(envRow.authorizationUrl, doc.accessKey);
      if (!a.state) continue; // el SRI aún no la procesó

      if (a.state === 'AUTORIZADO') {
        let key: string | null = null;
        try {
          key = await this.s3.putObject(
            sriXmlKey.authorized(doc.accessKey),
            Buffer.from(a.xml ?? '', 'utf8'),
            'application/xml',
            SRI_BUCKET,
          );
        } catch (e: any) {
          this.logger.error(`XML autorizado no subió a S3: ${e?.message}`);
        }
        await repo.update(
          { id: doc.id, companyId },
          {
            statusCode: ST.AUTHORIZED,
            authorizationNumber: a.number ?? null,
            authorizedAt: a.date ? new Date(a.date) : new Date(),
            xmlAuthorized: a.xml ?? null,
            xmlAuthorizedKey: key,
            lastErrorCode: null,
            lastErrorMessage: null,
            nextRetryAt: null,
          },
        );
        await this.notify(companyId, doc.id);
        if (doc.documentTypeCode === '04') await this.stock.returnCreditNote(companyId, doc.id);
        await this.applyPoints(companyId, doc.id);
        await this.publishAuthorized(companyId, doc.id); // NUEVO
        void this.orderReporter.reportResult(doc.id); // 2) AUTORIZADO
        this.logger.log(`Documento ${doc.id} AUTORIZADO (${a.number})`);
        return { id: doc.id, statusCode: ST.AUTHORIZED, authorizationNumber: a.number };
      }

      await repo.update(
        { id: doc.id, companyId },
        { statusCode: ST.NOT_AUTHORIZED, ...errorFields(a.messages) },
      );
      if (doc.documentTypeCode === '04')
        await repo.update({ id: doc.id, companyId }, { stockState: 'NONE' });
      await this.stock.giveBack(companyId, doc.id);
      await this.notify(companyId, doc.id);
      void this.orderReporter.reportResult(doc.id); // 3) NAT
      this.logger.warn(`Documento ${doc.id} NO AUTORIZADO: ${JSON.stringify(a.messages)}`);
      return { id: doc.id, statusCode: ST.NOT_AUTHORIZED, messages: a.messages };
    }

    // Sigue en procesamiento: PPR; se reintenta con el mismo endpoint
    await repo.update({ id: doc.id, companyId }, { statusCode: ST.PENDING });
    await this.notify(companyId, doc.id);
    return { id: doc.id, statusCode: ST.PENDING, pending: true };
  }
}