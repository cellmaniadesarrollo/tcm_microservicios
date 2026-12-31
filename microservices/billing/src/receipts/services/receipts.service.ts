import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { DiscountInput, DiscountsService } from '../../discounts/services/discounts.service';
import { CreateReceiptDto } from '../dto/create-receipt.dto';
import { Receipt } from '../entities/receipt.entity';
import { formatReceiptNumber } from '../helpers/receipt-number.helper';
import { ReceiptSequenceService } from './receipt-sequence.service';
import { StockClientService } from '../../documents/services/stock-client.service';
import { BroadcastService } from '../../broadcast/service/broadcast.service';
import { ReceiptLine } from '../entities/receipt-line.entity';
import { NotFoundException } from '@nestjs/common';
import { CreateReturnDto } from '../dto/create-return.dto';
import { KafkaProducerService } from '../../kafka/kafka.producer';
import { PointsService } from '../../points/services/points.service';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';

const TOPIC_RECEIPT_CREATED = 'ms.billing.receipt.created';

const toCents = (n: number) => Math.round(n * 100 + Number.EPSILON);
const money = (cents: number) => (cents / 100).toFixed(2);

import { creatorFields } from '../../users-employees-events/helpers/creator.helper';
import { findOpenBoxItems } from '../helpers/open-box.helper';

@Injectable()
export class ReceiptsService {
  constructor(
    private readonly ds: DataSource,
    private readonly sequences: ReceiptSequenceService,
    private readonly discounts: DiscountsService,
    private readonly stock: StockClientService,
    private readonly broadcast: BroadcastService,
    private readonly kafka: KafkaProducerService,
    private readonly points: PointsService,
  ) {}

  /** Avisa a la lista en vivo. emit() nunca lanza. */
  private async notify(r: Receipt) {
    try {
      await this.broadcast.publishReceiptUpdated({
        company_id: r.companyId,
        id: r.id,
        kind: r.kind,
        number: formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
        buyerName: r.buyerName,
        buyerIdNumber: r.buyerIdNumber,
        issueDate: r.issueDate,
        createdAt: r.createdAt,
        total: r.total,
        statusCode: r.statusCode,
        createdByName: r.createdByName,
        relatedReceiptId: r.relatedReceiptId,
        subtotal: r.subtotal,
        totalDiscount: r.totalDiscount,
        vatValue: r.vatValue,
        lines: r.lines,
      });
    } catch { /* nunca debe romper la venta */ }
  }

  /** Pide imprimir un recibo recién creado. Nunca lanza. */
  private async publishPrint(r: Receipt) {
    console.log('publishPrint', { autoPrint: r.autoPrint, kind: r.kind, lines: r.lines?.length });
    if (!r.autoPrint || r.kind !== 'RECIBO') return;
    try {
      const openBoxItems = await this.openBoxItems(r); // NUEVO

      await this.kafka.emit(
        TOPIC_RECEIPT_CREATED,
        'billing.receipt.created',
        {
          id: r.id,
          documentId: r.id,
          companyId: r.companyId,
          branchId: r.branchId,
          kind: r.kind,
          number: formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
          series: r.series,
          issueDate: r.issueDate,
          createdAt: r.createdAt,
          buyerIdNumber: r.buyerIdNumber,
          buyerName: r.buyerName,
          paymentMethod: r.paymentMethod,
          subtotal: r.subtotal,
          totalDiscount: r.totalDiscount,
          total: r.total,
          autoPrint: true,
          createdByName: r.createdByName,   // NUEVO (vendedor)
          openBoxItems,                     // NUEVO
          lines: (r.lines ?? []).map((l) => ({
            position: l.position,
            mainCode: l.mainCode,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discount: l.discount,
            lineTotal: l.lineTotal,
          })),
        },
        r.id,
        `receipt-created-${r.id}`,
      );
    } catch (e: any) {
      console.warn(`publishPrint falló: ${e?.message}`);
    }
  }

  /** Líneas del recibo cuyo producto tiene calidad OPEN BOX u ORIGINAL OPEN BOX. */
  private openBoxItems(r: Receipt) {
    return findOpenBoxItems(this.ds, r.companyId, r.lines ?? []);
  }
  
  private present(r: Receipt, replayed: boolean) {
    return {
      ...r,
      number: formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
      replayed,
    };
  }

  private findPrev(companyId: string, clientRequestId: string) {
    return this.ds.getRepository(Receipt).findOne({
      where: { companyId, clientRequestId },
      relations: { lines: true },
      order: { lines: { position: 'ASC' } },
    });
  }

