import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { StockClientService } from '../../documents/services/stock-client.service';
import { CreateInvoiceDto, InvoiceLineDto } from '../../sri-documents/dto/create-invoice.dto';
import { DocumentLinkSource } from '../../sri-documents/entities/sri-document-link.entity';
import { calculateTotals, LineInput, priceWithoutVat } from '../../sri-documents/helpers/totals.helper';
import { SriDocumentsService } from '../../sri-documents/services/sri-documents.service';
import { VatRatesService } from '../../sri-documents/services/vat-rates.service';
import { SalesOrder, SalesOrderLine, SalesOrderPayment, SalesOrderStatus } from '../entities/sales-order.entity';
import { SalesOrdersService, UserCtx } from './sales-orders.service';
import { ReceiptsService } from '../../receipts/services/receipts.service';

export interface InvoiceOrderInput {
    branchId: string;
    emissionPointId?: string;
    buyerIdTypeCode: string;
    buyerIdNumber: string;
    buyerName: string;
    buyerAddress?: string;
    buyerEmail?: string;
}

const STD_VAT = process.env.ORDERS_STD_VAT_CODE ?? '4'; // 15%
const ZERO_VAT = '0';
const IVA = Number(process.env.IVA_RATE ?? 15);

const bad = (m: string) => new RpcException(new BadRequestException(m));
const cents = (v: number | string) => Math.round(Number(v) * 100);
const todayGuayaquil = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());

@Injectable()
export class SalesOrderInvoiceService {
    constructor(
        private readonly ds: DataSource,
        private readonly orders: SalesOrdersService,
        private readonly documents: SriDocumentsService,
        private readonly vatRates: VatRatesService,
        private readonly stock: StockClientService,
        private readonly receipts: ReceiptsService,
    ) { }

    async invoice(orderId: string, dto: InvoiceOrderInput, user: UserCtx) {
        const order = await this.orders.findOne(orderId, user);
        if (order.status === SalesOrderStatus.INVOICED) return order;
        if (order.stage !== 'LISTO_PARA_FACTURAR') {
            throw bad('El pedido todavía no está listo: debe estar pagado y con la mercadería reservada');
        }

        try {
            const reservation: any = await this.stock.reservationStatus(orderId, user);
            if (reservation.lines.some((r: any) => r.branchId !== dto.branchId)) {
                throw bad('Factura desde la Matriz: ahí está reservada la mercadería');
            }

            const orderLines = await this.ds.manager.find(SalesOrderLine, {
                where: { orderId, replacedAt: IsNull() },
            });

            // Separa líneas según billableInSales de sus lotes
            const billableLines: SalesOrderLine[] = [];
            const nonBillableLines: SalesOrderLine[] = [];

            for (const line of orderLines) {
                const lots: any[] = reservation.lines.find((r: any) => r.orderLineId === line.id)?.lots ?? [];
                const reserved = lots.reduce((s: number, l: any) => s + l.quantity, 0);
                if (line.finalTotal === null || reserved !== line.quantity) {
                    throw bad(`"${line.description}" no tiene completa la mercadería reservada`);
                }
                const allBillable = lots.every((l: any) => l.billableInSales === true);
                const noneBillable = lots.every((l: any) => l.billableInSales !== true);
                if (!allBillable && !noneBillable) {
                    throw bad(`"${line.description}" mezcla lotes facturables y no facturables en la misma línea`);
                }
                if (allBillable) billableLines.push(line);
                else nonBillableLines.push(line);
            }

            // 1) Factura (solo lotes facturables)
            if (billableLines.length) {
                const invoiceDto = await this.buildFromLines(order, billableLines, reservation, dto, user);
                await this.documents.createInvoice(user.companyId, user.userId, invoiceDto, {
                    link: { source: DocumentLinkSource.SALES_ORDER, sourceId: orderId },
                    // stockOut se hace al final (una sola vez)
                    stockOut: async () => { /* se consume después */ },
                });
            }

            // 2) Recibo (solo lotes no facturables)
            if (nonBillableLines.length) {
                await this.createReceiptFromOrder(order, nonBillableLines, reservation, dto, user);
            }

            // 3) Cerrar pedido + consumir reserva UNA sola vez
            await this.ds.transaction(async (em) => {
                await this.close(em, orderId, order.total, user);
            });
        } catch (e: any) {
            if (e instanceof HttpException) throw new RpcException(e);
            throw e;
        }
        return this.orders.findOne(orderId, user);
    }

