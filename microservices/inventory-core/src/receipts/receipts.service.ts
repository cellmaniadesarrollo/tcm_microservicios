// receipts.service.ts
import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { Brackets, DataSource, EntityManager, In } from 'typeorm';
import { MainBranchService } from '../companies/main-branch.service';
import { BranchReplica } from '../companies/entities/branch-replica.entity';
import { ReceiptDocumentType } from '../catalogs/entities/receipt-document-type.entity';
import { ProductKind } from '../common/enums/product-kind.enum';
import { TrackingMode } from '../products/enums/product.enums';
import { RpcException } from '@nestjs/microservices';
import { createHash, randomUUID } from 'crypto';
import { Receipt } from './entities/receipt.entity';
import { Supplier } from '../suppliers/entities/supplier.entity';
import { Product } from '../products/entities/product.entity';
import { SequencesService } from '../common/sequences/sequences.service';
import { StockService } from '../stock/stock.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AttachmentKind, PaymentMethod, PaymentStatus, ReceiptSource, ReceiptStatus } from './enums/receipt.enums';
import { LotOriginType } from '../stock/enums/stock.enums';
import { ReceiptLine } from './entities/receipt-line.entity';
import { AuditAction } from '../audit-log/enums/audit-action.enum';
import { Lot } from '../stock/entities/lot.entity';
import { AwsS3Service } from '../aws-s3/aws-s3.service';
import { ReceiptAttachment } from './entities/receipt-attachment.entity';
import { escapeLike, norm, toTokens } from '../common/helpers/search-sql';
import { ReceiptPayment } from './entities/receipt-payment.entity';
import { StockBalance } from '../stock/entities/stock-balance.entity';
import { StockUnit } from '../stock/entities/stock-unit.entity';
import { StockUnitSerial } from '../stock/entities/stock-unit-serial.entity';

import { SriClientService, SriUnavailableError } from '../sri/sri-client.service';

import { SupplierProductCode } from './entities/supplier-product-code.entity';
import { parseAccessKey } from '../sri/helpers/access-key.helper';
import { PrinterType } from '../labels/types/labels.types';
import { LabelsService } from '../labels/services/labels.service';
import { OutboxService } from '../outbox/services/outbox.service';
import { ReceiptInstallationPriceService } from './services/receipt-installation-price.service';
import { ReceiptShopifyService } from './services/receipt-shopify.service';
import { UserEmployeeCache } from '../users-employees-events/entities/user_employee_cache.entity';
import { PrintJobsService } from '../print-jobs/services/print-jobs.service';
import { ReservationsService } from '../reservations/services/reservations.service';


const U = 1_000_000;            // 6 decimales de precisión interna
const CENT_U = 10_000n;         // 1 centavo = 10_000 unidades internas
const toU = (n: number) => BigInt(Math.round(n * U));
/** División entera redondeando half-up (solo valores >= 0) */
const roundDiv = (a: bigint, b: bigint) => (a + b / 2n) / b;
/** Quita el ruido de coma flotante sin perder precisión real */
const round6 = (n: number) => Math.round((n + Number.EPSILON) * 1e6) / 1e6;
/** Zona horaria del negocio: la fecha por defecto debe ser la local, no la UTC del servidor. */
const BUSINESS_TZ = 'America/Guayaquil';

const MAX_LINES = 200;
const MAX_QTY = 100_000;
const MAX_UNIT_COST = 1_000_000;
const MAX_SALE_PRICE = 9_999_999_999.99;
const SCALE = 10_000; // el costo tiene 4 decimales: trabajamos en enteros de 1/10 000

const DOC_MIMES = new Set(['application/pdf', 'image/webp', 'image/jpeg', 'image/png']);
const MAX_DOCUMENTS = 4;
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_PHOTOS_PER_LINE = 5;
const MAX_DETAIL_UNITS = 5000;
const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const MAX_PAYMENT_AMOUNT = 9_999_999_999.99;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bad = (m: string) => new RpcException(new BadRequestException(m));
const conflict = (m: string) => new RpcException(new ConflictException(m));

const toCents = (v: string | number) => Math.round(Number(v) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);
const derivePaymentStatus = (paidC: number, totalC: number): PaymentStatus =>
    paidC <= 0 ? PaymentStatus.UNPAID : paidC >= totalC ? PaymentStatus.PAID : PaymentStatus.PARTIAL;

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
    [PaymentMethod.CASH]: 'Efectivo',
    [PaymentMethod.TRANSFER]: 'Transferencia',
    [PaymentMethod.CHECK]: 'Cheque',
    [PaymentMethod.CARD]: 'Tarjeta',
    [PaymentMethod.OTHER]: 'Otro',
};
export interface UpdateReceiptInput extends Omit<CreateReceiptInput, 'clientRequestId' | 'payments' | 'accessKey' | 'lines'> {
    expectedUpdatedAt: string;
    removedLineIds?: string[];
    lines: Array<CreateReceiptInput['lines'][number] & { id?: string }>;
}
interface FilePayload { buffer: string; originalname: string; mimetype: string; size: number }

export interface ReceiptFilesPayload {
    documents?: FilePayload[];          // antes: document?: FilePayload
    photos?: Array<FilePayload & { lineIndex: number }>;
    proofs?: Array<FilePayload & { paymentIndex: number }>;
}

interface UploadedAttachment {
    kind: AttachmentKind;
    key: string;
    originalName: string;
    mimeType: string;
    size: number;
    lineIndex?: number; // solo fotos
}

export interface CreatePaymentInput {
    clientRequestId: string;
    amount: number;
    paidAt: string;
    method: PaymentMethod;
    reference?: string;
    note?: string;
}

export interface CreateReceiptInput {
    clientRequestId: string;
    supplierId: string;
    documentTypeId: string;
    documentNumber?: string;
    issueDate: string;
    notes?: string;
    accessKey?: string;
    lines: Array<{
        productId?: string;            // antes obligatorio
        quantity: number;
        unitCost: number;
        discount?: number;
        purchaseTaxCode?: string;
        purchaseTaxRate?: number;
        salePrice?: number;            // antes obligatorio
        warrantyDays?: number;         // antes obligatorio
        affectsInventory?: boolean;
        description?: string;
        supplierCode?: string;
        supplierDescription?: string;
        supplierQuantity?: number;
        hasTax?: boolean;
        priceIncludesTax?: boolean;
        billableInSales?: boolean;
        billableInRepairOrders?: boolean;
        installationPrice?: number | null;
        publishToShopify?: boolean;
        units?: Array<{ serials: string[] }>;
    }>;
    payments?: Array<{ amount: number; paidAt: string; method: PaymentMethod; reference?: string; note?: string }>;
}

export type LinePatchInput = Partial<Pick<CreateReceiptInput['lines'][number],
    'description' | 'quantity' | 'unitCost' | 'discount' | 'purchaseTaxCode' | 'purchaseTaxRate' | 'salePrice' |
    'warrantyDays' | 'hasTax' | 'priceIncludesTax' | 'billableInSales' | 'billableInRepairOrders' |
    'installationPrice' | 'units'>> & { expectedUpdatedAt?: string };

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MIN_SERIAL_TOKEN = 6; // buscar por IMEI solo con palabras de 6+ caracteres
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type ReceiptSortBy = 'issueDate' | 'code' | 'total' | 'createdAt';

export interface ListReceiptsQuery {
    page?: number;
    limit?: number;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    status?: ReceiptStatus;
    paymentStatus?: PaymentStatus;
    documentTypeId?: string;
    productId?: string;
    sortBy?: ReceiptSortBy;
    sortDir?: 'ASC' | 'DESC';
    includeFilters?: boolean | string;
    lotCode?: number;
}

const RECEIPT_SORT: Record<ReceiptSortBy, string> = {
    issueDate: 'r.issueDate',
    code: 'r.code',
    total: 'r.total',
    createdAt: 'r.createdAt',
};

/** La palabra puede coincidir con marca, modelo o código técnico de un modelo de algún producto del ingreso. */
const lineProductSearchSql = (key: string) => `EXISTS (
    SELECT 1
    FROM receipt_lines rl
    LEFT JOIN products p ON p.id = rl.product_id
    LEFT JOIN product_names pn ON pn.id = p.product_name_id
    WHERE rl.receipt_id = "r"."id"
    AND (
        ${norm('rl.description')} LIKE :${key}
        OR ${norm('pn.name')} LIKE :${key}
        OR lower(p.sku) LIKE :${key}
        OR EXISTS (
            SELECT 1 FROM product_models pm
            JOIN models mo ON mo.models_id = pm.model_id
            JOIN brands br ON br.brands_id = mo.models_brands_id
            WHERE pm.product_id = p.id
            AND (
                ${norm('mo.models_name')} LIKE :${key}
                OR ${norm('br.brands_name')} LIKE :${key}
                OR EXISTS (
                    SELECT 1 FROM model_technical_codes tc
                    WHERE tc.mtc_models_id = mo.models_id AND lower(tc.mtc_code) LIKE :${key}
                )
            )
        )
    )
)`;

/** IMEI/serial de cualquier equipo que entró con este ingreso (receipt -> línea -> lote -> unidad -> serial). */
const serialSearchSql = (key: string) => `EXISTS (
    SELECT 1
    FROM receipt_lines rl
    JOIN lots lo ON lo.id = rl.lot_id
    JOIN stock_units su ON su.lot_id = lo.id
    JOIN stock_unit_serials sus ON sus.unit_id = su.id
    WHERE rl.receipt_id = "r"."id" AND upper(sus.value) LIKE upper(:${key})
)`;
const RECEIPT_STATUS_LABELS: Record<ReceiptStatus, string> = {
    [ReceiptStatus.REGISTERED]: 'Registrado',
    [ReceiptStatus.VERIFIED]: 'Verificado',
    [ReceiptStatus.VOIDED]: 'Anulado',
};

const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
    [PaymentStatus.UNPAID]: 'No pagado',
    [PaymentStatus.PARTIAL]: 'Pago parcial',
    [PaymentStatus.PAID]: 'Pagado',
};
type ReceiptLabelRequest = {
    printer: PrinterType;                                   // import desde ../labels/labels.types
    items: Array<{ lineIndex: number; cant: number }>;
};
@Injectable()
export class ReceiptsService {
    private readonly logger = new Logger(ReceiptsService.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly mainBranch: MainBranchService,
        private readonly sequences: SequencesService,
        private readonly stock: StockService,
        private readonly audit: AuditLogService,
        private readonly s3: AwsS3Service,
        private readonly sri: SriClientService,
        private readonly labels: LabelsService,
        private readonly outbox: OutboxService,
        private readonly installation: ReceiptInstallationPriceService,
        private readonly shopify: ReceiptShopifyService,
        private readonly printJobs: PrintJobsService,
        private readonly reservations: ReservationsService,
    ) { }

    // ───────────────────────── Edición granular ─────────────────────────

    /** Bloquea el ingreso; solo REGISTERED; concurrencia opcional */
    private async lockEditable(em: EntityManager, receiptId: string, companyId: string, expectedUpdatedAt?: string) {
        if (!UUID_RE.test(String(receiptId))) throw bad('El ingreso no es válido');
        const r = await em.findOne(Receipt, { where: { id: receiptId, companyId }, lock: { mode: 'pessimistic_write' } });
        if (!r) throw new RpcException(new NotFoundException('El ingreso no existe'));
        if (r.status !== ReceiptStatus.REGISTERED) throw conflict('Solo se puede editar un ingreso en estado Registrado');
        if (expectedUpdatedAt) {
            const t = new Date(expectedUpdatedAt).getTime();
            if (Number.isNaN(t)) throw bad('expectedUpdatedAt no es válido');
            if (r.updatedAt.getTime() !== t) throw conflict('El ingreso cambió mientras lo editabas. Recárgalo e intenta de nuevo.');
        }
        return r;
    }

    private touch(em: EntityManager, receiptId: string) {
        return em.update(Receipt, { id: receiptId }, { updatedAt: new Date() });
    }

    /** Recalcula totales desde las líneas guardadas y valida contra lo pagado */
    private async refreshTotals(em: EntityManager, receipt: Receipt) {
        const lines = await em.find(ReceiptLine, { where: { receiptId: receipt.id } });
        const t = this.calcTotals(lines.map((l) => ({
            quantity: l.quantity, unitCost: Number(l.unitCost), discount: Number(l.discount),
            purchaseTaxRate: l.purchaseTaxRate == null ? undefined : Number(l.purchaseTaxRate),
        })));
        const paidC = toCents(receipt.paidTotal);
        if (t.totalC < paidC) throw conflict(`El nuevo total (${fromCents(t.totalC)}) es menor a lo ya pagado (${fromCents(paidC)})`);
        const after = {
            subtotal: fromCents(t.subC), discountTotal: fromCents(t.discC), taxTotal: fromCents(t.taxC),
            total: fromCents(t.totalC), paymentStatus: derivePaymentStatus(paidC, t.totalC),
        };
        await em.update(Receipt, { id: receipt.id }, { ...after, updatedAt: new Date() });
        return after;
    }

    /** Reutiliza la validación de create para una sola línea */
    private normalizeOneLine(r: Receipt, line: CreateReceiptInput['lines'][number]) {
        return this.normalizeInput({
            clientRequestId: randomUUID(), supplierId: r.supplierId, documentTypeId: r.documentTypeId,
            issueDate: r.issueDate, lines: [line],
        }).lines[0];
    }

    private billableFlags(docType: { forcesBillableLot: boolean }, l: { billableInSales?: boolean; billableInRepairOrders?: boolean }) {
        const sales = docType.forcesBillableLot ? true : !!l.billableInSales;
        const repair = !!l.billableInRepairOrders;
        if (repair && !sales) throw bad('Facturable en órdenes exige facturable en ventas');
        return { billableInSales: sales, billableInRepairOrders: repair };
    }


    /**
     * Datos para armar el formulario de un ingreso nuevo.
     * Proveedores y productos NO van aquí: tienen sus propios endpoints de búsqueda.
     */
    async getNewData(companyId: string) {
        // Lanza 400/409 si no hay una única sucursal "Matriz" activa
        const branchId = await this.mainBranch.getMainBranchId(companyId);

        const [branch, documentTypes] = await Promise.all([
            this.dataSource.manager.findOne(BranchReplica, {
                where: { id: branchId },
                select: { id: true, name: true },
            }),
            this.dataSource.manager.find(ReceiptDocumentType, {
                where: { companyId, status: true },
                select: { id: true, code: true, name: true, forcesBillableLot: true },
                order: { code: 'ASC' },
            }),
        ]);

        return {
            branch: { id: branchId, name: branch?.name ?? null },
            documentTypes: documentTypes.map((d) => ({
                id: d.id,
                code: d.code,
                name: d.name,
                forcesBillableLot: d.forcesBillableLot,
            })),
            paymentMethods: Object.values(PaymentMethod).map((value) => ({
                value,
                label: PAYMENT_METHOD_LABELS[value],
            })),
            defaults: {
                issueDate: new Date().toLocaleDateString('en-CA', { timeZone: BUSINESS_TZ }),
            },
            enums: {
                trackingModes: Object.values(TrackingMode),
                productKinds: Object.values(ProductKind),
            },
        };
    }

    // ───────────────────────── Crear ─────────────────────────