  async createReceipt(companyId: string, userId: string, dto: CreateReceiptDto) {
    // idempotencia
    const prev = await this.findPrev(companyId, dto.clientRequestId);
    if (prev) return this.present(prev, true);

    const series = await this.sequences.seriesForBranch(companyId, dto.branchId);

    try {
      const result = await this.ds.transaction(async (m) => {
        // El servidor recalcula; nunca se confía en el total ni en descuentos del front.
        let subtotal = 0;
        let discountTotal = 0;
        const applied: (DiscountInput & { position: number })[] = [];
        const lines: any[] = [];

        for (const [i, l] of dto.lines.entries()) {
          const position = i + 1;
          const gross = toCents(l.quantity * l.unitPrice);
          let disc = 0;

          if (l.discountId) {
            const r = await this.discounts.resolveForLine(m, companyId, l.discountId, gross);
            disc = Math.min(r.cents, gross);
            if (disc > 0) {
              applied.push({
                position,
                lineId: null, // se completa tras guardar el recibo
                discountId: l.discountId,
                type: r.discount.type,
                amount: money(disc),
                base: money(gross),
                reason: r.discount.name,
              });
            }
          }

          const net = gross - disc;
          subtotal += net;
          discountTotal += disc;

          lines.push({
            position,
            productId: l.productId ?? null,
            lotId: l.lotId ?? null,
            unitId: l.unitId ?? null,
            batch: l.batch?.trim() || null,
            mainCode: l.mainCode.trim(),
            description: l.description.trim(),
            quantity: l.quantity.toFixed(6),
            unitPrice: l.unitPrice.toFixed(6),
            discount: money(disc),
            lineTotal: money(net),
            vatAmount: '0.00', // el recibo no desglosa IVA
          });
        }

        // Se tolera 1 centavo por línea: el front y el servidor pueden redondear distinto
        // cuando el precio tiene más de 2 decimales (ej. 10.005).
        if (Math.abs(toCents(dto.total) - subtotal) > dto.lines.length)
          throw new BadRequestException('El total no coincide con el detalle del recibo.');

        const sequence = await this.sequences.next(
          { companyId, branchId: dto.branchId, kind: 'RECIBO', series },
          m,
        );

        const receipt = (await m.save(Receipt, {
          companyId,
          ...(await creatorFields(m, userId)),
          branchId: dto.branchId,
          orderId: dto.orderId ?? null,     // ← trazabilidad del pedido
          kind: 'RECIBO',
          relatedReceiptId: null,
          series,
          sequence,
          issueDate: dto.issueDate,
          statusCode: 'EMITIDO',
          buyerIdNumber: dto.buyerIdNumber?.trim() || null,
          buyerName: dto.buyerName?.trim().toUpperCase() || 'CONSUMIDOR FINAL',
          paymentMethod: dto.paymentMethod,
          subtotal: money(subtotal),
          totalDiscount: money(discountTotal),
          vatValue: '0.00',
          total: money(subtotal),
          clientRequestId: dto.clientRequestId,
          autoPrint: dto.autoPrint ?? false,
          lines,
        })) as Receipt;

        // Registro de descuentos aplicados, en la misma transacción.
        await this.discounts.record(
          m,
          { companyId, branchId: dto.branchId, userId },
          'RECIBO',
          receipt.id,
          applied.map(({ position, ...d }) => ({
            ...d,
            lineId: receipt.lines?.find((x) => x.position === position)?.id ?? null,
          })),
        );

        // Descontar stock SOLO si no viene de un pedido (skipStock).
        // Cuando skipStock=true el stock se consume con consumeReservation del pedido.
        if (!dto.skipStock) {
          const stockLines = this.stock.buildLines(lines);
          if (stockLines.length) {
            try {
              await this.stock.outbound({
                companyId, userId, branchId: dto.branchId,
                refType: 'RECIBO', documentId: receipt.id, lines: stockLines,
              });
            } catch (e: any) {
              throw new BadRequestException(this.stock.errorMessage(e));
            }
            await m.update(Receipt, { id: receipt.id }, { stockState: 'ISSUED' });
            receipt.stockState = 'ISSUED';
          }
        } else {
          // Viene de pedido → marcamos como emitido sin tocar inventario
          await m.update(Receipt, { id: receipt.id }, { stockState: 'ISSUED' });
          receipt.stockState = 'ISSUED';
        }

        // PUNTOS: el cliente se resuelve en el servidor por la identificación del comprador
        // (el front no envía customerId). Un fallo aquí no tumba la venta (savepoint).
        const customerId = await this.points.resolveCustomerId(
          m,
          companyId,
          dto.buyerIdNumber,
        );
        // LOG TEMPORAL (quitar cuando funcione)
        console.log('PUNTOS recibo customerId:', customerId, 'buyer:', dto.buyerIdNumber, 'company:', companyId);

        if (customerId) {
          await this.points.awardSafe(m, {
            companyId,
            branchId: dto.branchId,
            customerId,
            driverId: dto.driverId,
            documentType: 'RECEIPT',
            documentId: receipt.id,
            documentNumber: formatReceiptNumber({
              kind: receipt.kind,
              series: receipt.series,
              sequence: receipt.sequence,
            }),
            subtotal: subtotal / 100, // subtotal está en centavos
            total: subtotal / 100, // el recibo no tiene IVA: subtotal = total
            createdBy: userId,
          });
        }

        return { presented: this.present(receipt, false), receipt };
      });
      await this.notify(result.receipt);
      await this.publishPrint(result.receipt);
      return result.presented;
    } catch (e: any) {
      console.error('createReceipt falló:', e?.message, e?.stack);
      // Dos peticiones simultáneas con el mismo clientRequestId: gana una, la otra reproduce.
      if (e?.code === '23505') {
        const again = await this.findPrev(companyId, dto.clientRequestId);
        if (again) return this.present(again, true);
      }
      throw e;
    }
  }