    /** Marca el pedido como facturado y consume su reserva, dentro de la transacción de la factura. */
    private async close(em: EntityManager, orderId: string, expectedTotal: string, user: UserCtx) {
        const order = await em.findOne(SalesOrder, {
            where: { id: orderId, companyId: user.companyId }, lock: { mode: 'pessimistic_write' },
        });
        if (!order || order.status !== SalesOrderStatus.OPEN) throw bad('El pedido ya no se puede facturar');

        // Se revisa otra vez con el pedido bloqueado: un abono pudo anularse mientras tanto
        const payments = await em.find(SalesOrderPayment, { where: { orderId, voidedAt: IsNull() } });
        const paidC = payments.reduce((s, p) => s + cents(p.amount), 0);
        if (cents(order.total) !== cents(expectedTotal) || paidC !== cents(order.total)) {
            throw bad('El pedido cambió mientras se facturaba, vuelve a intentarlo');
        }

        await em.update(SalesOrder, { id: orderId }, { status: SalesOrderStatus.INVOICED });

        // Al final: si algo anterior falla, el inventario no se toca
        try {
            await this.stock.consumeReservation(orderId, user);
        } catch (e: any) {
            throw bad(this.stock.errorMessage(e));
        }
    }

    private async buildFromLines(
        order: { id: string; total: string },
        orderLines: SalesOrderLine[],
        reservation: any,
        dto: InvoiceOrderInput,
        user: UserCtx,
    ): Promise<CreateInvoiceDto> {
        const rates = await this.vatRates.load([STD_VAT, ZERO_VAT]);
        const std = rates.get(STD_VAT);
        if (!std) throw bad(`La tarifa de IVA ${STD_VAT} no existe o está inactiva`);

        const lines: InvoiceLineDto[] = [];
        for (const line of orderLines) {
            const lots: any[] = reservation.lines.find((r: any) => r.orderLineId === line.id)?.lots ?? [];
            // Ya validamos arriba que todos son facturables y que la cantidad está completa

            const weights = lots.map((l: any) => {
                const c = cents(l.salePrice);
                const unit = l.hasTax && !l.priceIncludesTax ? Math.round(c * (100 + IVA) / 100) : c;
                return unit * l.quantity;
            });
            const weightSum = weights.reduce((s: number, w: number) => s + w, 0);
            let left = cents(line.finalTotal!);

            lots.forEach((lot: any, i: number) => {
                const share = i === lots.length - 1 || !weightSum
                    ? left
                    : Math.round(cents(line.finalTotal!) * weights[i] / weightSum);
                left -= share;
                const unitWithTax = share / 100 / lot.quantity;
                lines.push({
                    mainCode: line.productSku || String(lot.code),
                    description: lot.description || line.productName || line.description,
                    quantity: lot.quantity,
                    unitPrice: lot.hasTax
                        ? priceWithoutVat(unitWithTax, std.percentage)
                        : Number(unitWithTax.toFixed(6)),
                    vatRateCode: lot.hasTax ? STD_VAT : ZERO_VAT,
                    productId: line.productId!,
                    lotId: lot.lotId,
                    unitId: lot.unitId ?? undefined,
                });
            });
        }

        const totals = calculateTotals(lines.map((l): LineInput => {
            const r = rates.get(l.vatRateCode)!;
            return { ...l, discount: 0, vatPercentage: r.percentage, vatKind: r.kind };
        }));

        return {
            ...dto,
            clientRequestId: `SALES-ORDER-${order.id}-INV`,
            issueDate: todayGuayaquil(),
            lines,
            payments: await this.payments(order.id, cents(totals.total), lines.length),
            autoPrint: false,
        };
    }

