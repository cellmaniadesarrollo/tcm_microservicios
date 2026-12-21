// device-intakes/services/device-intake-stock.service.ts
import { BadRequestException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { EntityManager, In } from 'typeorm';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/enums/audit-action.enum';
import { ReceiptDocumentType } from '../../catalogs/entities/receipt-document-type.entity';
import { SequencesService } from '../../common/sequences/sequences.service';
import { Product } from '../../products/entities/product.entity';
import { TrackingMode } from '../../products/enums/product.enums';
import { ReceiptLine } from '../../receipts/entities/receipt-line.entity';
import { ReceiptPayment } from '../../receipts/entities/receipt-payment.entity';
import { Receipt } from '../../receipts/entities/receipt.entity';
import { PaymentMethod, PaymentStatus, ReceiptSource, ReceiptStatus } from '../../receipts/enums/receipt.enums';
import { Lot } from '../../stock/entities/lot.entity';
import { StockUnit } from '../../stock/entities/stock-unit.entity';
import { LotOriginType } from '../../stock/enums/stock.enums';
import { StockService } from '../../stock/stock.service';

/** Tipo de documento de los ingresos de equipos. Se crea solo si la empresa no lo tiene. */
const DOCUMENT_TYPE_CODE = 'ING-EQ';
const DOCUMENT_TYPE_NAME = 'INGRESO DE EQUIPO';

const bad = (m: string) => new RpcException(new BadRequestException(m));

export interface IntakeStockLine {
    lineRef: string;
    productId: string;
    quantity: number;
    unitCost: number;
    /** IMEI / seriales de la unidad (equipo completo: 1 o 2 IMEI). */
    serials?: string[];
}

export interface IntakeStockResult {
    lineRef: string;
    productId: string;
    sku: string;
    lotId: string;
    lotCode: number;
    unitId?: string;
}

interface ReceiveParams {
    companyId: string;
    userId: string;
    branchId: string;
    supplierId: string;
    orderId: number;
    orderNumber: number;
    clientRequestId: string;
    requestHash: string;
    lines: IntakeStockLine[];
}

/** Normaliza, quita vacíos y repetidos. */
const cleanSerials = (list?: string[]) =>
    [...new Set((list ?? []).map((s) => String(s ?? '').trim().toUpperCase()).filter(Boolean))];

@Injectable()
export class DeviceIntakeStockService {
    constructor(
        private readonly stock: StockService,
        private readonly sequences: SequencesService,
        private readonly audit: AuditLogService,
    ) { }

    async receive(em: EntityManager, p: ReceiveParams): Promise<{ receiptId: string; results: IntakeStockResult[] }> {
        let docType = await em.findOne(ReceiptDocumentType, {
            where: { companyId: p.companyId, code: DOCUMENT_TYPE_CODE },
            select: { id: true, status: true },
        });
        if (!docType) {
            docType = await em.save(ReceiptDocumentType, em.create(ReceiptDocumentType, {
                companyId: p.companyId,
                code: DOCUMENT_TYPE_CODE,
                name: DOCUMENT_TYPE_NAME,
                forcesBillableLot: false,
                isSystem: true,
                status: true,
            }));
        }
        if (!docType.status) throw bad('El tipo de documento INGRESO DE EQUIPO está inactivo');

        const productIds = [...new Set(p.lines.map((l) => l.productId))];
        const products = await em.find(Product, {
            where: { id: In(productIds), companyId: p.companyId, status: true },
            select: { id: true, sku: true, trackingMode: true, hasTax: true, priceIncludesTax: true },
        });
        if (products.length !== productIds.length) throw bad('Alguno de los productos no existe o está inactivo');
        const productById = new Map(products.map((x) => [x.id, x]));

        for (const l of p.lines) {
            const serialized = productById.get(l.productId)!.trackingMode === TrackingMode.SERIAL;
            const hasSerials = cleanSerials(l.serials).length > 0;
            if (serialized !== hasSerials) {
                throw bad(serialized
                    ? 'Un producto serializado necesita IMEI o serial'
                    : 'El producto del equipo debe ser serializado');
            }
        }

        const receiptId = randomUUID();
        const total = (p.lines.reduce((s, l) => s + Math.round(l.unitCost * 100) * l.quantity, 0) / 100).toFixed(2);
        const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

        await em.insert(Receipt, {
            id: receiptId,
            companyId: p.companyId,
            code: await this.sequences.reserve(em, p.companyId, 'receipt_code'),
            branchId: p.branchId,
            status: ReceiptStatus.REGISTERED,
            source: ReceiptSource.MANUAL,
            documentTypeId: docType.id,
            supplierId: p.supplierId,
            documentNumber: `ORD-${p.orderNumber}`,
            issueDate: today,
            clientRequestId: p.clientRequestId,
            requestHash: p.requestHash,
            subtotal: total,
            discountTotal: '0.00',
            taxTotal: '0.00',
            total,
            paidTotal: total,
            paymentStatus: PaymentStatus.PAID,
            notes: `Ingreso de equipo, orden ${p.orderNumber}`,
            createdById: p.userId,
        });

        const lots = await this.stock.registerInbound(em, {
            companyId: p.companyId,
            userId: p.userId,
            branchId: p.branchId,
            originType: LotOriginType.RECEIPT,
            reference: { type: 'RECEIPT', id: receiptId },
            lines: p.lines.map((l) => {
                const product = productById.get(l.productId)!;
                const serials = cleanSerials(l.serials);
                return {
                    lineRef: l.lineRef,
                    productId: l.productId,
                    trackingMode: product.trackingMode,
                    quantity: l.quantity,
                    unitCost: l.unitCost.toFixed(4),
                    salePrice: l.unitCost,
                    warrantyDays: 0,
                    hasTax: product.hasTax,
                    priceIncludesTax: product.priceIncludesTax,
                    billableInSales: false,
                    billableInRepairOrders: false,
                    // una unidad con TODOS sus IMEI: [[imei1, imei2]]
                    serialUnits: serials.length ? [serials] : undefined,
                };
            }),
        });
        const lotByRef = new Map(lots.map((x) => [x.lineRef, x.lotId]));

        await em.insert(ReceiptLine, p.lines.map((l, i) => ({
            id: l.lineRef,
            receiptId,
            lineNo: i + 1,
            affectsInventory: true,
            productId: l.productId,
            quantity: l.quantity,
            unitCost: l.unitCost.toFixed(4),
            discount: '0.00',
            salePrice: l.unitCost.toFixed(2),
            warrantyDays: 0,
            hasTax: productById.get(l.productId)!.hasTax,
            priceIncludesTax: productById.get(l.productId)!.priceIncludesTax,
            billableInSales: false,
            billableInRepairOrders: false,
            lotId: lotByRef.get(l.lineRef),
        })));

        if (Number(total) > 0) {
            await em.insert(ReceiptPayment, {
                id: randomUUID(),
                receiptId,
                companyId: p.companyId,
                clientRequestId: randomUUID(),
                amount: total,
                paidAt: today,
                method: PaymentMethod.OTHER,
                note: 'Pagado en la compra del equipo',
                createdById: p.userId,
            });
        }

        await this.audit.log(em, {
            companyId: p.companyId, entity: Receipt, entityId: receiptId,
            action: AuditAction.CREATED, userId: p.userId,
        });

        // Número de cada lote creado
        const createdLots = await em.find(Lot, {
            where: { id: In([...lotByRef.values()]), companyId: p.companyId },
            select: { id: true, code: true },
        });
        const codeByLot = new Map(createdLots.map((x) => [x.id, x.code]));

        const results: IntakeStockResult[] = [];
        for (const l of p.lines) {
            const lotId = lotByRef.get(l.lineRef)!;
            const unit = cleanSerials(l.serials).length
                ? await em.findOne(StockUnit, { where: { lotId }, select: { id: true } })
                : null;
            results.push({
                lineRef: l.lineRef,
                productId: l.productId,
                sku: productById.get(l.productId)!.sku,
                lotId,
                lotCode: codeByLot.get(lotId)!,
                unitId: unit?.id,
            });
        }
        return { receiptId, results };
    }
}