  async list(companyId: string) {
    const items = await this.ds.getRepository(Receipt).find({
      where: { companyId },
      relations: { lines: true },
      order: { createdAt: 'DESC', lines: { position: 'ASC' } },
      take: 100,
    });
    return {
      items: items.map((r) => ({
        ...r,
        number: formatReceiptNumber({ kind: r.kind, series: r.series, sequence: r.sequence }),
      })),
    };
  }

  /** Cantidad ya devuelta por línea (retornos no anulados). */
  private async returnedByLine(m: EntityManager | DataSource, receiptId: string) {
    const rows = await m
      .getRepository(ReceiptLine)
      .createQueryBuilder('l')
      .innerJoin('l.receipt', 'r')
      .select('l.source_line_id', 'sid')
      .addSelect('SUM(l.quantity)', 'qty')
      .where('r.relatedReceiptId = :id', { id: receiptId })
      .andWhere("r.statusCode <> 'ANULADO'")
      .groupBy('l.source_line_id')
      .getRawMany<{ sid: string; qty: string }>();
    return new Map(rows.map((r) => [r.sid, Number(r.qty)]));
  }

  /** Recibo con cantidades devueltas y pendientes por línea. */
  async findOne(companyId: string, id: string) {
    const r = await this.ds.getRepository(Receipt).findOne({
      where: { id, companyId },
      relations: { lines: true },
      order: { lines: { position: 'ASC' } },
    });
    if (!r) throw new NotFoundException('Recibo no encontrado.');
    const returned = r.kind === 'RECIBO' ? await this.returnedByLine(this.ds, r.id) : new Map();
    return {
      ...this.present(r, false),
      lines: r.lines.map((l) => {
        const c = returned.get(l.id) ?? 0;
        return {
          ...l,
          returnedQuantity: c.toFixed(6),
          pendingQuantity: Math.max(Number(l.quantity) - c, 0).toFixed(6),
        };
      }),
    };
  }