    /** Las formas de pago salen de los abonos, agrupadas por código SRI. */
    private async payments(orderId: string, invoiceC: number, lineCount: number) {
        const rows = await this.ds.manager.find(SalesOrderPayment, { where: { orderId, voidedAt: IsNull() } });
        const byMethod = new Map<string, number>();
        for (const p of rows) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + cents(p.amount));

        // El redondeo del IVA puede mover algún centavo: se ajusta en el pago más grande
        const diff = invoiceC - [...byMethod.values()].reduce((s, v) => s + v, 0);
        if (Math.abs(diff) > lineCount) throw bad('El total de la factura no coincide con lo abonado');
        const [largest] = [...byMethod].sort((a, b) => b[1] - a[1])[0];
        byMethod.set(largest, byMethod.get(largest)! + diff);

        return [...byMethod].map(([methodCode, c]) => ({ methodCode, amount: c / 100 }));
    }

    private async createReceiptFromOrder(
        order: { id: string; total: string },
        orderLines: SalesOrderLine[],
        reservation: any,
        dto: InvoiceOrderInput,
        user: UserCtx,
    ) {
        const receiptLines = orderLines.flatMap((line) => {
            const lots: any[] = reservation.lines.find((r: any) => r.orderLineId === line.id)?.lots ?? [];
            if (!lots.length) {
                // fallback por si no hay desglose de lotes
                const unitPrice = Number(line.finalTotal) / line.quantity;
                return [{
                    productId: line.productId ?? undefined,
                    lotId: undefined,
                    unitId: undefined,
                    mainCode: line.productSku || '',
                    description: line.description,
                    quantity: line.quantity,
                    unitPrice,
                }];
            }

            // Reparte el total de la línea entre los lotes según el precio de cada uno
            const weights = lots.map((l: any) => {
                const c = cents(l.salePrice);
                const unit = l.hasTax && !l.priceIncludesTax
                    ? Math.round(c * (100 + IVA) / 100)
                    : c;
                return unit * l.quantity;
            });
            const weightSum = weights.reduce((s: number, w: number) => s + w, 0);
            let left = cents(line.finalTotal!);

            return lots.map((lot: any, i: number) => {
                const share = i === lots.length - 1 || !weightSum
                    ? left
                    : Math.round(cents(line.finalTotal!) * weights[i] / weightSum);
                left -= share;
                const unitPrice = share / 100 / lot.quantity;

                return {
                    productId: line.productId ?? undefined,
                    lotId: lot.lotId,
                    unitId: lot.unitId ?? undefined,
                    mainCode: line.productSku || String(lot.code ?? ''),
                    description: lot.description || line.productName || line.description,
                    quantity: lot.quantity,
                    unitPrice,
                };
            });
        });

        const total = receiptLines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);

        // paymentMethod: tomamos el primer abono no anulado (el recibo solo admite un método)
        const payments = await this.ds.manager.find(SalesOrderPayment, {
            where: { orderId: order.id, voidedAt: IsNull() },
            order: { paidAt: 'ASC' },
        });
        const paymentMethod = payments[0]?.method ?? '01'; // 01 = efectivo por defecto

        await this.receipts.createReceipt(user.companyId, user.userId, {
            branchId: dto.branchId,
            issueDate: todayGuayaquil(),
            buyerIdNumber: dto.buyerIdNumber,
            buyerName: dto.buyerName,
            paymentMethod,
            total,
            clientRequestId: `SALES-ORDER-${order.id}-REC`,
            autoPrint: false,
            skipStock: true,          // ← no descuenta stock otra vez
            orderId: order.id,        // ← trazabilidad
            lines: receiptLines,
        });
    }
}