    async create(
        dto: CreateReceiptInput & { labels?: ReceiptLabelRequest },
        companyId: string,
        userId: string,
        files: ReceiptFilesPayload = {},
    ) {
        // `labels` no es parte del ingreso: se separa para que no entre al hash de idempotencia
        const { labels: labelRequest, ...receiptDto } = dto;

        // 1. Validación barata antes de tocar S3 o la base
        const input = this.normalizeInput(receiptDto as CreateReceiptInput);
        this.assertLabelRequest(labelRequest, input.lines);
        // No entra a normalizeInput: es una solicitud externa, no parte del ingreso
        const shopifyIds = this.shopify.collectProductIds((receiptDto as CreateReceiptInput).lines);
        const { clientRequestId, ...content } = input;
        const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex');

        // 2. Atajo: si la solicitud ya se registró, responde sin subir nada a S3
        const already = await this.dataSource.manager.findOne(Receipt, {
            where: { companyId, clientRequestId },
            select: { id: true, requestHash: true },
        });
        if (already) return this.replay(this.dataSource.manager, companyId, already, hash);

        // 3. Subir archivos a S3 (fuera de la transacción, para no retener locks)
        const receiptId = randomUUID();
        const uploaded = await this.uploadAttachments(companyId, receiptId, input.lines.length, files);

        let proofs: Awaited<ReturnType<typeof this.uploadInitialProofs>> = [];
        try {
            proofs = await this.uploadInitialProofs(companyId, receiptId, input.payments?.length ?? 0, files);
        } catch (e) {
            await this.cleanupUploads(uploaded);
            throw e;
        }

        // XML de origen (nunca falla: sin XML el ingreso se guarda igual)
        const sourceXml = input.accessKey ? await this.fetchSourceXml(input.accessKey, companyId, receiptId) : null;

        const cleanupAll = async () => {
            await this.cleanupUploads(uploaded);
            await Promise.all(proofs.map((p) => this.s3.deleteObject(p.key)));
            if (sourceXml) await this.s3.deleteObject(sourceXml.key);
        };
        let outboxIds: string[] = [];
        let printJobId: string | undefined;

        try {
            const result = await this.dataSource.transaction(async (em) => {
                await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`receipt_req:${companyId}:${clientRequestId}`]);

                const existing = await em.findOne(Receipt, {
                    where: { companyId, clientRequestId },
                    select: { id: true, requestHash: true },
                });
                if (existing) return this.replay(em, companyId, existing, hash);

                // ───── Referencias ─────
                const supplierOk = await em.exists(Supplier, { where: { id: input.supplierId, companyId, status: true } });
                if (!supplierOk) throw bad('El proveedor no existe o está inactivo');

                const docType = await em.findOne(ReceiptDocumentType, {
                    where: { id: input.documentTypeId, companyId, status: true },
                    select: { id: true, forcesBillableLot: true },
                });
                if (!docType) throw bad('El tipo de documento no existe o está inactivo');

                // Productos: solo de las líneas con inventario
                const inventoryLines = input.lines.filter((l) => l.affectsInventory !== false);
                const productIds = [...new Set(inventoryLines.map((l) => l.productId!))];
                const products = productIds.length
                    ? await em.find(Product, {
                        where: { id: In(productIds), companyId, status: true },
                        select: {
                            id: true, kind: true, trackingMode: true, hasTax: true, priceIncludesTax: true,
                            billableInSales: true, billableInRepairOrders: true,
                        },
                    })
                    : [];
                if (products.length !== productIds.length) throw bad('Alguno de los productos no existe o está inactivo');
                const productById = new Map(products.map((p) => [p.id, p]));

                const branchId = await this.mainBranch.getMainBranchId(companyId, em);

                // ───── Cálculo por línea (manda el servidor) ─────
                // Regla del SRI: cada línea se redondea a centavos y el IVA se calcula
                // una sola vez sobre la base acumulada de cada tarifa.
                let grossC = 0n;                                   // subtotal bruto (antes de descuento), en centavos
                let discTotC = 0n;                                 // descuento total, en centavos
                const baseByRate = new Map<bigint, bigint>();      // tarifa (puntos base) -> base neta en centavos

                const prepared = input.lines.map((l, i) => {
                    const label = `Línea ${i + 1}`;
                    const affects = l.affectsInventory !== false;
                    const product = affects ? productById.get(l.productId!)! : undefined;

                    // Costo, descuento e impuesto: igual para todas las líneas
                    const costU = toU(l.unitCost);
                    const discU = toU(l.discount ?? 0);
                    const grossU = BigInt(l.quantity) * costU;
                    if (discU > grossU) throw bad(`${label}: el descuento no puede superar el subtotal de la línea`);
                    const netU = grossU - discU;
                    const rateBp = BigInt(Math.round((l.purchaseTaxRate ?? 0) * 100));

                    const netC = roundDiv(netU, CENT_U);           // base de la línea, a centavos
                    const lineDiscC = roundDiv(discU, CENT_U);

                    grossC += netC + lineDiscC;                    // así: subtotal - descuento = Σ netC
                    discTotC += lineDiscC;
                    baseByRate.set(rateBp, (baseByRate.get(rateBp) ?? 0n) + netC);

                    // Banderas de facturación y chequeo de DEVICE: solo si hay producto
                    let billableInSales = false;
                    let billableInRepairOrders = false;
                    if (product) {
                        billableInSales = docType.forcesBillableLot ? true : (l.billableInSales ?? product.billableInSales);
                        billableInRepairOrders = l.billableInRepairOrders ?? (product.billableInRepairOrders && billableInSales);
                        if (billableInRepairOrders && !billableInSales) {
                            throw bad(`${label}: facturable en órdenes exige facturable en ventas`);
                        }
                        if (product.kind === ProductKind.DEVICE && product.trackingMode !== TrackingMode.SERIAL) {
                            throw bad(`${label}: un equipo debe ser serializado`);
                        }
                    }

                    return {
                        id: randomUUID(),
                        line: l,
                        product,
                        // El lote guarda 4 decimales; si su columna es de 6, usa toFixed(6)
                        netUnitCost: (Number(netU) / l.quantity / U).toFixed(4),
                        hasTax: l.hasTax ?? product?.hasTax ?? false,
                        priceIncludesTax: l.priceIncludesTax ?? product?.priceIncludesTax ?? false,
                        billableInSales,
                        billableInRepairOrders,
                    };
                });

                // IVA: base acumulada por tarifa, un único redondeo
                let taxCBig = 0n;
                for (const [rateBp, base] of baseByRate) taxCBig += roundDiv(base * rateBp, 10_000n);

                const subC = Number(grossC), discC = Number(discTotC), taxC = Number(taxCBig);
                const money = (c: number) => (c / 100).toFixed(2);

                const totalC = subC - discC + taxC;
                const payments = (input.payments ?? []).map((p) => ({ ...p, amountC: Math.round(p.amount * 100) }));
                const paidC = payments.reduce((s, p) => s + p.amountC, 0);
                if (paidC > totalC) {
                    throw conflict(`Los pagos (${money(paidC)}) superan el total del ingreso (${money(totalC)})`);
                }

                // ───── Cabecera ─────
                const code = await this.sequences.reserve(em, companyId, 'receipt_code');

                await em.insert(Receipt, {
                    id: receiptId,
                    companyId,
                    code,
                    branchId,
                    status: ReceiptStatus.REGISTERED,
                    source: input.accessKey ? ReceiptSource.ACCESS_KEY : ReceiptSource.MANUAL,
                    accessKey: input.accessKey,
                    authorizationNumber: sourceXml?.authorizationNumber,
                    authorizationDate: sourceXml?.authorizationDate,
                    xmlFileKey: sourceXml?.key,
                    documentTypeId: docType.id,
                    supplierId: input.supplierId,
                    documentNumber: input.documentNumber,
                    issueDate: input.issueDate,
                    clientRequestId,
                    requestHash: hash,
                    subtotal: money(subC),
                    discountTotal: money(discC),
                    taxTotal: money(taxC),
                    total: money(totalC),
                    paidTotal: money(paidC),
                    paymentStatus: derivePaymentStatus(paidC, totalC),
                    notes: input.notes,
                    createdById: userId,
                });

                // ───── Stock: solo líneas con inventario ─────
                const invPrepared = prepared.filter((p) => p.product);
                const lots = invPrepared.length
                    ? await this.stock.registerInbound(em, {
                        companyId,
                        userId,
                        branchId,
                        originType: LotOriginType.RECEIPT,
                        reference: { type: 'RECEIPT', id: receiptId },
                        lines: invPrepared.map((p) => ({
                            lineRef: p.id,
                            productId: p.line.productId!,
                            trackingMode: p.product!.trackingMode,
                            quantity: p.line.quantity,
                            unitCost: p.netUnitCost,
                            salePrice: p.line.salePrice!,
                            warrantyDays: p.line.warrantyDays!,
                            hasTax: p.hasTax,
                            priceIncludesTax: p.priceIncludesTax,
                            billableInSales: p.billableInSales,
                            billableInRepairOrders: p.billableInRepairOrders,
                            serialUnits: p.line.units?.map((u) => u.serials),
                        })),
                    })
                    : [];
                const lotByLine = new Map(lots.map((l) => [l.lineRef, l.lotId]));

                // Aparta la mercadería que llegó para los pedidos pendientes
                await this.reservations.fulfil(em, companyId, branchId, productIds);

                // ───── Códigos del proveedor (aprende productos y códigos sin inventario) ─────
                // Va antes de insertar las líneas para poder enlazar supplierProductCodeId
                const supplierCodeIds = await this.learnSupplierCodes(em, companyId, input.supplierId, userId, prepared);

                // ───── Líneas: se insertan todas ─────
                await em.insert(
                    ReceiptLine,
                    prepared.map((p, i) => ({
                        id: p.id,
                        receiptId,
                        lineNo: i + 1,
                        affectsInventory: !!p.product,
                        description: p.line.description,
                        productId: p.line.productId,                 // undefined si no afecta inventario
                        quantity: p.line.quantity,
                        unitCost: p.line.unitCost.toFixed(6),
                        discount: (p.line.discount ?? 0).toFixed(6),
                        purchaseTaxCode: p.line.purchaseTaxCode,
                        purchaseTaxRate: p.line.purchaseTaxRate?.toFixed(2),
                        salePrice: p.line.salePrice?.toFixed(2),
                        warrantyDays: p.line.warrantyDays ?? 0,
                        hasTax: p.hasTax,
                        priceIncludesTax: p.priceIncludesTax,
                        billableInSales: p.billableInSales,
                        billableInRepairOrders: p.billableInRepairOrders,
                        supplierCode: p.line.supplierCode,
                        supplierDescription: p.line.supplierDescription,
                        supplierQuantity: p.line.supplierQuantity?.toFixed(6),
                        supplierProductCodeId: p.line.supplierCode ? supplierCodeIds.get(p.line.supplierCode) : undefined,
                        lotId: lotByLine.get(p.id),                  // undefined sin lote
                    })),
                );

                if (labelRequest) {
                    const items = labelRequest.items.map((it) => ({
                        lotId: lotByLine.get(prepared[it.lineIndex].id)!,
                        cant: it.cant,
                    }));
                    printJobId = await this.printJobs.enqueue(em, { companyId, userId }, labelRequest.printer, items, receiptId);
                }

                // ───── Pagos iniciales ─────
                if (payments.length) {
                    const proofByIdx = new Map(proofs.map((p) => [p.paymentIndex, p]));
                    await em.insert(ReceiptPayment, payments.map((p, i) => ({
                        id: randomUUID(),
                        receiptId,
                        companyId,
                        clientRequestId: randomUUID(),
                        amount: money(p.amountC),
                        paidAt: p.paidAt,
                        method: p.method,
                        reference: p.reference,
                        note: p.note,
                        proofKey: proofByIdx.get(i)?.key,
                        proofName: proofByIdx.get(i)?.name,
                        proofMime: proofByIdx.get(i)?.mime,
                        proofSize: proofByIdx.get(i)?.size,
                        createdById: userId,
                    })));
                }

                // ───── Adjuntos ─────
                if (uploaded.length) {
                    await em.insert(
                        ReceiptAttachment,
                        uploaded.map((u, i) => ({
                            receiptId,
                            companyId,
                            kind: u.kind,
                            receiptLineId: u.kind === AttachmentKind.PHOTO ? prepared[u.lineIndex!].id : undefined,
                            fileKey: u.key,
                            originalName: u.originalName,
                            mimeType: u.mimeType,
                            sizeBytes: u.size,
                            sortOrder: i,
                            createdById: userId,
                        })),
                    );
                }
                outboxIds = await this.installation.apply(em, companyId, userId, input.lines);
                await this.audit.log(em, {
                    companyId, entity: Receipt, entityId: receiptId,
                    action: AuditAction.CREATED, userId,
                });

                return this.summary(em, companyId, receiptId, false);
            });