  async createReturn(companyId: string, userId: string, dto: CreateReturnDto) {
    const EPS = 0.0000005;

    const prev = await this.findPrev(companyId, dto.clientRequestId);
    if (prev) return this.present(prev, true);

    try {
      const result = await this.ds.transaction(async (m) => {
        // Bloqueo el recibo: dos retornos simultáneos no devuelven lo mismo
        const orig = await m.findOne(Receipt, {
          where: { id: dto.relatedReceiptId, companyId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!orig) throw new BadRequestException('Recibo no encontrado.');
        if (orig.kind !== 'RECIBO') throw new BadRequestException('Solo se devuelve sobre recibos.');
        if (orig.statusCode !== 'EMITIDO')
          throw new BadRequestException('El recibo debe estar emitido (no anulado).');
        if (dto.issueDate < orig.issueDate)
          throw new BadRequestException('La fecha del retorno no puede ser anterior al recibo.');

        const origLines = await m.find(ReceiptLine, {
          where: { receiptId: orig.id },
          order: { position: 'ASC' },
        });
        const returned = await this.returnedByLine(m, orig.id);
        const pending = (l: ReceiptLine) => Number(l.quantity) - (returned.get(l.id) ?? 0);

        const picks = dto.lines?.length
          ? dto.lines
          : origLines
              .filter((l) => pending(l) > EPS)
              .map((l) => ({ sourceLineId: l.id, quantity: pending(l) }));
        if (!picks.length) throw new BadRequestException('No hay nada pendiente de devolver.');

        let subtotal = 0;
        let discountTotal = 0;
        const lines: any[] = [];

        for (const [i, p] of picks.entries()) {
          const src = origLines.find((l) => l.id === p.sourceLineId);
          if (!src) throw new BadRequestException('Una línea no pertenece al recibo.');
          if (p.quantity <= 0 || p.quantity - pending(src) > EPS)
            throw new BadRequestException(
              `Línea ${src.position}: cantidad pendiente de devolver ${pending(src)}.`,
            );

          const gross = toCents(p.quantity * Number(src.unitPrice));
          const disc = Math.min(
            toCents((Number(src.discount) * p.quantity) / Number(src.quantity)),
            gross,
          );
          const net = gross - disc;
          subtotal += net;
          discountTotal += disc;

          lines.push({
            position: i + 1,
            productId: src.productId,
            lotId: src.lotId,
            unitId: src.unitId,
            batch: src.batch,
            mainCode: src.mainCode,
            description: src.description,
            quantity: p.quantity.toFixed(6),
            unitPrice: src.unitPrice,
            discount: money(disc),
            lineTotal: money(net),
            vatAmount: '0.00',
            sourceLineId: src.id,
          });
        }
        if (subtotal <= 0) throw new BadRequestException('El total del retorno debe ser mayor a cero.');

        const series = orig.series; // misma serie del recibo
        const sequence = await this.sequences.next(
          { companyId, branchId: orig.branchId, kind: 'RETORNO', series },
          m,
        );

        const ret = (await m.save(Receipt, {
          companyId,
          ...(await creatorFields(m, userId)),
          branchId: orig.branchId,
          orderId: orig.orderId,
          kind: 'RETORNO',
          relatedReceiptId: orig.id,
          series,
          sequence,
          issueDate: dto.issueDate,
          statusCode: 'EMITIDO',
          buyerIdNumber: orig.buyerIdNumber,
          buyerName: orig.buyerName,
          paymentMethod: orig.paymentMethod,
          subtotal: money(subtotal),
          totalDiscount: money(discountTotal),
          vatValue: '0.00',
          total: money(subtotal),
          clientRequestId: dto.clientRequestId,
          lines,
        })) as Receipt;

        // Reingreso de stock. Si falla, se revierte el retorno completo.
        const stockLines = this.stock.buildLines(lines);
        if (stockLines.length) {
          try {
            await this.stock.inbound({
              companyId,
              branchId: orig.branchId,
              refType: 'RETORNO',
              documentId: ret.id,
              lines: stockLines,
            });
          } catch (e: any) {
            throw new BadRequestException(this.stock.errorMessage(e));
          }
          await m.update(Receipt, { id: ret.id }, { stockState: 'RETURNED' });
          ret.stockState = 'RETURNED';
        }

        // PUNTOS: quita los puntos del recibo original, proporcional a lo devuelto.
        // Es estricto: si falla, se revierte el retorno (no deben quedar puntos sin quitar).
        await this.points.reverseForDocument(m, {
          originalType: 'RECEIPT',
          originalId: orig.id,
          returnType: 'RETURN',
          returnId: ret.id,
          returnNumber: formatReceiptNumber({
            kind: ret.kind,
            series: ret.series,
            sequence: ret.sequence,
          }),
          returnedSubtotal: subtotal / 100,
          returnedTotal: subtotal / 100,
          createdBy: userId,
        });

        return { presented: this.present(ret, false), ret };
      });

      await this.notify(result.ret);
      return result.presented;
    } catch (e: any) {
      if (e?.code === '23505') {
        const again = await this.findPrev(companyId, dto.clientRequestId);
        if (again) return this.present(again, true);
      }
      throw e;
    }
  }

    /** "001" o "002": la misma serie con la que salen los recibos de la sucursal. */
  async establishmentForBranch(companyId: string, branchId: string) {
    const series = await this.sequences.seriesForBranch(companyId, branchId);
    return String(series).slice(0, 3);
  }
}