            if (result.replayed) {
                await cleanupAll();
                return result;                       // un replay nunca imprime
            }
            void this.outbox.dispatchNow(outboxIds);
            const shopify = await this.shopify.publishAfterReceipt(companyId, receiptId, shopifyIds);
            return { ...result, ...(printJobId ? { printJobId } : {}), ...(shopify ? { shopify } : {}) };
        } catch (error: any) {
            await cleanupAll();

            if (error?.code === '23505') {
                const constraint = String(error.constraint ?? '');
                if (constraint === 'uq_receipts_company_client_request') {
                    const existing = await this.dataSource.manager.findOne(Receipt, {
                        where: { companyId, clientRequestId },
                        select: { id: true, requestHash: true },
                    });
                    if (existing) return this.replay(this.dataSource.manager, companyId, existing, hash);
                }
                if (constraint === 'uq_receipts_supplier_document') {
                    throw conflict('Ya existe un ingreso con ese número de documento para este proveedor y tipo de documento');
                }
                if (constraint === 'uq_receipts_company_access_key') {
                    throw conflict('Esa clave de acceso ya fue importada en otro ingreso');
                }
                throw conflict('Conflicto al generar el código del ingreso, intenta de nuevo');
            }
            throw error;
        }
    }

    // ───────────────────────── Pagos ─────────────────────────

    async addPayment(receiptId: string, dto: CreatePaymentInput, companyId: string, userId: string, file?: FilePayload) {
        const input = this.normalizePayment(receiptId, dto);

        // Atajo: si la solicitud ya se registró, responde sin subir nada a S3
        const prior = await this.dataSource.manager.findOne(ReceiptPayment, {
            where: { companyId, clientRequestId: input.clientRequestId },
        });
        if (prior) return this.paymentReplay(this.dataSource.manager, companyId, prior, receiptId, input.amountC);

        const proof = await this.uploadProof(companyId, receiptId, file);

        try {
            const result = await this.dataSource.transaction(async (em) => {
                // Bloquea el ingreso: dos pagos simultáneos se serializan y nunca superan el total
                const receipt = await em.findOne(Receipt, {
                    where: { id: receiptId, companyId },
                    select: { id: true, status: true, total: true, paidTotal: true, paymentStatus: true },
                    lock: { mode: 'pessimistic_write' },
                });
                if (!receipt) throw new RpcException(new NotFoundException('El ingreso no existe'));
                if (receipt.status === ReceiptStatus.VOIDED) throw conflict('Un ingreso anulado no admite pagos');

                // Revalida tras el bloqueo: la primera solicitud pudo terminar mientras esperábamos
                const again = await em.findOne(ReceiptPayment, { where: { companyId, clientRequestId: input.clientRequestId } });
                if (again) return this.paymentReplay(em, companyId, again, receiptId, input.amountC);

                const totalC = toCents(receipt.total);
                const paidC = toCents(receipt.paidTotal);
                const balanceC = totalC - paidC;
                if (input.amountC > balanceC) {
                    throw conflict(
                        balanceC === 0
                            ? 'El ingreso ya está pagado en su totalidad'
                            : `El pago supera el saldo pendiente (${fromCents(balanceC)})`,
                    );
                }

                const paymentId = randomUUID();
                await em.insert(ReceiptPayment, {
                    id: paymentId, receiptId, companyId,
                    clientRequestId: input.clientRequestId,
                    amount: fromCents(input.amountC),
                    paidAt: input.paidAt, method: input.method,
                    reference: input.reference, note: input.note,
                    proofKey: proof?.key, proofName: proof?.name, proofMime: proof?.mime, proofSize: proof?.size,
                    createdById: userId,
                });

                const newPaidC = paidC + input.amountC;
                const newStatus = derivePaymentStatus(newPaidC, totalC);
                await em.update(Receipt, { id: receiptId }, { paidTotal: fromCents(newPaidC), paymentStatus: newStatus });

                await this.audit.log(em, {
                    companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                    before: { paidTotal: receipt.paidTotal, paymentStatus: receipt.paymentStatus },
                    after: { paidTotal: fromCents(newPaidC), paymentStatus: newStatus },
                });

                return this.paymentResult(em, companyId, receiptId, paymentId, false);
            });

            if (result.replayed) await this.s3Cleanup(proof?.key); // el pago ya existía; el archivo nuevo sobra
            return result;
        } catch (error: any) {
            await this.s3Cleanup(proof?.key); // la transacción revirtió: sin huérfanos en S3

            if (error?.code === '23505' && String(error.constraint ?? '') === 'uq_receipt_payments_client_request') {
                const existing = await this.dataSource.manager.findOne(ReceiptPayment, {
                    where: { companyId, clientRequestId: input.clientRequestId },
                });
                if (existing) return this.paymentReplay(this.dataSource.manager, companyId, existing, receiptId, input.amountC);
            }
            throw error;
        }
    }

    async voidPayment(receiptId: string, paymentId: string, reason: string, companyId: string, userId: string) {
        if (!UUID_RE.test(String(receiptId)) || !UUID_RE.test(String(paymentId))) throw bad('Identificador no válido');
        const motive = String(reason ?? '').trim();
        if (motive.length < 3 || motive.length > 500) throw bad('El motivo debe tener entre 3 y 500 caracteres');

        return this.dataSource.transaction(async (em) => {
            const receipt = await em.findOne(Receipt, {
                where: { id: receiptId, companyId },
                select: { id: true, status: true, total: true, paidTotal: true, paymentStatus: true },
                lock: { mode: 'pessimistic_write' },
            });
            if (!receipt) throw new RpcException(new NotFoundException('El ingreso no existe'));
            if (receipt.status === ReceiptStatus.VOIDED) throw conflict('Un ingreso anulado no admite cambios de pago');

            const payment = await em.findOne(ReceiptPayment, { where: { id: paymentId, receiptId, companyId } });
            if (!payment) throw new RpcException(new NotFoundException('El pago no existe'));
            if (payment.voidedAt) throw conflict('El pago ya está anulado');

            await em.update(ReceiptPayment, { id: paymentId }, { voidedAt: new Date(), voidedById: userId, voidReason: motive });

            const newPaidC = toCents(receipt.paidTotal) - toCents(payment.amount);
            const newStatus = derivePaymentStatus(newPaidC, toCents(receipt.total));
            await em.update(Receipt, { id: receiptId }, { paidTotal: fromCents(newPaidC), paymentStatus: newStatus });

            await this.audit.log(em, {
                companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                before: { paidTotal: receipt.paidTotal, paymentStatus: receipt.paymentStatus },
                after: { paidTotal: fromCents(newPaidC), paymentStatus: newStatus },
            });

            return this.paymentResult(em, companyId, receiptId, paymentId, false);
        });
    }

    async listPayments(receiptId: string, companyId: string) {
        if (!UUID_RE.test(String(receiptId))) throw bad('El ingreso no es válido');

        const receipt = await this.dataSource.manager.findOne(Receipt, {
            where: { id: receiptId, companyId },
            select: { id: true, total: true, paidTotal: true, paymentStatus: true },
        });
        if (!receipt) throw new RpcException(new NotFoundException('El ingreso no existe'));

        const payments = await this.dataSource.manager.find(ReceiptPayment, {
            where: { receiptId, companyId },
            order: { paidAt: 'DESC', createdAt: 'DESC' },
            take: 500,
        });

        return {
            ...this.paymentTotals(receipt),
            items: await Promise.all(payments.map((p) => this.mapPayment(p))),
            paymentMethods: Object.values(PaymentMethod).map((value) => ({ value, label: PAYMENT_METHOD_LABELS[value] })),
        };
    }

    // ───── apoyo de pagos ─────

    private paymentTotals(r: Pick<Receipt, 'id' | 'total' | 'paidTotal' | 'paymentStatus'>) {
        return {
            receiptId: r.id,
            paymentStatus: r.paymentStatus,
            total: r.total,
            paidTotal: r.paidTotal,
            balance: fromCents(toCents(r.total) - toCents(r.paidTotal)),
        };
    }

    private async mapPayment(p: ReceiptPayment) {
        return {
            id: p.id,
            amount: p.amount,
            paidAt: p.paidAt,
            method: p.method,
            reference: p.reference ?? null,
            note: p.note ?? null,
            hasProof: !!p.proofKey,
            proofUrl: p.proofKey ? await this.s3.getPresignedUrl(p.proofKey) : null, // válida 30 min
            proofName: p.proofName ?? null,
            proofMime: p.proofMime ?? null,
            createdById: p.createdById,
            createdAt: p.createdAt,
            voided: !!p.voidedAt,
            voidedAt: p.voidedAt ?? null,
            voidedById: p.voidedById ?? null,
            voidReason: p.voidReason ?? null,
        };
    }

    private async paymentResult(em: EntityManager, companyId: string, receiptId: string, paymentId: string, replayed: boolean) {
        const receipt = await em.findOneOrFail(Receipt, {
            where: { id: receiptId, companyId },
            select: { id: true, total: true, paidTotal: true, paymentStatus: true },
        });
        const payment = await em.findOneOrFail(ReceiptPayment, { where: { id: paymentId, companyId } });
        return { replayed, payment: await this.mapPayment(payment), receipt: this.paymentTotals(receipt) };
    }

    private paymentReplay(em: EntityManager, companyId: string, prior: ReceiptPayment, receiptId: string, amountC: number) {
        if (prior.receiptId !== receiptId || toCents(prior.amount) !== amountC) {
            throw conflict('Esta solicitud ya se registró con otros datos. Reinicia el formulario para registrar un pago nuevo.');
        }
        return this.paymentResult(em, companyId, receiptId, prior.id, true);
    }

    private async uploadProof(companyId: string, receiptId: string, file?: FilePayload) {
        if (!file) return undefined;
        const buf = Buffer.from(file.buffer, 'base64');
        if (!DOC_MIMES.has(file.mimetype)) throw bad('El comprobante debe ser un PDF o una imagen');
        if (buf.length > MAX_PROOF_BYTES) throw bad('El comprobante es demasiado grande');
        const key = await this.s3.uploadBuffer(buf, file.originalname, file.mimetype, `receipts/${companyId}/${receiptId}/payments/`);
        return { key, name: file.originalname.slice(0, 255), mime: file.mimetype, size: buf.length };
    }

    private async s3Cleanup(key?: string) {
        if (key) await this.s3.deleteObject(key); // deleteObject no lanza
    }

    private normalizePayment(receiptId: string, dto: CreatePaymentInput) {
        if (!UUID_RE.test(String(receiptId))) throw bad('El ingreso no es válido');
        if (!dto || typeof dto !== 'object') throw bad('Datos del pago inválidos');
        if (!UUID_RE.test(String(dto.clientRequestId))) throw bad('El identificador de solicitud no es válido');

        const f = this.normalizePaymentFields(dto, 'Pago');
        return { clientRequestId: dto.clientRequestId.toLowerCase(), ...f };
    }

    // ───────────────────────── Normalización y validación ─────────────────────────

    /** Valida y normaliza. El orden de las claves es fijo para que el hash sea estable. */
    private normalizeInput(dto: CreateReceiptInput): CreateReceiptInput {
        if (!dto || typeof dto !== 'object') throw bad('Datos del ingreso inválidos');
        if (!UUID_RE.test(String(dto.clientRequestId))) throw bad('El identificador de solicitud no es válido');
        if (!UUID_RE.test(String(dto.supplierId))) throw bad('El proveedor no es válido');
        if (!UUID_RE.test(String(dto.documentTypeId))) throw bad('El tipo de documento no es válido');

        const issueDate = String(dto.issueDate ?? '');
        const parsed = new Date(`${issueDate}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== issueDate) {
            throw bad('La fecha de emisión no es válida');
        }
        const today = new Date().toLocaleDateString('en-CA', { timeZone: BUSINESS_TZ });
        if (issueDate > today) throw bad('La fecha de emisión no puede ser futura');

        const documentNumber = dto.documentNumber?.trim() || undefined;
        if (documentNumber && documentNumber.length > 50) throw bad('El número de documento es demasiado largo');
        const notes = dto.notes?.trim() || undefined;

        // Clave de acceso (opcional)
        let accessKey: string | undefined;
        if (dto.accessKey?.trim()) {
            const p = parseAccessKey(dto.accessKey);
            if (!p.ok) throw bad(p.error);
            accessKey = p.value.accessKey;
        }

        if (!Array.isArray(dto.lines) || dto.lines.length === 0) throw bad('El ingreso debe tener al menos una línea');
        if (dto.lines.length > MAX_LINES) throw bad(`Un ingreso admite hasta ${MAX_LINES} líneas`);

        const num = (v: unknown) => (v === undefined || v === null ? undefined : Number(v));
        const isBool = (v: unknown) => v === undefined || v === null || typeof v === 'boolean';

        const lines = dto.lines.map((l, i) => {
            const label = `Línea ${i + 1}`;
            const quantity = Number(l.quantity);
            const unitCost = round6(Number(l.unitCost));
            const discount = round6(num(l.discount) ?? 0);
            const rate = num(l.purchaseTaxRate);

            if (!isBool(l.affectsInventory)) throw bad(`${label}: affectsInventory debe ser verdadero o falso`);
            const affectsInventory = l.affectsInventory !== false;
            const description = l.description?.trim() || undefined;
            if (description && description.length > 300) throw bad(`${label}: la descripción es demasiado larga`);

            if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) throw bad(`${label}: cantidad inválida (1 a ${MAX_QTY})`);
            if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > MAX_UNIT_COST) throw bad(`${label}: costo unitario inválido`);
            if (!Number.isFinite(discount) || discount < 0) throw bad(`${label}: descuento inválido`);
            if (rate !== undefined && (!Number.isFinite(rate) || rate < 0 || rate > 100)) throw bad(`${label}: porcentaje de impuesto inválido`);
            for (const k of ['hasTax', 'priceIncludesTax', 'billableInSales', 'billableInRepairOrders'] as const) {
                if (!isBool(l[k])) throw bad(`${label}: ${k} debe ser verdadero o falso`);
            }
            const taxCode = l.purchaseTaxCode?.trim() || undefined;
            if (taxCode && taxCode.length > 10) throw bad(`${label}: código de impuesto demasiado largo`);

            let salePrice: number | undefined;
            let warrantyDays: number | undefined;
            let installationPrice: number | null | undefined;
            if (affectsInventory) {
                if (l.installationPrice === null) {
                    installationPrice = null;
                } else if (l.installationPrice !== undefined) {
                    const n = l.installationPrice;
                    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_SALE_PRICE
                        || Math.abs(n * 100 - Math.round(n * 100)) > 1e-4) {
                        throw bad(`${label}: precio de instalación inválido`);
                    }
                    installationPrice = n;
                }
            } else if (l.installationPrice !== undefined && l.installationPrice !== null) {
                throw bad(`${label}: una línea sin inventario no lleva precio de instalación`);
            }
            if (affectsInventory) {
                if (!UUID_RE.test(String(l.productId))) throw bad(`${label}: producto inválido`);
                salePrice = Number(l.salePrice);
                warrantyDays = Number(l.warrantyDays);
                if (!Number.isFinite(salePrice) || salePrice < 0 || salePrice > MAX_SALE_PRICE) throw bad(`${label}: precio de venta inválido`);
                if (!Number.isInteger(warrantyDays) || warrantyDays < 0) throw bad(`${label}: garantía inválida`);
            } else {
                if (l.productId) throw bad(`${label}: una línea sin inventario no lleva producto`);
                if (!description) throw bad(`${label}: indica el concepto de la línea`);
                if (l.units?.length) throw bad(`${label}: una línea sin inventario no lleva seriales`);
            }

            const supplierCode = l.supplierCode?.trim() || undefined;
            if (supplierCode && supplierCode.length > 100) throw bad(`${label}: el código del proveedor es demasiado largo`);
            const supplierDescription = l.supplierDescription?.trim() || undefined;
            if (supplierDescription && supplierDescription.length > 300) throw bad(`${label}: la descripción del proveedor es demasiado larga`);
            const rawSupplierQty = num(l.supplierQuantity);
            const supplierQuantity = rawSupplierQty === undefined ? undefined : round6(rawSupplierQty);
            if (supplierQuantity !== undefined && (!Number.isFinite(supplierQuantity) || supplierQuantity <= 0)) {
                throw bad(`${label}: cantidad del proveedor inválida`);
            }

            return {
                productId: affectsInventory ? l.productId : undefined,
                quantity,
                unitCost,
                discount,
                purchaseTaxCode: taxCode,
                purchaseTaxRate: rate,
                salePrice,
                warrantyDays,
                hasTax: l.hasTax ?? undefined,
                priceIncludesTax: l.priceIncludesTax ?? undefined,
                billableInSales: l.billableInSales ?? undefined,
                billableInRepairOrders: l.billableInRepairOrders ?? undefined,
                units: affectsInventory
                    ? l.units?.map((u) => ({ serials: (u.serials ?? []).map((s) => String(s ?? '').trim().toUpperCase()) }))
                    : undefined,
                // al final, para no alterar el orden del hash
                affectsInventory,
                description,
                supplierCode,
                supplierDescription,
                supplierQuantity,
                installationPrice,
            };
        });
        const installByProduct = new Map<string, number | null>();
        lines.forEach((l, i) => {
            if (l.installationPrice === undefined) return;
            const prev = installByProduct.get(l.productId!);
            if (prev !== undefined && prev !== l.installationPrice) {
                throw bad(`Línea ${i + 1}: el mismo producto tiene otro precio de instalación en este ingreso`);
            }
            installByProduct.set(l.productId!, l.installationPrice);
        });
        if (dto.payments !== undefined && !Array.isArray(dto.payments)) throw bad('Los pagos deben ser una lista');
        if ((dto.payments?.length ?? 0) > 50) throw bad('Un ingreso admite hasta 50 pagos iniciales');
        const payments = (dto.payments ?? []).map((p, i) => {
            const f = this.normalizePaymentFields(p, `Pago ${i + 1}`);
            return { amount: f.amountC / 100, paidAt: f.paidAt, method: f.method, reference: f.reference, note: f.note };
        });

        return {
            clientRequestId: dto.clientRequestId.toLowerCase(),
            supplierId: dto.supplierId,
            documentTypeId: dto.documentTypeId,
            documentNumber,
            issueDate,
            notes,
            lines,
            payments,
            accessKey, // en la raíz, al final
        };
    }
    private normalizePaymentFields(p: any, label: string) {
        const amount = Number(p?.amount);
        const amountC = Math.round(amount * 100);
        if (!Number.isFinite(amount) || amountC <= 0 || amount > MAX_PAYMENT_AMOUNT || Math.abs(amount * 100 - amountC) > 1e-6) {
            throw bad(`${label}: el monto debe ser mayor a 0 y tener hasta 2 decimales`);
        }
        const paidAt = String(p?.paidAt ?? '');
        if (!DATE_RE.test(paidAt) || new Date(`${paidAt}T00:00:00Z`).toISOString().slice(0, 10) !== paidAt) {
            throw bad(`${label}: la fecha de pago no es válida`);
        }
        const today = new Date().toLocaleDateString('en-CA', { timeZone: BUSINESS_TZ });
        if (paidAt > today) throw bad(`${label}: la fecha de pago no puede ser futura`);
        if (!Object.values(PaymentMethod).includes(p?.method)) throw bad(`${label}: el método de pago no es válido`);

        const reference = p.reference?.trim() || undefined;
        if (reference && reference.length > 100) throw bad(`${label}: la referencia admite hasta 100 caracteres`);
        const note = p.note?.trim() || undefined;
        if (note && note.length > 500) throw bad(`${label}: la nota admite hasta 500 caracteres`);

        return { amountC, paidAt, method: p.method as PaymentMethod, reference, note };
    }
    /** Revalida (llega por RPC) y sube a S3. Si una subida falla, borra las que sí subieron. */
    private async uploadAttachments(
        companyId: string, receiptId: string, lineCount: number, files: ReceiptFilesPayload = {},
    ): Promise<UploadedAttachment[]> {
        const photos = files.photos ?? [];

        const perLine = new Map<number, number>();
        for (const p of photos) {
            if (!Number.isInteger(p.lineIndex) || p.lineIndex < 0 || p.lineIndex >= lineCount) {
                throw bad('Una foto apunta a una línea que no existe');
            }
            const n = (perLine.get(p.lineIndex) ?? 0) + 1;
            if (n > MAX_PHOTOS_PER_LINE) throw bad(`Máximo ${MAX_PHOTOS_PER_LINE} fotos por producto`);
            perLine.set(p.lineIndex, n);
        }

        const items: Array<{ kind: AttachmentKind; f: FilePayload; buf: Buffer; lineIndex?: number }> = [];
        const documents = files.documents ?? [];
        if (documents.length > MAX_DOCUMENTS) throw bad(`Máximo ${MAX_DOCUMENTS} documentos por ingreso`);
        for (const f of documents) {
            const buf = Buffer.from(f.buffer, 'base64');
            if (!DOC_MIMES.has(f.mimetype)) throw bad('El documento debe ser un PDF o una imagen');
            if (buf.length > MAX_DOCUMENT_BYTES) throw bad(`El documento ${f.originalname} es demasiado grande`);
            items.push({ kind: AttachmentKind.DOCUMENT, f, buf });
        }
        for (const f of photos) {
            const buf = Buffer.from(f.buffer, 'base64');
            if (!f.mimetype.startsWith('image/')) throw bad('Las fotos deben ser imágenes');
            if (buf.length > MAX_PHOTO_BYTES) throw bad(`La foto ${f.originalname} es demasiado grande`);
            items.push({ kind: AttachmentKind.PHOTO, f, buf, lineIndex: f.lineIndex });
        }

        const prefix = `receipts/${companyId}/${receiptId}/`;
        const results = await Promise.allSettled(
            items.map((it) => this.s3.uploadBuffer(it.buf, it.f.originalname, it.f.mimetype, prefix)),
        );

        const uploaded: UploadedAttachment[] = [];
        results.forEach((r, i) => {
            if (r.status === 'fulfilled') {
                uploaded.push({
                    kind: items[i].kind,
                    key: r.value,
                    originalName: items[i].f.originalname.slice(0, 255),
                    mimeType: items[i].f.mimetype,
                    size: items[i].buf.length,
                    lineIndex: items[i].lineIndex,
                });
            }
        });
        if (uploaded.length !== items.length) {
            await this.cleanupUploads(uploaded);
            throw new RpcException(new InternalServerErrorException('No se pudieron subir los archivos del ingreso'));
        }
        return uploaded;
    }
    private async uploadInitialProofs(
        companyId: string, receiptId: string, paymentCount: number, files: ReceiptFilesPayload = {},
    ): Promise<Array<{ paymentIndex: number; key: string; name: string; mime: string; size: number }>> {
        const proofs = files.proofs ?? [];
        const seen = new Set<number>();
        for (const p of proofs) {
            if (!Number.isInteger(p.paymentIndex) || p.paymentIndex < 0 || p.paymentIndex >= paymentCount) {
                throw bad('Un comprobante apunta a un pago que no existe');
            }
            if (seen.has(p.paymentIndex)) throw bad('Solo se admite un comprobante por pago');
            seen.add(p.paymentIndex);
            if (!DOC_MIMES.has(p.mimetype)) throw bad('El comprobante debe ser un PDF o una imagen');
            if (Buffer.from(p.buffer, 'base64').length > MAX_PROOF_BYTES) throw bad('El comprobante es demasiado grande');
        }

        const prefix = `receipts/${companyId}/${receiptId}/payments/`;
        const results = await Promise.allSettled(
            proofs.map((p) => this.s3.uploadBuffer(Buffer.from(p.buffer, 'base64'), p.originalname, p.mimetype, prefix)),
        );

        const ok = results.flatMap((r, i) => r.status === 'fulfilled'
            ? [{
                paymentIndex: proofs[i].paymentIndex, key: r.value, name: proofs[i].originalname.slice(0, 255),
                mime: proofs[i].mimetype, size: Buffer.from(proofs[i].buffer, 'base64').length
            }]
            : []);
        if (ok.length !== proofs.length) {
            await Promise.all(ok.map((u) => this.s3.deleteObject(u.key)));
            throw new RpcException(new InternalServerErrorException('No se pudieron subir los comprobantes de pago'));
        }
        return ok;
    }
    private async cleanupUploads(uploaded: UploadedAttachment[]) {
        await Promise.all(uploaded.map((u) => this.s3.deleteObject(u.key))); // deleteObject no lanza
    }

    private replay(em: EntityManager, companyId: string, existing: Pick<Receipt, 'id' | 'requestHash'>, hash: string) {
        if (existing.requestHash !== hash) {
            throw conflict('Esta solicitud ya se registró con otros datos. Reinicia el formulario para crear un ingreso nuevo.');
        }
        return this.summary(em, companyId, existing.id, true);
    }
    private async summary(em: EntityManager, companyId: string, receiptId: string, replayed: boolean) {
        const r = await em.findOneOrFail(Receipt, { where: { id: receiptId, companyId } });
        const lines = await em.find(ReceiptLine, { where: { receiptId }, order: { lineNo: 'ASC' } });
        const attachments = await em.find(ReceiptAttachment, { where: { receiptId }, order: { sortOrder: 'ASC' } });

        const lotIds = lines.map((l) => l.lotId).filter((x): x is string => !!x);
        const lots = lotIds.length
            ? await em.find(Lot, { where: { id: In(lotIds) }, select: { id: true, code: true } })
            : [];
        const codeByLot = new Map(lots.map((l) => [l.id, l.code]));

        return {
            replayed,
            id: r.id,
            code: r.code,
            status: r.status,
            source: r.source,
            paymentStatus: r.paymentStatus,
            paidTotal: r.paidTotal,
            supplierId: r.supplierId,
            documentNumber: r.documentNumber ?? null,
            issueDate: r.issueDate,
            subtotal: r.subtotal,
            discountTotal: r.discountTotal,
            taxTotal: r.taxTotal,
            total: r.total,
            updatedAt: r.updatedAt,
            lines: lines.map((l) => ({
                id: l.id,
                lineNo: l.lineNo,
                productId: l.productId ?? null,
                affectsInventory: l.affectsInventory,
                description: l.description ?? null,
                quantity: l.quantity,
                lotId: l.lotId ?? null,
                lotCode: l.lotId ? codeByLot.get(l.lotId) ?? null : null,
            })),
            attachments: attachments.map((a) => ({
                id: a.id,
                kind: a.kind,
                receiptLineId: a.receiptLineId ?? null,
                originalName: a.originalName,
                mimeType: a.mimeType,
                sizeBytes: a.sizeBytes,
            })),
        };
    }
    /** Modelos compatibles por producto (compartido por list y getDetail). */
    private async loadModelsByProduct(productIds: string[]) {
        const map = new Map<string, Array<{ id: number; name: string; brand: string }>>();
        if (!productIds.length) return map;

        const rows: Array<{ productId: string; modelId: number; modelName: string; brandName: string }> =
            await this.dataSource.manager.query(
                `SELECT pm.product_id AS "productId", mo.models_id AS "modelId",
                    mo.models_name AS "modelName", br.brands_name AS "brandName"
             FROM product_models pm
             JOIN models mo ON mo.models_id = pm.model_id
             JOIN brands br ON br.brands_id = mo.models_brands_id
             WHERE pm.product_id = ANY($1)
             ORDER BY br.brands_name, mo.models_name`,
                [productIds],
            );

        for (const m of rows) {
            const list = map.get(m.productId) ?? [];
            list.push({ id: m.modelId, name: m.modelName, brand: m.brandName });
            map.set(m.productId, list);
        }
        return map;
    }

    /** Resumen simple de las líneas de cada ingreso del listado. */
    private async loadListLines(receiptIds: string[]) {
        type ListLine = {
            lineNo: number;
            sku: string | null;
            name: string;
            quantity: number;
            models: Array<{ id: number; name: string; brand: string }>;
        };
        const out = new Map<string, ListLine[]>();
        if (!receiptIds.length) return out;

        const lines = await this.dataSource.manager.find(ReceiptLine, {
            where: { receiptId: In(receiptIds) },
            relations: { product: { productName: true } },
            select: {
                id: true, receiptId: true, lineNo: true, quantity: true,
                description: true, productId: true,
                product: { id: true, sku: true, productName: { id: true, name: true } },
            },
            order: { lineNo: 'ASC' },
        });

        const productIds = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
        const modelsByProduct = await this.loadModelsByProduct(productIds);

        for (const l of lines) {
            const list = out.get(l.receiptId) ?? [];
            list.push({
                lineNo: l.lineNo,
                sku: l.product?.sku ?? null,
                // Sin producto (línea sin inventario): se muestra el concepto del documento
                name: l.product?.productName?.name ?? l.description ?? '—',
                quantity: l.quantity,
                models: l.productId ? (modelsByProduct.get(l.productId) ?? []) : [],
            });
            out.set(l.receiptId, list);
        }
        return out;
    }

    /** Documentos escaneados de cada ingreso, con URL firmada (30 min). */
    private async loadListDocuments(receiptIds: string[]) {
        const out = new Map<string, Array<{ id: string; url: string; mimeType: string; originalName: string }>>();
        if (!receiptIds.length) return out;

        const docs = await this.dataSource.manager.find(ReceiptAttachment, {
            where: { receiptId: In(receiptIds), kind: AttachmentKind.DOCUMENT },
            select: { id: true, receiptId: true, fileKey: true, mimeType: true, originalName: true, sortOrder: true },
            order: { sortOrder: 'ASC' },
        });
        const mapped = await Promise.all(docs.map(async (d) => ({
            receiptId: d.receiptId, id: d.id,
            url: await this.s3.getPresignedUrl(d.fileKey),
            mimeType: d.mimeType, originalName: d.originalName,
        })));
        for (const m of mapped) {
            const { receiptId, ...rest } = m;
            const list = out.get(receiptId) ?? [];
            list.push(rest);
            out.set(receiptId, list);
        }
        return out;
    }
    async list(query: ListReceiptsQuery, companyId: string) {
        const bad400 = (m: string) => bad(m);

        // ───── Validación (llega por RPC) ─────
        const page = Math.max(Number(query.page) || 1, 1);
        const limit = Math.min(Math.max(Number(query.limit) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);

        for (const [k, label] of [['dateFrom', 'La fecha inicial'], ['dateTo', 'La fecha final']] as const) {
            const v = query[k];
            if (v !== undefined && v !== null && v !== '' &&
                (!DATE_RE.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v)) {
                throw bad400(`${label} no es válida (AAAA-MM-DD)`);
            }
        }
        if (query.dateFrom && query.dateTo && query.dateFrom > query.dateTo) {
            throw bad400('La fecha inicial no puede ser mayor a la final');
        }
        if (query.status && !Object.values(ReceiptStatus).includes(query.status)) throw bad400('El estado no es válido');
        for (const k of ['documentTypeId', 'productId'] as const) {
            if (query[k] && !UUID_RE.test(String(query[k]))) throw bad400(`El filtro ${k} no es válido`);
        }
        if (query.paymentStatus && !Object.values(PaymentStatus).includes(query.paymentStatus)) {
            throw bad400('El estado de pago no es válido');
        }

        const sortCol = RECEIPT_SORT[query.sortBy ?? 'issueDate'] ?? RECEIPT_SORT.issueDate;
        const sortDir = query.sortDir === 'ASC' ? 'ASC' : 'DESC';

        // ───── Consulta ─────
        const qb = this.dataSource
            .createQueryBuilder(Receipt, 'r')
            .innerJoin('r.supplier', 's')
            .innerJoin('r.documentType', 'dt')
            .where('r.companyId = :companyId', { companyId });

        if (query.dateFrom) qb.andWhere('r.issueDate >= :dateFrom', { dateFrom: query.dateFrom });
        if (query.dateTo) qb.andWhere('r.issueDate <= :dateTo', { dateTo: query.dateTo });
        if (query.status) qb.andWhere('r.status = :status', { status: query.status });
        if (query.paymentStatus) qb.andWhere('r.paymentStatus = :paymentStatus', { paymentStatus: query.paymentStatus });

        if (query.documentTypeId) qb.andWhere('r.documentTypeId = :documentTypeId', { documentTypeId: query.documentTypeId });
        if (query.productId) {
            qb.andWhere(
                `EXISTS (SELECT 1 FROM receipt_lines f WHERE f.receipt_id = "r"."id" AND f.product_id = :productId)`,
                { productId: query.productId },
            );
        }

        if (query.lotCode) {
            const lotCode = Number(query.lotCode);
            const lotSku = query.search?.trim().toUpperCase();
            if (!Number.isInteger(lotCode) || lotCode < 1 || !lotSku) {
                throw bad400('Para buscar por lote se necesita el SKU y un número de lote válido');
            }
            qb.andWhere(
                `EXISTS (SELECT 1 FROM receipt_lines rl
                         JOIN lots l ON l.id = rl.lot_id
                         JOIN products p ON p.id = l.product_id
                         WHERE rl.receipt_id = "r"."id" AND l.company_id = :companyId
                           AND l.code = :lotCode AND upper(p.sku) = :lotSku)`,
                { lotCode, lotSku },
            );
        } else {
            toTokens(query.search).forEach((token, i) => {
                const key = `t${i}`;
                const params: Record<string, unknown> = { [key]: `%${escapeLike(token)}%` };

                qb.andWhere(
                    new Brackets((w) => {
                        w.where(`${norm('s.businessName')} LIKE :${key}`)
                            .orWhere(`${norm("COALESCE(s.tradeName, '')")} LIKE :${key}`)
                            .orWhere(`lower(s.identificationNumber) LIKE :${key}`)
                            .orWhere(`lower(COALESCE(r.documentNumber, '')) LIKE :${key}`)
                            .orWhere(`${norm('dt.name')} LIKE :${key}`)
                            .orWhere(lineProductSearchSql(key));

                        // Un entero también puede ser el código del ingreso
                        if (/^\d{1,9}$/.test(token)) {
                            w.orWhere(`r.code = :n${i}`);
                            params[`n${i}`] = Number(token);
                        }
                        if (token.length >= MIN_SERIAL_TOKEN) w.orWhere(serialSearchSql(key));
                    }),
                );
                qb.setParameters(params);
            });
        }

        const total = await qb.getCount();

        const rows = await qb
            .select('r.id', 'id')
            .addSelect('r.code', 'code')
            .addSelect('r.status', 'status')
            .addSelect('r.issueDate', 'issueDate')
            .addSelect('r.documentNumber', 'documentNumber')
            .addSelect('r.subtotal', 'subtotal')
            .addSelect('r.discountTotal', 'discountTotal')
            .addSelect('r.taxTotal', 'taxTotal')
            .addSelect('r.total', 'total')
            .addSelect('r.createdAt', 'createdAt')
            .addSelect('r.createdById', 'createdById')
            .addSelect('r.verifiedAt', 'verifiedAt')
            .addSelect('s.id', 'supplierId')
            .addSelect('s.businessName', 'supplierName')
            .addSelect('s.identificationNumber', 'supplierIdentification')
            .addSelect('dt.id', 'documentTypeId')
            .addSelect('dt.code', 'documentTypeCode')
            .addSelect('dt.name', 'documentTypeName')
            .addSelect(`(SELECT COUNT(*) FROM receipt_lines x WHERE x.receipt_id = "r"."id")`, 'linesCount')
            // unitsCount suma solo líneas con inventario
            .addSelect(
                `(SELECT COALESCE(SUM(x.quantity), 0) FROM receipt_lines x WHERE x.receipt_id = "r"."id" AND x.affects_inventory)`,
                'unitsCount',
            )
            .addSelect(
                `EXISTS (SELECT 1 FROM receipt_attachments a WHERE a.receipt_id = "r"."id" AND a.kind = 'DOCUMENT')`,
                'hasDocument',
            )
            .addSelect('r.paymentStatus', 'paymentStatus')
            .addSelect('r.paidTotal', 'paidTotal')
            .orderBy(sortCol, sortDir)
            .addOrderBy('r.code', 'DESC') // desempate estable para la paginación
            .offset((page - 1) * limit)
            .limit(limit)
            .getRawMany();

        const receiptIds = rows.map((r) => r.id as string);
        const [linesByReceipt, documentByReceipt, usersById] = await Promise.all([
            this.loadListLines(receiptIds),
            this.loadListDocuments(receiptIds),
            this.loadUsers(rows.map((r) => r.createdById), companyId),
        ]);

        const lotRows: { receiptId: string; lineNo: number; lotCode: number }[] = receiptIds.length
            ? await this.dataSource.query(
                `SELECT rl.receipt_id AS "receiptId", rl.line_no AS "lineNo", l.code AS "lotCode"
                 FROM receipt_lines rl JOIN lots l ON l.id = rl.lot_id
                 WHERE rl.receipt_id = ANY($1::uuid[])`,
                [receiptIds],
            )
            : [];
        const lotByLine = new Map(lotRows.map((x) => [`${x.receiptId}:${x.lineNo}`, x.lotCode]));

        const includeFilters = query.includeFilters === true || query.includeFilters === 'true';
        return {
            items: rows.map((r) => ({
                id: r.id,
                code: Number(r.code),
                status: r.status,
                issueDate: r.issueDate,
                documentNumber: r.documentNumber ?? null,
                documentType: { id: r.documentTypeId, code: r.documentTypeCode, name: r.documentTypeName },
                supplier: { id: r.supplierId, name: r.supplierName, identification: r.supplierIdentification },
                subtotal: r.subtotal,
                discountTotal: r.discountTotal,
                taxTotal: r.taxTotal,
                total: r.total,
                linesCount: Number(r.linesCount),
                unitsCount: Number(r.unitsCount),
                hasDocument: r.hasDocument === true || r.hasDocument === 't',
                documents: documentByReceipt.get(r.id) ?? [],
                document: documentByReceipt.get(r.id)?.[0] ?? null,   // compat con el front actual
                products: (linesByReceipt.get(r.id) ?? []).map((p) => ({
                    ...p,
                    lotCode: lotByLine.get(`${r.id}:${p.lineNo}`) ?? null,
                })),
                createdAt: r.createdAt,
                createdById: r.createdById,
                createdBy: usersById.get(r.createdById) ?? null,
                verifiedAt: r.verifiedAt ?? null,
                paymentStatus: r.paymentStatus,
                paidTotal: r.paidTotal,
                balance: fromCents(toCents(r.total) - toCents(r.paidTotal)),
            })),
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
            ...(includeFilters ? { filters: await this.buildListFilters(companyId) } : {}),
        };
    }
    private async buildListFilters(companyId: string) {
        // Incluye tipos inactivos: ingresos viejos pueden usarlos y deben poder filtrarse
        const documentTypes = await this.dataSource.manager.find(ReceiptDocumentType, {
            where: { companyId },
            select: { id: true, code: true, name: true, status: true },
            order: { code: 'ASC' },
        });

        return {
            statuses: Object.values(ReceiptStatus).map((value) => ({ value, label: RECEIPT_STATUS_LABELS[value] })),
            paymentStatuses: Object.values(PaymentStatus).map((value) => ({ value, label: PAYMENT_STATUS_LABELS[value] })),
            documentTypes: documentTypes.map((d) => ({ id: d.id, code: d.code, name: d.name, active: d.status })),
            sortOptions: [
                { value: 'issueDate', label: 'Fecha de emisión' },
                { value: 'code', label: 'Código' },
                { value: 'total', label: 'Total' },
                { value: 'createdAt', label: 'Fecha de registro' },
            ],
        };
    }

    async getDetail(receiptId: string, companyId: string) {
        if (!UUID_RE.test(String(receiptId))) throw bad('El ingreso no es válido');
        const em = this.dataSource.manager;

        const r = await em.findOne(Receipt, {
            where: { id: receiptId, companyId },
            relations: { supplier: true, documentType: true, branch: true },
        });
        if (!r) throw new RpcException(new NotFoundException('El ingreso no existe'));

        const [lines, attachments, payments, history] = await Promise.all([
            em.find(ReceiptLine, {
                where: { receiptId },
                relations: { product: { productName: true } },
                order: { lineNo: 'ASC' },
            }),
            em.find(ReceiptAttachment, { where: { receiptId }, order: { sortOrder: 'ASC' } }),
            em.find(ReceiptPayment, { where: { receiptId, companyId }, order: { paidAt: 'ASC', createdAt: 'ASC' } }),
            this.audit.history(companyId, Receipt, receiptId, 1, 100),
        ]);

        const lotIds = lines.map((l) => l.lotId).filter((x): x is string => !!x);
        // CAMBIO: ignora las líneas sin producto
        const productIds = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];

        const [lots, balances, units, modelRows] = await Promise.all([
            lotIds.length ? em.find(Lot, { where: { id: In(lotIds), companyId } }) : Promise.resolve([] as Lot[]),
            lotIds.length ? em.find(StockBalance, { where: { lotId: In(lotIds) } }) : Promise.resolve([] as StockBalance[]),
            lotIds.length
                ? em.find(StockUnit, { where: { lotId: In(lotIds) }, order: { createdAt: 'ASC' }, take: MAX_DETAIL_UNITS + 1 })
                : Promise.resolve([] as StockUnit[]),
            productIds.length
                ? em.query(
                    `SELECT pm.product_id AS "productId", mo.models_id AS "modelId",
                mo.models_name AS "modelName", br.brands_name AS "brandName"
         FROM product_models pm
         JOIN models mo ON mo.models_id = pm.model_id
         JOIN brands br ON br.brands_id = mo.models_brands_id
         WHERE pm.product_id = ANY($1)
         ORDER BY br.brands_name, mo.models_name`,
                    [productIds],
                ) as Promise<Array<{ productId: string; modelId: number; modelName: string; brandName: string }>>
                : Promise.resolve([] as Array<{ productId: string; modelId: number; modelName: string; brandName: string }>),
        ]);

        const unitsTruncated = units.length > MAX_DETAIL_UNITS;
        const shownUnits = unitsTruncated ? units.slice(0, MAX_DETAIL_UNITS) : units;
        const serialRows = shownUnits.length
            ? await em.find(StockUnitSerial, { where: { unitId: In(shownUnits.map((u) => u.id)) }, order: { position: 'ASC' } })
            : [];

        // ───── Índices ─────
        const lotById = new Map(lots.map((l) => [l.id, l]));
        const balanceByLot = new Map<string, { onHand: number; reserved: number }>();
        for (const b of balances) {
            const cur = balanceByLot.get(b.lotId) ?? { onHand: 0, reserved: 0 };
            cur.onHand += b.onHand;
            cur.reserved += b.reserved;
            balanceByLot.set(b.lotId, cur);
        }
        const serialsByUnit = new Map<string, string[]>();
        for (const s of serialRows) {
            const list = serialsByUnit.get(s.unitId) ?? [];
            list.push(s.value);
            serialsByUnit.set(s.unitId, list);
        }
        const unitsByLot = new Map<string, Array<{ id: string; status: string; serials: string[] }>>();
        for (const u of shownUnits) {
            const list = unitsByLot.get(u.lotId) ?? [];
            list.push({ id: u.id, status: u.status, serials: serialsByUnit.get(u.id) ?? [u.serial] });
            unitsByLot.set(u.lotId, list);
        }
        const modelsByProduct = new Map<string, Array<{ id: number; name: string; brand: string }>>();
        for (const m of modelRows) {
            const list = modelsByProduct.get(m.productId) ?? [];
            list.push({ id: m.modelId, name: m.modelName, brand: m.brandName });
            modelsByProduct.set(m.productId, list);
        }

        // Adjuntos con URL firmada (se firma localmente, sin llamar a S3)
        const mapAttachment = async (a: ReceiptAttachment) => ({
            id: a.id,
            kind: a.kind,
            originalName: a.originalName,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            url: await this.s3.getPresignedUrl(a.fileKey), // válida 30 min
        });
        const documentAtts = attachments.filter((a) => a.kind === AttachmentKind.DOCUMENT);
        const documents = await Promise.all(documentAtts.map(mapAttachment));
        const photosByLine = new Map<string, Awaited<ReturnType<typeof mapAttachment>>[]>();
        await Promise.all(
            attachments
                .filter((a) => a.kind === AttachmentKind.PHOTO && a.receiptLineId)
                .map(async (a) => {
                    const mapped = await mapAttachment(a);
                    const list = photosByLine.get(a.receiptLineId!) ?? [];
                    list.push(mapped);
                    photosByLine.set(a.receiptLineId!, list);
                }),
        );

        const editStates = await this.stock.getLotEditStates(
            em,
            lines.filter((l) => l.lotId).map((l) => ({ lotId: l.lotId!, quantity: l.quantity })),
            r.branchId,
            false,
        );

        // ───── Líneas ─────
        const mappedLines = lines.map((l) => {
            const lot = l.lotId ? lotById.get(l.lotId) : undefined;
            const bal = l.lotId ? balanceByLot.get(l.lotId) : undefined;

            // Importes de la línea según el documento (informativos)
            const netU = BigInt(l.quantity) * toU(Number(l.unitCost)) - toU(Number(l.discount));
            const netC = roundDiv(netU, CENT_U);
            const taxC = roundDiv(netC * BigInt(Math.round(Number(l.purchaseTaxRate ?? 0) * 100)), 10_000n);

            return {
                id: l.id,
                lineNo: l.lineNo,
                affectsInventory: l.affectsInventory,
                description: l.description ?? null,
                // CAMBIO: puede ser null en líneas sin inventario
                product: l.product
                    ? {
                        id: l.product.id,
                        code: l.product.code,
                        sku: l.product.sku,
                        name: l.product.productName.name,
                        kind: l.product.kind,
                        trackingMode: l.product.trackingMode,
                        models: modelsByProduct.get(l.productId!) ?? [],
                    }
                    : null,
                quantity: l.quantity,
                // Lado compra (lo que dice el documento del proveedor)
                purchase: {
                    unitCost: l.unitCost,
                    discount: l.discount,
                    taxCode: l.purchaseTaxCode ?? null,
                    taxRate: l.purchaseTaxRate ?? null,
                    subtotal: fromCents(Number(netC)),   // sin impuesto, con descuento
                    taxAmount: fromCents(Number(taxC)),
                },
                // Configuración con la que nació el lote (null si no afecta inventario)
                lotConfig: l.affectsInventory
                    ? {
                        salePrice: l.salePrice,
                        warrantyDays: l.warrantyDays,
                        hasTax: l.hasTax,
                        priceIncludesTax: l.priceIncludesTax,
                        billableInSales: l.billableInSales,
                        billableInRepairOrders: l.billableInRepairOrders,
                    }
                    : null,
                lot: lot
                    ? {
                        id: lot.id,
                        code: lot.code,
                        netUnitCost: lot.unitCost,
                        quantityReceived: lot.quantityReceived,
                        onHand: bal?.onHand ?? 0,
                        reserved: bal?.reserved ?? 0,
                        available: (bal?.onHand ?? 0) - (bal?.reserved ?? 0),
                        consumed: lot.quantityReceived - (bal?.onHand ?? 0),
                    }
                    : null,
                canEdit: r.status === ReceiptStatus.REGISTERED
                    && (!l.lotId || !!editStates.get(l.lotId)?.intact),
                edit: !l.lotId
                    ? { frozen: false, reason: null }
                    : { frozen: !editStates.get(l.lotId)?.intact, reason: editStates.get(l.lotId)?.reason ?? null },
                units: unitsByLot.get(l.lotId ?? '') ?? [],   // vacío en productos por cantidad
                photos: photosByLine.get(l.id) ?? [],
            };
        });

        const balanceC = toCents(r.total) - toCents(r.paidTotal);

        return {
            id: r.id,
            code: r.code,
            status: r.status,
            source: r.source,
            // CAMBIO: datos del origen (clave de acceso / XML del SRI)
            accessKey: r.accessKey ?? null,
            authorizationNumber: r.authorizationNumber ?? null,
            authorizationDate: r.authorizationDate ?? null,
            hasSourceXml: !!r.xmlFileKey,
            issueDate: r.issueDate,
            documentNumber: r.documentNumber ?? null,
            notes: r.notes ?? null,
            branch: { id: r.branch.id, name: r.branch.name },
            documentType: {
                id: r.documentType.id, code: r.documentType.code, name: r.documentType.name,
                forcesBillableLot: r.documentType.forcesBillableLot,
            },
            supplier: {
                id: r.supplier.id,
                code: r.supplier.code,
                businessName: r.supplier.businessName,
                tradeName: r.supplier.tradeName ?? null,
                identificationType: r.supplier.identificationType,
                identificationNumber: r.supplier.identificationNumber,
                address: r.supplier.address,
                phone: r.supplier.phone ?? null,
                email: r.supplier.email ?? null,
            },
            totals: {
                subtotal: r.subtotal,
                discountTotal: r.discountTotal,
                taxTotal: r.taxTotal,
                total: r.total,
            },
            payment: {
                status: r.paymentStatus,
                paidTotal: r.paidTotal,
                balance: fromCents(balanceC),
                canRegisterPayment: r.status !== ReceiptStatus.VOIDED && balanceC > 0,
                items: await Promise.all(payments.map((p) => this.mapPayment(p))),
            },
            trace: {
                createdById: r.createdById,
                createdAt: r.createdAt,
                verifiedById: r.verifiedById ?? null,
                verifiedAt: r.verifiedAt ?? null,
                voidedById: r.voidedById ?? null,
                voidedAt: r.voidedAt ?? null,
                voidReason: r.voidReason ?? null,
            },
            updatedAt: r.updatedAt,
            canEdit: r.status === ReceiptStatus.REGISTERED,
            documents,
            document: documents[0] ?? null,   // compat
            lines: mappedLines,
            unitsTruncated,
            history: history.items.map((h) => ({
                id: h.id,
                action: h.action,
                userId: h.userId,
                changes: h.changes,
                createdAt: h.createdAt,
            })),
        };
    }




    // ───────────────────────── Edición de cabecera y adjuntos ─────────────────────────

    async updateHeader(
        receiptId: string,
        dto: { expectedUpdatedAt?: string; supplierId?: string; documentTypeId?: string; documentNumber?: string | null; issueDate?: string; notes?: string | null },
        companyId: string, userId: string,
    ) {
        if (!dto || typeof dto !== 'object') throw bad('Datos inválidos');
        const patch: Record<string, any> = {};

        if (dto.supplierId !== undefined) {
            if (!UUID_RE.test(String(dto.supplierId))) throw bad('El proveedor no es válido');
            patch.supplierId = dto.supplierId;
        }
        if (dto.documentTypeId !== undefined) {
            if (!UUID_RE.test(String(dto.documentTypeId))) throw bad('El tipo de documento no es válido');
            patch.documentTypeId = dto.documentTypeId;
        }
        if (dto.documentNumber !== undefined) {
            const n = dto.documentNumber?.trim() || null;
            if (n && n.length > 50) throw bad('El número de documento es demasiado largo');
            patch.documentNumber = n;
        }
        if (dto.issueDate !== undefined) {
            const d = String(dto.issueDate);
            if (!DATE_RE.test(d) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) throw bad('La fecha de emisión no es válida');
            if (d > new Date().toLocaleDateString('en-CA', { timeZone: BUSINESS_TZ })) throw bad('La fecha de emisión no puede ser futura');
            patch.issueDate = d;
        }
        if (dto.notes !== undefined) {
            const n = dto.notes?.trim() || null;
            if (n && n.length > 2000) throw bad('Las notas admiten máximo 2000 caracteres');
            patch.notes = n;
        }
        if (!Object.keys(patch).length) throw bad('No hay cambios');

        try {
            return await this.dataSource.transaction(async (em) => {
                const r = await this.lockEditable(em, receiptId, companyId, dto.expectedUpdatedAt);

                if (patch.supplierId && !(await em.exists(Supplier, { where: { id: patch.supplierId, companyId, status: true } }))) {
                    throw bad('El proveedor no existe o está inactivo');
                }
                if (patch.documentTypeId && patch.documentTypeId !== r.documentTypeId) {
                    const [nt, ot] = await Promise.all([
                        em.findOne(ReceiptDocumentType, { where: { id: patch.documentTypeId, companyId, status: true }, select: { id: true, forcesBillableLot: true } }),
                        em.findOne(ReceiptDocumentType, { where: { id: r.documentTypeId }, select: { id: true, forcesBillableLot: true } }),
                    ]);
                    if (!nt) throw bad('El tipo de documento no existe o está inactivo');
                    // forcesBillableLot decide las banderas de los lotes: cambiarlo dejaría lotes inconsistentes
                    if (nt.forcesBillableLot !== ot?.forcesBillableLot
                        && await em.exists(ReceiptLine, { where: { receiptId, affectsInventory: true } })) {
                        throw conflict('Ese tipo de documento factura distinto a los lotes ya creados; no se puede cambiar');
                    }
                }

                const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(patch)) {
                    const cur = (r as any)[k] ?? null;
                    if (cur !== v) { before[k] = cur; after[k] = v; }
                }
                if (!Object.keys(after).length) return this.summary(em, companyId, receiptId, false);

                await em.update(Receipt, { id: receiptId }, { ...patch, updatedAt: new Date() });
                await this.audit.log(em, { companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId, before, after });
                return this.summary(em, companyId, receiptId, false);
            });
        } catch (error: any) {
            if (error?.code === '23505' && String(error.constraint ?? '') === 'uq_receipts_supplier_document') {
                throw conflict('Ya existe un ingreso con ese número de documento para este proveedor y tipo de documento');
            }
            throw error;
        }
    }

    async addDocuments(receiptId: string, docs: FilePayload[], companyId: string, userId: string) {
        if (!docs?.length) throw bad('Adjunta al menos un documento');
        const uploaded = await this.uploadAttachments(companyId, receiptId, 0, { documents: docs });
        try {
            return await this.dataSource.transaction(async (em) => {
                await this.lockEditable(em, receiptId, companyId);   // serializa: el conteo es seguro
                const current = await em.count(ReceiptAttachment, { where: { receiptId, kind: AttachmentKind.DOCUMENT } });
                if (current + uploaded.length > MAX_DOCUMENTS) throw bad(`Máximo ${MAX_DOCUMENTS} documentos por ingreso`);
                const order = await em.count(ReceiptAttachment, { where: { receiptId } });
                await em.insert(ReceiptAttachment, uploaded.map((u, i) => ({
                    receiptId, companyId, kind: AttachmentKind.DOCUMENT, fileKey: u.key,
                    originalName: u.originalName, mimeType: u.mimeType, sizeBytes: u.size,
                    sortOrder: order + i, createdById: userId,
                })));
                await this.touch(em, receiptId);
                await this.audit.log(em, {
                    companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                    before: { documents: current }, after: { documents: current + uploaded.length },
                });
                return this.summary(em, companyId, receiptId, false);
            });
        } catch (e) {
            await this.cleanupUploads(uploaded);
            throw e;
        }
    }

    async removeDocument(receiptId: string, attachmentId: string, companyId: string, userId: string) {
        if (!UUID_RE.test(String(attachmentId))) throw bad('El documento no es válido');
        let oldKey: string | undefined;
        const result = await this.dataSource.transaction(async (em) => {
            await this.lockEditable(em, receiptId, companyId);
            const old = await em.findOne(ReceiptAttachment, {
                where: { id: attachmentId, receiptId, kind: AttachmentKind.DOCUMENT },
            });
            if (!old) throw new RpcException(new NotFoundException('El documento no existe'));
            oldKey = old.fileKey;
            await em.delete(ReceiptAttachment, { id: old.id });
            await this.touch(em, receiptId);
            await this.audit.log(em, {
                companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                before: { document: old.originalName }, after: { document: null },
            });
            return this.summary(em, companyId, receiptId, false);
        });
        await this.s3Cleanup(oldKey);
        return result;
    }

    async addLinePhotos(receiptId: string, lineId: string, photos: FilePayload[], companyId: string, userId: string) {
        if (!UUID_RE.test(String(lineId))) throw bad('La línea no es válida');
        if (!photos?.length) throw bad('Adjunta al menos una foto');
        const uploaded = await this.uploadAttachments(companyId, receiptId, 1, { photos: photos.map((p) => ({ ...p, lineIndex: 0 })) });
        try {
            return await this.dataSource.transaction(async (em) => {
                await this.lockEditable(em, receiptId, companyId);
                if (!(await em.exists(ReceiptLine, { where: { id: lineId, receiptId } }))) throw bad('La línea no pertenece a este ingreso');
                const current = await em.count(ReceiptAttachment, { where: { receiptId, receiptLineId: lineId, kind: AttachmentKind.PHOTO } });
                if (current + uploaded.length > MAX_PHOTOS_PER_LINE) throw bad(`Máximo ${MAX_PHOTOS_PER_LINE} fotos por producto`);
                const order = await em.count(ReceiptAttachment, { where: { receiptId } });
                await em.insert(ReceiptAttachment, uploaded.map((u, i) => ({
                    receiptId, companyId, kind: AttachmentKind.PHOTO, receiptLineId: lineId, fileKey: u.key,
                    originalName: u.originalName, mimeType: u.mimeType, sizeBytes: u.size, sortOrder: order + i, createdById: userId,
                })));
                await this.touch(em, receiptId);
                return this.summary(em, companyId, receiptId, false);
            });
        } catch (e) {
            await this.cleanupUploads(uploaded);
            throw e;
        }
    }

    async removeLinePhoto(receiptId: string, lineId: string, attachmentId: string, companyId: string, userId: string) {
        let key: string | undefined;
        const result = await this.dataSource.transaction(async (em) => {
            await this.lockEditable(em, receiptId, companyId);
            const a = await em.findOne(ReceiptAttachment, { where: { id: attachmentId, receiptId, receiptLineId: lineId, kind: AttachmentKind.PHOTO } });
            if (!a) throw new RpcException(new NotFoundException('La foto no existe'));
            key = a.fileKey;
            await em.delete(ReceiptAttachment, { id: a.id });
            await this.touch(em, receiptId);
            return this.summary(em, companyId, receiptId, false);
        });
        await this.s3Cleanup(key);
        return result;
    }

    // ───────────────────────── Edición de líneas ─────────────────────────

    async updateLine(receiptId: string, lineId: string, patchIn: LinePatchInput, companyId: string, userId: string) {
        if (!UUID_RE.test(String(lineId))) throw bad('La línea no es válida');
        const { expectedUpdatedAt, ...raw } = patchIn ?? {};
        const patch = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) as Omit<LinePatchInput, 'expectedUpdatedAt'>;
        if (!Object.keys(patch).length) throw bad('No hay cambios');

        let outboxIds: string[] = [];
        const result = await this.dataSource.transaction(async (em) => {
            const receipt = await this.lockEditable(em, receiptId, companyId, expectedUpdatedAt);
            const ex = await em.findOne(ReceiptLine, { where: { id: lineId, receiptId } });
            if (!ex) throw bad('La línea no pertenece a este ingreso');

            const docType = await em.findOneOrFail(ReceiptDocumentType, { where: { id: receipt.documentTypeId }, select: { id: true, forcesBillableLot: true } });
            const product = ex.productId
                ? await em.findOneOrFail(Product, { where: { id: ex.productId, companyId }, select: { id: true, trackingMode: true } })
                : null;
            const serial = product?.trackingMode === TrackingMode.SERIAL;

            // Seriales actuales (solo hacen falta si es serializado)
            let units: Array<{ serials: string[] }> | undefined;
            if (serial && ex.lotId) {
                const us = await em.find(StockUnit, { where: { lotId: ex.lotId }, order: { createdAt: 'ASC' } });
                const ss = us.length ? await em.find(StockUnitSerial, { where: { unitId: In(us.map((u) => u.id)) }, order: { position: 'ASC' } }) : [];
                units = us.map((u) => ({ serials: ss.filter((s) => s.unitId === u.id).map((s) => s.value) }));
            }

            const merged: CreateReceiptInput['lines'][number] = {
                productId: ex.productId ?? undefined, affectsInventory: ex.affectsInventory,
                description: ex.description ?? undefined,
                quantity: ex.quantity, unitCost: Number(ex.unitCost), discount: Number(ex.discount),
                purchaseTaxCode: ex.purchaseTaxCode ?? undefined,
                purchaseTaxRate: ex.purchaseTaxRate != null ? Number(ex.purchaseTaxRate) : undefined,
                salePrice: ex.salePrice != null ? Number(ex.salePrice) : undefined,
                warrantyDays: ex.warrantyDays, hasTax: ex.hasTax, priceIncludesTax: ex.priceIncludesTax,
                billableInSales: ex.billableInSales, billableInRepairOrders: ex.billableInRepairOrders,
                units, ...patch,
            };
            if (serial) merged.quantity = merged.units?.length ?? 0;

            const l = this.normalizeOneLine(receipt, merged);
            const netUnitCost = this.calcTotals([l]).netUnitCosts[0];

            const fields: any = {
                description: l.description ?? null,
                quantity: l.quantity,
                unitCost: l.unitCost.toFixed(6),
                discount: (l.discount ?? 0).toFixed(6),
                purchaseTaxCode: l.purchaseTaxCode ?? null,
                purchaseTaxRate: l.purchaseTaxRate?.toFixed(2) ?? null,
            };

            if (ex.lotId) {
                // Línea con inventario: solo si el lote está intacto
                const st = (await this.stock.getLotEditStates(em, [{ lotId: ex.lotId, quantity: ex.quantity }], receipt.branchId, true)).get(ex.lotId);
                if (!st?.intact) throw conflict(`${st?.reason ?? 'El lote ya tuvo cambios'}; la línea es inmutable`);

                const flags = this.billableFlags(docType, l);
                Object.assign(fields, {
                    salePrice: l.salePrice!.toFixed(2), warrantyDays: l.warrantyDays ?? 0,
                    hasTax: l.hasTax, priceIncludesTax: l.priceIncludesTax, ...flags,
                });
                await this.stock.updateInboundLot(em, {
                    companyId, userId, branchId: receipt.branchId, lotId: ex.lotId,
                    reference: { type: 'RECEIPT', id: receiptId },
                    line: {
                        lineRef: ex.id, productId: ex.productId!, trackingMode: product!.trackingMode,
                        quantity: l.quantity, unitCost: netUnitCost, salePrice: l.salePrice!, warrantyDays: l.warrantyDays ?? 0,
                        hasTax: !!l.hasTax, priceIncludesTax: !!l.priceIncludesTax, ...flags,
                        serialUnits: l.units?.map((u) => u.serials),
                    },
                });
                outboxIds = await this.installation.apply(em, companyId, userId, [{ productId: ex.productId!, installationPrice: l.installationPrice }]);
            }

            await em.update(ReceiptLine, { id: ex.id }, fields);

            if (ex.productId) await this.reservations.fulfil(em, companyId, receipt.branchId, [ex.productId]);

            const beforeTotals = { total: receipt.total };
            const after = await this.refreshTotals(em, receipt);
            await this.audit.log(em, {
                companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                before: { ...beforeTotals, [`Línea ${ex.lineNo}`]: `cant ${ex.quantity} · costo ${ex.unitCost} · desc ${ex.discount} · venta ${ex.salePrice ?? '—'}` },
                after: { total: after.total, [`Línea ${ex.lineNo}`]: `cant ${fields.quantity} · costo ${fields.unitCost} · desc ${fields.discount} · venta ${fields.salePrice ?? '—'}` },
            });
            return this.summary(em, companyId, receiptId, false);
        });
        void this.outbox.dispatchNow(outboxIds);
        return result;
    }

    async addLine(receiptId: string, dto: CreateReceiptInput['lines'][number] & { expectedUpdatedAt?: string }, companyId: string, userId: string) {
        const { expectedUpdatedAt, ...lineIn } = dto ?? ({} as any);
        let outboxIds: string[] = [];
        const result = await this.dataSource.transaction(async (em) => {
            const receipt = await this.lockEditable(em, receiptId, companyId, expectedUpdatedAt);
            const l = this.normalizeOneLine(receipt, lineIn);

            const [{ max, count }] = await em.query(
                'SELECT COALESCE(MAX(line_no), 0) AS max, COUNT(*)::int AS count FROM receipt_lines WHERE receipt_id = $1', [receiptId]);
            if (count >= MAX_LINES) throw bad(`Un ingreso admite hasta ${MAX_LINES} líneas`);

            const id = randomUUID();
            const netUnitCost = this.calcTotals([l]).netUnitCosts[0];
            const row: any = {
                id, receiptId, lineNo: Number(max) + 1, affectsInventory: l.affectsInventory !== false,
                description: l.description, productId: l.productId, quantity: l.quantity,
                unitCost: l.unitCost.toFixed(6), discount: (l.discount ?? 0).toFixed(6),
                purchaseTaxCode: l.purchaseTaxCode, purchaseTaxRate: l.purchaseTaxRate?.toFixed(2),
                supplierCode: l.supplierCode, supplierDescription: l.supplierDescription,
                supplierQuantity: l.supplierQuantity?.toFixed(6), warrantyDays: 0,
                hasTax: false, priceIncludesTax: false, billableInSales: false, billableInRepairOrders: false,
            };

            if (l.affectsInventory !== false) {
                const docType = await em.findOneOrFail(ReceiptDocumentType, { where: { id: receipt.documentTypeId }, select: { id: true, forcesBillableLot: true } });
                const p = await em.findOne(Product, {
                    where: { id: l.productId!, companyId, status: true },
                    select: { id: true, kind: true, trackingMode: true, hasTax: true, priceIncludesTax: true, billableInSales: true, billableInRepairOrders: true },
                });
                if (!p) throw bad('El producto no existe o está inactivo');
                if (p.kind === ProductKind.DEVICE && p.trackingMode !== TrackingMode.SERIAL) throw bad('Un equipo debe ser serializado');

                const flags = this.billableFlags(docType, {
                    billableInSales: l.billableInSales ?? p.billableInSales,
                    billableInRepairOrders: l.billableInRepairOrders ?? (p.billableInRepairOrders && (docType.forcesBillableLot || (l.billableInSales ?? p.billableInSales))),
                });
                const hasTax = l.hasTax ?? p.hasTax, priceIncludesTax = l.priceIncludesTax ?? p.priceIncludesTax;
                const qty = p.trackingMode === TrackingMode.SERIAL ? (l.units?.length ?? 0) : l.quantity;

                const [lot] = await this.stock.registerInbound(em, {
                    companyId, userId, branchId: receipt.branchId, originType: LotOriginType.RECEIPT,
                    reference: { type: 'RECEIPT', id: receiptId },
                    lines: [{
                        lineRef: id, productId: l.productId!, trackingMode: p.trackingMode, quantity: qty,
                        unitCost: netUnitCost, salePrice: l.salePrice!, warrantyDays: l.warrantyDays!,
                        hasTax, priceIncludesTax, ...flags, serialUnits: l.units?.map((u) => u.serials),
                    }],
                });
                Object.assign(row, {
                    quantity: qty, salePrice: l.salePrice!.toFixed(2), warrantyDays: l.warrantyDays!,
                    hasTax, priceIncludesTax, ...flags, lotId: lot.lotId,
                });
            }

            const codeIds = await this.learnSupplierCodes(em, companyId, receipt.supplierId, userId, [{ line: l }]);
            if (l.supplierCode) row.supplierProductCodeId = codeIds.get(l.supplierCode);
            await em.insert(ReceiptLine, row);

            if (l.productId) await this.reservations.fulfil(em, companyId, receipt.branchId, [l.productId]);

            outboxIds = await this.installation.apply(em, companyId, userId, [l]);
            const after = await this.refreshTotals(em, receipt);
            await this.audit.log(em, {
                companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                before: { total: receipt.total, linesCount: count }, after: { total: after.total, linesCount: count + 1 },
            });
            return this.summary(em, companyId, receiptId, false);
        });
        void this.outbox.dispatchNow(outboxIds);
        return result;
    }

    async removeLine(receiptId: string, lineId: string, companyId: string, userId: string) {
        if (!UUID_RE.test(String(lineId))) throw bad('La línea no es válida');
        const keys: string[] = [];
        const result = await this.dataSource.transaction(async (em) => {
            const receipt = await this.lockEditable(em, receiptId, companyId);
            const lines = await em.find(ReceiptLine, { where: { receiptId }, order: { lineNo: 'ASC' } });
            const ex = lines.find((x) => x.id === lineId);
            if (!ex) throw bad('La línea no pertenece a este ingreso');
            if (lines.length === 1) throw bad('El ingreso debe tener al menos una línea');

            if (ex.lotId) {
                const st = (await this.stock.getLotEditStates(em, [{ lotId: ex.lotId, quantity: ex.quantity }], receipt.branchId, true)).get(ex.lotId);
                if (!st?.intact) throw conflict(`${st?.reason ?? 'El lote ya tuvo cambios'}; no se puede quitar la línea`);
            }

            const atts = await em.find(ReceiptAttachment, { where: { receiptId, receiptLineId: lineId } });
            keys.push(...atts.map((a) => a.fileKey));
            if (atts.length) await em.delete(ReceiptAttachment, { receiptId, receiptLineId: lineId });
            if (ex.lotId) await this.stock.removeInboundLots(em, companyId, [ex.lotId]);
            await em.delete(ReceiptLine, { id: lineId });

            // Renumera sin chocar con el índice único (receipt_id, line_no)
            await em.query('UPDATE receipt_lines SET line_no = line_no + 1000 WHERE receipt_id = $1', [receiptId]);
            await em.query(
                `UPDATE receipt_lines r SET line_no = s.rn
             FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY line_no) AS rn FROM receipt_lines WHERE receipt_id = $1) s
             WHERE r.id = s.id`, [receiptId]);

            const after = await this.refreshTotals(em, receipt);   // falla si el total queda bajo lo pagado
            await this.audit.log(em, {
                companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId,
                before: { total: receipt.total, linesCount: lines.length }, after: { total: after.total, linesCount: lines.length - 1 },
            });
            return this.summary(em, companyId, receiptId, false);
        });
        await Promise.all(keys.map((k) => this.s3.deleteObject(k)));
        return result;
    }

    /** Consulta el SRI y guarda el XML en S3. Nunca falla: sin XML, el ingreso se guarda igual. */
    private async fetchSourceXml(accessKey: string, companyId: string, receiptId: string) {
        const parsed = parseAccessKey(accessKey);
        if (!parsed.ok) return null;
        try {
            const auth = await this.sri.fetchAuthorization(accessKey, parsed.value.environment);
            if (auth.state !== 'AUTHORIZED' || !auth.xml) return null;
            const key = await this.s3.uploadBuffer(
                Buffer.from(auth.xml, 'utf8'), `${accessKey}.xml`, 'application/xml',
                `receipts/${companyId}/${receiptId}/`,
            );
            const date = auth.authorizationDate ? new Date(auth.authorizationDate) : undefined;
            return {
                key,
                authorizationNumber: auth.authorizationNumber ?? undefined,
                authorizationDate: date && !Number.isNaN(date.getTime()) ? date : undefined,
            };
        } catch (error: any) {
            if (!(error instanceof SriUnavailableError)) {
                this.logger.warn(`No se guardó el XML de ${accessKey}: ${error?.message}`);
            }
            return null;
        }
    }

    /** Aprende productos y marca los códigos sin inventario. Si un código cambia de destino, audita el cambio. */
    private async learnSupplierCodes(
        em: EntityManager, companyId: string, supplierId: string, userId: string,
        prepared: Array<{ line: CreateReceiptInput['lines'][number] }>,
    ): Promise<Map<string, string>> {
        type Target = { productId?: string; nonInv: boolean; description?: string; qty: number; supplierQty: number };
        const byCode = new Map<string, Target>();
        prepared.forEach(({ line }, i) => {
            const code = line.supplierCode;
            if (!code) return;
            const nonInv = line.affectsInventory === false;
            const prev = byCode.get(code);
            if (prev && (prev.nonInv !== nonInv || prev.productId !== line.productId)) {
                throw new RpcException(
                    new BadRequestException(
                        `Línea ${i + 1}: el código ${code} del proveedor ya se usó con otro destino en este ingreso`,
                    ),
                );
            }
            byCode.set(code, {
                productId: nonInv ? undefined : line.productId,
                nonInv,
                description: line.supplierDescription ?? line.description ?? prev?.description,
                qty: (prev?.qty ?? 0) + line.quantity,
                supplierQty: (prev?.supplierQty ?? 0) + (line.supplierQuantity ?? 0),
            });
        });
        if (!byCode.size) return new Map();
        // Auditoría: qué códigos ya existían y cambian de destino
        const existing = await em.find(SupplierProductCode, {
            where: { companyId, supplierId, code: In([...byCode.keys()]) },
        });
        for (const e of existing) {
            const t = byCode.get(e.code)!;
            if ((e.productId ?? null) !== (t.productId ?? null) || e.isNonInventory !== t.nonInv) {
                await this.audit.log(em, {
                    companyId, entity: SupplierProductCode, entityId: e.id, action: AuditAction.UPDATED, userId,
                    before: { productId: e.productId ?? null, isNonInventory: e.isNonInventory },
                    after: { productId: t.productId ?? null, isNonInventory: t.nonInv },
                });
            }
        }
        const now = new Date();
        const rows = [...byCode].map(([code, v]) => {
            const f = !v.nonInv && v.supplierQty > 0
                ? Math.round((v.qty / v.supplierQty) * 10_000) / 10_000
                : 0;
            return {
                id: randomUUID(), companyId, supplierId, code, description: v.description,
                productId: v.productId, isNonInventory: v.nonInv,
                unitFactor: f > 0 && f <= 99_999_999 ? f.toFixed(4) : undefined,
                lastUsedAt: now, updatedAt: now, createdById: userId,
            };
        });
        const withFactor = rows.filter((r) => r.unitFactor);
        const withoutFactor = rows.filter((r) => !r.unitFactor).map(({ unitFactor, ...r }) => r);
        const ids = new Map<string, string>();
        const upsert = async (values: any[], cols: string[]) => {
            if (!values.length) return;
            const res = await em.createQueryBuilder().insert().into(SupplierProductCode).values(values)
                .orUpdate(cols, ['company_id', 'supplier_id', 'code']).returning(['id', 'code']).execute();
            for (const r of res.raw as Array<{ id: string; code: string }>) ids.set(r.code, r.id);
        };
        const base = ['product_id', 'is_non_inventory', 'description', 'last_used_at', 'updated_at'];
        await upsert(withFactor, [...base, 'unit_factor']);
        await upsert(withoutFactor, base); // no toca un factor ya aprendido
        return ids;
    }
    private assertLabelRequest(req: ReceiptLabelRequest | undefined, lines: Array<{ affectsInventory?: boolean }>) {
        if (!req) return;
        const seen = new Set<number>();
        req.items.forEach((it, i) => {
            const label = `Etiqueta ${i + 1}`;
            if (it.lineIndex >= lines.length) throw bad(`${label}: la línea no existe`);
            if (lines[it.lineIndex].affectsInventory === false) throw bad(`${label}: la línea no maneja inventario`);
            if (seen.has(it.lineIndex)) throw bad(`${label}: la línea está repetida`);
            seen.add(it.lineIndex);
        });
    }

    /** Imprime tras el commit. NUNCA lanza: el ingreso ya está guardado. */
    private async printAfterCreate(companyId: string, receiptId: string, req?: ReceiptLabelRequest) {
        if (!req) return null;
        try {
            const lines = await this.dataSource.manager.find(ReceiptLine, {
                where: { receiptId },
                select: { lineNo: true, lotId: true },
            });
            const lotByNo = new Map(lines.map((l) => [l.lineNo, l.lotId] as [number, string | undefined]));
            const items = req.items.map((it) => ({ lotId: lotByNo.get(it.lineIndex + 1), cant: it.cant }));
            if (items.some((i) => !i.lotId)) throw new Error('Línea sin lote');

            const res = await this.labels.print({ printer: req.printer, items }, companyId);
            return {
                ok: res.ok,
                printer: res.printer,
                items: res.items.map((r, i) => ({ lineIndex: req.items[i].lineIndex, ...r })),
            };
        } catch (e: any) {
            this.logger.warn(`Impresión tras ingreso ${receiptId}: ${e?.message}`);   // (verificar que exista this.logger)
            return {
                ok: false,
                printer: req.printer,
                items: [],
                message: 'El ingreso se guardó, pero no se pudo imprimir. Reimprime desde la lista.',
            };
        }
    }
    private calcTotals(lines: Array<{ quantity: number; unitCost: number; discount?: number; purchaseTaxRate?: number }>) {
        let grossC = 0n, discTotC = 0n;
        const baseByRate = new Map<bigint, bigint>();
        const netUnitCosts: string[] = [];

        lines.forEach((l, i) => {
            const grossU = BigInt(l.quantity) * toU(l.unitCost);
            const discU = toU(l.discount ?? 0);
            if (discU > grossU) throw bad(`Línea ${i + 1}: el descuento no puede superar el subtotal de la línea`);
            const netU = grossU - discU;
            const rateBp = BigInt(Math.round((l.purchaseTaxRate ?? 0) * 100));
            const netC = roundDiv(netU, CENT_U);
            const lineDiscC = roundDiv(discU, CENT_U);
            grossC += netC + lineDiscC;
            discTotC += lineDiscC;
            baseByRate.set(rateBp, (baseByRate.get(rateBp) ?? 0n) + netC);
            netUnitCosts.push((Number(netU) / l.quantity / U).toFixed(4));
        });

        let taxBig = 0n;
        for (const [rateBp, base] of baseByRate) taxBig += roundDiv(base * rateBp, 10_000n);
        const subC = Number(grossC), discC = Number(discTotC), taxC = Number(taxBig);
        return { subC, discC, taxC, totalC: subC - discC + taxC, netUnitCosts };
    }

    /** Una línea congelada no admite ningún cambio en lo que dice el lote/documento */
    private assertFrozenUnchanged(ex: ReceiptLine, l: CreateReceiptInput['lines'][number], label: string, reason?: string) {
        const diffs =
            Number(ex.unitCost) !== l.unitCost ||
            Number(ex.discount) !== (l.discount ?? 0) ||
            ex.quantity !== l.quantity ||
            Number(ex.purchaseTaxRate ?? 0) !== (l.purchaseTaxRate ?? 0) ||
            (ex.purchaseTaxCode ?? '') !== (l.purchaseTaxCode ?? '') ||
            Number(ex.salePrice ?? 0) !== (l.salePrice ?? 0) ||
            ex.warrantyDays !== (l.warrantyDays ?? 0) ||
            (l.hasTax !== undefined && l.hasTax !== ex.hasTax) ||
            (l.priceIncludesTax !== undefined && l.priceIncludesTax !== ex.priceIncludesTax) ||
            (l.billableInSales !== undefined && l.billableInSales !== ex.billableInSales) ||
            (l.billableInRepairOrders !== undefined && l.billableInRepairOrders !== ex.billableInRepairOrders);
        if (diffs) throw conflict(`${label}: ${reason ?? 'el lote ya tuvo cambios'}; no se puede modificar`);
    }
    async update(receiptId: string, dto: UpdateReceiptInput, companyId: string, userId: string) {
        if (!UUID_RE.test(String(receiptId))) throw bad('El ingreso no es válido');
        if (!dto || !Array.isArray(dto.lines)) throw bad('Datos del ingreso inválidos');
        const expected = new Date(dto.expectedUpdatedAt).getTime();
        if (Number.isNaN(expected)) throw bad('expectedUpdatedAt no es válido');

        const lineIds = dto.lines.map((l) => l.id);
        const keptIds = lineIds.filter((x): x is string => !!x);
        const removedIds = dto.removedLineIds ?? [];
        for (const id of [...keptIds, ...removedIds]) if (!UUID_RE.test(String(id))) throw bad('Una línea no es válida');
        if (new Set(keptIds).size !== keptIds.length) throw bad('Hay líneas repetidas');

        // Reutiliza la normalización de create; accessKey y pagos no se editan aquí
        const input = this.normalizeInput({
            ...dto, clientRequestId: randomUUID(), payments: undefined, accessKey: undefined,
        } as unknown as CreateReceiptInput);

        const photoKeys: string[] = [];
        let outboxIds: string[] = [];

        try {
            const result = await this.dataSource.transaction(async (em) => {
                const receipt = await em.findOne(Receipt, {
                    where: { id: receiptId, companyId },
                    lock: { mode: 'pessimistic_write' },
                });
                if (!receipt) throw new RpcException(new NotFoundException('El ingreso no existe'));
                if (receipt.status !== ReceiptStatus.REGISTERED) throw conflict('Solo se puede editar un ingreso en estado Registrado');
                if (receipt.updatedAt.getTime() !== expected) {
                    throw conflict('El ingreso cambió mientras lo editabas (por ejemplo, se registró un pago). Recárgalo e intenta de nuevo.');
                }
                const branchId = receipt.branchId;

                // ───── Líneas actuales y cobertura ─────
                const existing = await em.find(ReceiptLine, { where: { receiptId }, order: { lineNo: 'ASC' } });
                const byId = new Map(existing.map((e) => [e.id, e]));
                for (const id of keptIds) if (!byId.has(id)) throw bad('Una línea no pertenece a este ingreso');
                for (const id of removedIds) {
                    if (!byId.has(id)) throw bad('Una línea a quitar no pertenece a este ingreso');
                    if (keptIds.includes(id)) throw bad('Una línea no puede ir a la vez en lines y removedLineIds');
                }
                for (const e of existing) {
                    if (!keptIds.includes(e.id) && !removedIds.includes(e.id)) {
                        throw conflict('El ingreso tiene líneas que no vienen en la solicitud. Recárgalo e intenta de nuevo.');
                    }
                }

                // ───── Estado de los lotes (bloquea lotes y saldos) ─────
                const withLot = existing.filter((e) => e.lotId);
                const states = await this.stock.getLotEditStates(
                    em, withLot.map((e) => ({ lotId: e.lotId!, quantity: e.quantity })), branchId, true,
                );

                // ───── Referencias ─────
                const supplierOk = await em.exists(Supplier, { where: { id: input.supplierId, companyId, status: true } });
                if (!supplierOk) throw bad('El proveedor no existe o está inactivo');
                const docType = await em.findOne(ReceiptDocumentType, {
                    where: { id: input.documentTypeId, companyId, status: true },
                    select: { id: true, forcesBillableLot: true },
                });
                if (!docType) throw bad('El tipo de documento no existe o está inactivo');

                const productIds = [...new Set(input.lines.filter((l) => l.affectsInventory !== false).map((l) => l.productId!))];
                const products = productIds.length
                    ? await em.find(Product, {
                        where: { id: In(productIds), companyId, status: true },
                        select: { id: true, kind: true, trackingMode: true, hasTax: true, priceIncludesTax: true, billableInSales: true, billableInRepairOrders: true },
                    })
                    : [];
                if (products.length !== productIds.length) throw bad('Alguno de los productos no existe o está inactivo');
                const productById = new Map(products.map((p) => [p.id, p]));

                // ───── Plan: qué pasa con cada línea ─────
                type Plan = { i: number; l: (typeof input.lines)[number]; kind: 'new' | 'update'; ex?: ReceiptLine; frozen: boolean; newId: string };
                const toRemove: ReceiptLine[] = removedIds.map((id) => byId.get(id)!);

                const plan: Plan[] = input.lines.map((l, i) => {
                    const id = lineIds[i];
                    if (!id) return { i, l, kind: 'new', frozen: false, newId: randomUUID() };
                    const ex = byId.get(id)!;
                    const sameKind = ex.affectsInventory === (l.affectsInventory !== false)
                        && (ex.productId ?? null) === (l.productId ?? null);
                    if (!sameKind) {                         // cambió el producto o el tipo: quitar + agregar
                        toRemove.push(ex);
                        return { i, l, kind: 'new', frozen: false, newId: randomUUID() };
                    }
                    const st = ex.lotId ? states.get(ex.lotId) : undefined;
                    const frozen = !!ex.lotId && !st?.intact;
                    if (frozen) this.assertFrozenUnchanged(ex, l, `Línea ${i + 1}`, st?.reason);
                    return { i, l, kind: 'update', ex, frozen, newId: ex.id };
                });

                for (const ex of toRemove) {
                    if (!ex.lotId) continue;
                    const st = states.get(ex.lotId);
                    if (!st?.intact) throw conflict(`Línea ${ex.lineNo}: ${st?.reason ?? 'ya tuvo cambios de stock'}; no se puede quitar`);
                }

                // ───── Cálculo (manda el servidor) ─────
                const { subC, discC, taxC, totalC, netUnitCosts } = this.calcTotals(input.lines);
                const paidC = toCents(receipt.paidTotal);
                if (totalC < paidC) {
                    throw conflict(`El nuevo total (${fromCents(totalC)}) es menor a lo ya pagado (${fromCents(paidC)})`);
                }

                // Banderas por línea (solo líneas con inventario que no están congeladas)
                const flags = new Map<number, { hasTax: boolean; priceIncludesTax: boolean; billableInSales: boolean; billableInRepairOrders: boolean }>();
                for (const p of plan) {
                    if (p.frozen || p.l.affectsInventory === false) continue;
                    const product = productById.get(p.l.productId!)!;
                    const ex = p.ex;
                    const sales = docType.forcesBillableLot ? true : (p.l.billableInSales ?? ex?.billableInSales ?? product.billableInSales);
                    const repair = p.l.billableInRepairOrders ?? ex?.billableInRepairOrders ?? (product.billableInRepairOrders && sales);
                    if (repair && !sales) throw bad(`Línea ${p.i + 1}: facturable en órdenes exige facturable en ventas`);
                    if (product.kind === ProductKind.DEVICE && product.trackingMode !== TrackingMode.SERIAL) {
                        throw bad(`Línea ${p.i + 1}: un equipo debe ser serializado`);
                    }
                    flags.set(p.i, {
                        hasTax: p.l.hasTax ?? ex?.hasTax ?? product.hasTax,
                        priceIncludesTax: p.l.priceIncludesTax ?? ex?.priceIncludesTax ?? product.priceIncludesTax,
                        billableInSales: sales,
                        billableInRepairOrders: repair,
                    });
                }
                const inboundLine = (p: Plan) => {
                    const product = productById.get(p.l.productId!)!;
                    const f = flags.get(p.i)!;
                    return {
                        lineRef: p.newId,
                        productId: p.l.productId!,
                        trackingMode: product.trackingMode,
                        quantity: p.l.quantity,
                        unitCost: netUnitCosts[p.i],
                        salePrice: p.l.salePrice!,
                        warrantyDays: p.l.warrantyDays!,
                        ...f,
                        serialUnits: p.l.units?.map((u) => u.serials),
                    };
                };

                // ───── 1. Quitar líneas (y sus lotes, fotos y adjuntos) ─────
                if (toRemove.length) {
                    const rmIds = toRemove.map((r) => r.id);
                    const atts = await em.find(ReceiptAttachment, { where: { receiptId, receiptLineId: In(rmIds) } });
                    photoKeys.push(...atts.map((a) => a.fileKey));
                    if (atts.length) await em.delete(ReceiptAttachment, { receiptId, receiptLineId: In(rmIds) });
                    await this.stock.removeInboundLots(em, companyId, toRemove.map((r) => r.lotId).filter((x): x is string => !!x));
                    await em.delete(ReceiptLine, { id: In(rmIds) });
                }

                // Libera los line_no para reordenar sin chocar con el índice único
                await em.query('UPDATE receipt_lines SET line_no = line_no + 1000 WHERE receipt_id = $1', [receiptId]);

                // ───── 2. Stock: editar lotes intactos y crear los nuevos ─────
                for (const p of plan) {
                    if (p.kind !== 'update' || p.frozen || !p.ex?.lotId) continue;
                    await this.stock.updateInboundLot(em, {
                        companyId, userId, branchId, lotId: p.ex.lotId,
                        reference: { type: 'RECEIPT', id: receiptId },
                        line: inboundLine(p),
                    });
                }
                const newInventory = plan.filter((p) => p.kind === 'new' && p.l.affectsInventory !== false);
                const lots = newInventory.length
                    ? await this.stock.registerInbound(em, {
                        companyId, userId, branchId,
                        originType: LotOriginType.RECEIPT,
                        reference: { type: 'RECEIPT', id: receiptId },
                        lines: newInventory.map(inboundLine),
                    })
                    : [];
                const lotByLine = new Map(lots.map((l) => [l.lineRef, l.lotId]));

                // ───── 3. Códigos del proveedor ─────
                const supplierCodeIds = await this.learnSupplierCodes(
                    em, companyId, input.supplierId, userId, plan.map((p) => ({ line: p.l })),
                );

                // ───── 4. Filas de línea ─────
                for (const p of plan) {
                    const lineNo = p.i + 1;
                    if (p.frozen) { await em.update(ReceiptLine, { id: p.newId }, { lineNo }); continue; }
                    const l = p.l;
                    const f = flags.get(p.i);
                    const fields: any = {
                        lineNo,
                        affectsInventory: l.affectsInventory !== false,
                        description: l.description ?? null,
                        productId: l.productId ?? null,
                        quantity: l.quantity,
                        unitCost: l.unitCost.toFixed(6),
                        discount: (l.discount ?? 0).toFixed(6),
                        purchaseTaxCode: l.purchaseTaxCode ?? null,
                        purchaseTaxRate: l.purchaseTaxRate?.toFixed(2) ?? null,
                        salePrice: l.salePrice?.toFixed(2) ?? null,
                        warrantyDays: l.warrantyDays ?? 0,
                        hasTax: f?.hasTax ?? false,
                        priceIncludesTax: f?.priceIncludesTax ?? false,
                        billableInSales: f?.billableInSales ?? false,
                        billableInRepairOrders: f?.billableInRepairOrders ?? false,
                        supplierCode: l.supplierCode ?? null,
                        supplierDescription: l.supplierDescription ?? null,
                        supplierQuantity: l.supplierQuantity?.toFixed(6) ?? null,
                        supplierProductCodeId: l.supplierCode ? supplierCodeIds.get(l.supplierCode) ?? null : null,
                    };
                    if (p.kind === 'new') {
                        await em.insert(ReceiptLine, { ...fields, id: p.newId, receiptId, lotId: lotByLine.get(p.newId) });
                    } else {
                        await em.update(ReceiptLine, { id: p.newId }, fields);
                    }
                }

                // ───── 5. Cabecera ─────
                await this.reservations.fulfil(em, companyId, branchId, productIds);
                const before = {
                    supplierId: receipt.supplierId, documentTypeId: receipt.documentTypeId,
                    documentNumber: receipt.documentNumber ?? null, issueDate: receipt.issueDate, notes: receipt.notes ?? null,
                    subtotal: receipt.subtotal, discountTotal: receipt.discountTotal, taxTotal: receipt.taxTotal,
                    total: receipt.total, paymentStatus: receipt.paymentStatus, linesCount: existing.length,
                };
                const after = {
                    supplierId: input.supplierId, documentTypeId: input.documentTypeId,
                    documentNumber: input.documentNumber ?? null, issueDate: input.issueDate, notes: input.notes ?? null,
                    subtotal: fromCents(subC), discountTotal: fromCents(discC), taxTotal: fromCents(taxC),
                    total: fromCents(totalC), paymentStatus: derivePaymentStatus(paidC, totalC), linesCount: plan.length,
                };
                await em.update(Receipt, { id: receiptId }, {
                    supplierId: after.supplierId,
                    documentTypeId: after.documentTypeId,
                    documentNumber: (after.documentNumber ?? null) as any,
                    issueDate: after.issueDate,
                    notes: (after.notes ?? null) as any,
                    subtotal: after.subtotal, discountTotal: after.discountTotal,
                    taxTotal: after.taxTotal, total: after.total,
                    paymentStatus: after.paymentStatus,
                });

                // Precio de instalación (producto): las líneas congeladas no lo tocan
                outboxIds = await this.installation.apply(
                    em, companyId, userId,
                    plan.map((p) => (p.frozen ? { ...p.l, installationPrice: undefined } : p.l)),
                );

                await this.audit.log(em, {
                    companyId, entity: Receipt, entityId: receiptId, action: AuditAction.UPDATED, userId, before, after,
                });

                return this.summary(em, companyId, receiptId, false);
            });

            await Promise.all(photoKeys.map((k) => this.s3.deleteObject(k)));
            void this.outbox.dispatchNow(outboxIds);
            return result;
        } catch (error: any) {
            if (error?.code === '23505') {
                const c = String(error.constraint ?? '');
                if (c === 'uq_receipts_supplier_document') {
                    throw conflict('Ya existe un ingreso con ese número de documento para este proveedor y tipo de documento');
                }
                throw conflict('Conflicto al guardar los cambios, intenta de nuevo');
            }
            throw error;
        }
    }

    /** Nombres de los usuarios que registraron los ingresos (una sola consulta por página). */
    private async loadUsers(userIds: Array<string | null | undefined>, companyId: string) {
        const out = new Map<string, { id: string; name: string; username: string }>();
        const ids = [...new Set(userIds.filter((x): x is string => !!x))];
        if (!ids.length) return out;

        const users = await this.dataSource.manager.find(UserEmployeeCache, {
            where: { id: In(ids), company: { id: companyId } },
            select: { id: true, username: true, first_name: true, last_name: true },
        });
        for (const u of users) {
            out.set(u.id, {
                id: u.id,
                name: `${u.first_name} ${u.last_name}`.trim() || u.username,
                username: u.username,
            });
        }
        return out;
    }


    async listBySupplier(
        supplierId: string,
        query: { page?: number; limit?: number; pending?: string },
        companyId: string,
    ) {
        if (!UUID_RE.test(String(supplierId))) throw bad('El proveedor no es válido');

        const page = Math.max(Math.trunc(Number(query.page)) || 1, 1);
        const limit = Math.min(Math.max(Math.trunc(Number(query.limit)) || 10, 1), MAX_PAGE_SIZE);

        // El proveedor debe existir y ser de la empresa
        const exists = await this.dataSource.getRepository(Supplier).countBy({ id: supplierId, companyId });
        if (!exists) throw new RpcException(new NotFoundException('Proveedor no encontrado'));

        const qb = this.dataSource
            .createQueryBuilder(Receipt, 'r')
            .innerJoin('r.documentType', 'dt')
            .where('r.companyId = :companyId', { companyId })
            .andWhere('r.supplierId = :supplierId', { supplierId });

        const onlyPending = query.pending === 'true';
        if (onlyPending) {
            qb.andWhere('r.status <> :voided', { voided: ReceiptStatus.VOIDED })
                .andWhere('r.total > r.paidTotal');
        }

        const total = await qb.getCount();

        const rows = await qb
            .select('r.id', 'id')
            .addSelect('r.code', 'code')
            .addSelect('r.status', 'status')
            .addSelect('r.issueDate', 'issueDate')
            .addSelect('r.documentNumber', 'documentNumber')
            .addSelect('r.total', 'total')
            .addSelect('r.paymentStatus', 'paymentStatus')
            .addSelect('r.paidTotal', 'paidTotal')
            .addSelect('r.createdById', 'createdById')
            .addSelect('dt.id', 'documentTypeId')
            .addSelect('dt.code', 'documentTypeCode')
            .addSelect('dt.name', 'documentTypeName')
            .orderBy('r.issueDate', onlyPending ? 'ASC' : 'DESC')
            .addOrderBy('r.code', onlyPending ? 'ASC' : 'DESC')
            .offset((page - 1) * limit)
            .limit(limit)
            .getRawMany();

        const receiptIds = rows.map((r) => r.id as string);
        const [linesByReceipt, documentByReceipt, usersById] = await Promise.all([
            this.loadListLines(receiptIds),
            this.loadListDocuments(receiptIds),
            this.loadUsers(rows.map((r) => r.createdById), companyId),
        ]);

        const lots: { receiptId: string; lineNo: number; lotCode: number }[] = receiptIds.length
            ? await this.dataSource.query(
                `SELECT rl.receipt_id AS "receiptId", rl.line_no AS "lineNo", l.code AS "lotCode"
                 FROM receipt_lines rl JOIN lots l ON l.id = rl.lot_id
                 WHERE rl.receipt_id = ANY($1::uuid[])`,
                [receiptIds],
            )
            : [];
        const lotByLine = new Map(lots.map((x) => [`${x.receiptId}:${x.lineNo}`, x.lotCode]));

        return {
            items: rows.map((r) => ({
                id: r.id,
                code: Number(r.code),
                status: r.status,
                issueDate: r.issueDate,
                documentNumber: r.documentNumber ?? null,
                documentType: { id: r.documentTypeId, code: r.documentTypeCode, name: r.documentTypeName },
                total: r.total,
                paymentStatus: r.paymentStatus,
                paidTotal: r.paidTotal,
                balance: fromCents(toCents(r.total) - toCents(r.paidTotal)),
                documents: documentByReceipt.get(r.id) ?? [],
                products: (linesByReceipt.get(r.id) ?? []).map((p) => ({
                    ...p,
                    lotCode: lotByLine.get(`${r.id}:${p.lineNo}`) ?? null,
                })),
                createdBy: usersById.get(r.createdById) ?? null,
            })),
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        };
    }
}