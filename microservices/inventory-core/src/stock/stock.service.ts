import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { TrackingMode } from '../products/enums/product.enums';
import { Product } from '../products/entities/product.entity';
import { Lot } from './entities/lot.entity';
import { StockBalance } from './entities/stock-balance.entity';
import { StockUnit } from './entities/stock-unit.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { LotOriginType, MovementType, UnitStatus } from './enums/stock.enums';
import { StockUnitSerial } from './entities/stock-unit-serial.entity';
import { OutboxService } from '../outbox/services/outbox.service';
import { buildLotSnapshots } from './events/lot-snapshot';
import { LOT_EVENTS, LOT_TOPICS } from '../outbox/constants/outbox-topics';

const MAX_SERIAL_LENGTH = 100;
/** Evita superar el límite de parámetros de Postgres en inserciones masivas. */
const INSERT_CHUNK = 1000;
const MAX_SERIALS_PER_UNIT = 4;

export interface InboundLineInput {
    /** Id de la línea de origen (p. ej. la línea del ingreso). Se guarda como lot.originId. */
    lineRef: string;
    productId: string;
    trackingMode: TrackingMode;
    quantity: number;
    /** Costo unitario SIN impuesto. */
    unitCost: number | string;
    salePrice: number | string;
    warrantyDays: number;
    hasTax: boolean;
    priceIncludesTax: boolean;
    billableInSales: boolean;
    billableInRepairOrders: boolean;
    /**
   * Solo para productos SERIAL: un elemento por equipo físico (= quantity),
   * con todos sus IMEI/seriales. Ej.: [['35111111111111', '35222222222222'], ['35333333333333']].
   * Debe ir vacío si el producto es por cantidad.
   */
    serialUnits?: string[][];
}

export interface RegisterInboundInput {
    companyId: string;
    userId: string;
    /** Sucursal destino (hoy, la principal; la resuelve quien llama). */
    branchId: string;
    originType: LotOriginType;
    /** Por defecto RECEIPT_IN. */
    movementType?: MovementType;
    /** Documento que origina el movimiento (p. ej. { type: 'RECEIPT', id }). */
    reference?: { type: string; id: string };
    lines: InboundLineInput[];
}

export interface OutboundLineInput {
    /** Id de la línea del documento que origina la salida (se devuelve en el resultado). */
    lineRef: string;
    lotId: string;
    quantity: number;
    /** Solo productos SERIAL: las unidades (stock_units.id) que salen. Debe haber `quantity`. */
    unitIds?: string[];
}

export interface RegisterOutboundInput {
    companyId: string;
    userId: string;
    branchId: string;
    /** REPAIR_CONSUMPTION (con orden) o INTERNAL_OUT (sin orden). */
    movementType: MovementType;
    reference?: { type: string; id: string };
    lines: OutboundLineInput[];
}

/** Snapshot del lote al momento de la salida (el documento lo guarda tal cual). */
export interface OutboundLineResult {
    lineRef: string;
    lotId: string;
    lotCode: number;
    productId: string;
    quantity: number;
    unitCost: string;
    salePrice: string;
    billableInSales: boolean;
    billableInRepairOrders: boolean;
}

export interface ReturnLineInput {
    lineRef: string;
    lotId: string;
    quantity: number;
    unitIds?: string[];
}

export interface RegisterReturnInput {
    companyId: string;
    userId: string;
    /** La misma sucursal de la que salió. */
    branchId: string;
    reference?: { type: string; id: string };
    lines: ReturnLineInput[];
}

export interface TransferLineInput {
    lineRef: string;
    lotId: string;
    quantity: number;
    /** Solo productos SERIAL: unidades que viajan. Debe haber `quantity`. */
    unitIds?: string[];
}

export interface RegisterTransferInput {
    companyId: string;
    userId: string;
    originBranchId: string;
    destinationBranchId: string;
    reference?: { type: string; id: string };
    lines: TransferLineInput[];
}

export interface TransferLineResult {
    lineRef: string;
    lotId: string;
    lotCode: number;
    productId: string;
    quantity: number;
}

export interface CreatedLot {
    lineRef: string;
    lotId: string;
    code: number;
    productId: string;
}

export interface ProductAvailability {
    productId: string;
    onHand: number;
    reserved: number;
    available: number;
    /** Disponible en lotes que se pueden vender con factura. */
    availableBillableInSales: number;
    /** Disponible en lotes facturables en órdenes de reparación. */
    availableBillableInRepairOrders: number;
}

const bad = (msg: string) => new RpcException(new BadRequestException(msg));

const chunk = <T>(arr: T[], size = INSERT_CHUNK): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
};

const normSerial = (s: string) => String(s ?? '').trim().toUpperCase();

/**
 * Única puerta de entrada al inventario. Otros módulos (ingresos, ventas, órdenes, transferencias)
 * NO escriben directo en lotes, saldos, unidades ni movimientos: llaman a este servicio.
 */
@Injectable()
export class StockService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly outbox: OutboxService,
    ) { }

    // ───────────────────────── Entrada de mercadería ─────────────────────────

    /**
     * Registra la entrada de una o varias líneas: crea un lote por línea, su saldo en la sucursal,
     * las unidades serializadas y los movimientos de kardex.
     *
     * DEBE llamarse dentro de la transacción de quien confirma (por eso recibe el EntityManager).
     * Precondición: quien llama ya verificó que los productos existen, son de la empresa y están activos.
     */
    async registerInbound(em: EntityManager, input: RegisterInboundInput): Promise<CreatedLot[]> {
        const { companyId, userId, branchId, originType, lines } = input;
        if (!lines.length) throw bad('No hay líneas para ingresar');

        // 1. Validar todo antes de escribir nada
        const unitsByLine = this.validateInboundLines(lines);
        await this.assertSerialsAreFree(em, companyId, lines, unitsByLine);

        // 2. Correlativo de lotes por producto (dentro de cada empresa).
        // El bloqueo sigue siendo por empresa: simple y sin riesgo de deadlock
        // cuando un ingreso trae varios productos.
        await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`lots_code:${companyId}`]);
        const productIds = [...new Set(lines.map((l) => l.productId))];
        const rows = await em
            .createQueryBuilder(Lot, 'l')
            .select('l.productId', 'productId')
            .addSelect('MAX(l.code)', 'max')
            .where('l.companyId = :companyId', { companyId })
            .andWhere('l.productId IN (:...productIds)', { productIds })
            .groupBy('l.productId')
            .getRawMany<{ productId: string; max: string | number }>();
        const lastCode = new Map<string, number>(
            rows.map((r) => [r.productId.toLowerCase(), Number(r.max)]),
        );

        // 3. Lotes
        const created: CreatedLot[] = lines.map((line) => {
            const key = line.productId.toLowerCase();
            const code = (lastCode.get(key) ?? 0) + 1;
            lastCode.set(key, code); // dos líneas del mismo producto => consecutivos
            return { lineRef: line.lineRef, lotId: randomUUID(), code, productId: line.productId };
        });

        await em.insert(
            Lot,
            lines.map((line, i) => ({
                id: created[i].lotId,
                companyId,
                productId: line.productId,
                code: created[i].code,
                originType,
                originId: line.lineRef,
                quantityReceived: line.quantity,
                unitCost: Number(line.unitCost).toFixed(6),
                salePrice: Number(line.salePrice).toFixed(2),
                warrantyDays: line.warrantyDays,
                hasTax: line.hasTax,
                priceIncludesTax: line.priceIncludesTax,
                billableInSales: line.billableInSales,
                billableInRepairOrders: line.billableInRepairOrders,
                createdById: userId,
            })),
        );

        // 4. Saldos
        await em.insert(
            StockBalance,
            lines.map((line, i) => ({
                lotId: created[i].lotId,
                branchId,
                companyId,
                productId: line.productId,
                onHand: line.quantity,
                reserved: 0,
            })),
        );

        // 5. Unidades serializadas y movimientos
        const ctx = {
            companyId,
            userId,
            branchId,
            movementType: input.movementType ?? MovementType.RECEIPT_IN,
            reference: input.reference,
        };
        for (let i = 0; i < lines.length; i++) {
            await this.insertUnitsAndMovements(em, ctx, lines[i], created[i].lotId, unitsByLine.get(lines[i].lineRef));
        }

        // Un LOT_UPSERTED por lote, en la misma transacción. El poller del outbox lo despacha tras el commit.
        const snaps = await buildLotSnapshots(em, created.map((c) => c.lotId));
        await this.outbox.enqueue(em, snaps.map((s) => ({
            companyId: s.companyId,
            topic: LOT_TOPICS.UPSERTED,
            eventType: LOT_EVENTS.UPSERTED,
            key: s.id,
            payload: s as unknown as Record<string, unknown>,
        })));
        return created;
    }

    /**
     * Valida cada línea y devuelve, por línea, los equipos con sus seriales ya normalizados.
     * Resultado: lineRef -> [ [imei1, imei2], [imei1], ... ]  (vacío para productos por cantidad).
     */
    private validateInboundLines(lines: InboundLineInput[]): Map<string, string[][]> {
        const unitsByLine = new Map<string, string[][]>();
        const seenByProduct = new Map<string, Set<string>>();
        const lineRefs = new Set<string>();

        lines.forEach((line, idx) => {
            const label = `Línea ${idx + 1}`;

            // Identificación de la línea
            if (!line.lineRef || lineRefs.has(line.lineRef)) {
                throw bad(`${label}: referencia de línea inválida o repetida`);
            }
            lineRefs.add(line.lineRef);

            // Números
            if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
                throw bad(`${label}: la cantidad debe ser un entero mayor a 0`);
            }
            const cost = Number(line.unitCost);
            const price = Number(line.salePrice);
            if (!Number.isFinite(cost) || cost < 0) throw bad(`${label}: el costo debe ser mayor o igual a 0`);
            if (!Number.isFinite(price) || price < 0) throw bad(`${label}: el precio de venta debe ser mayor o igual a 0`);
            if (!Number.isInteger(line.warrantyDays) || line.warrantyDays < 0) {
                throw bad(`${label}: la garantía debe ser un entero mayor o igual a 0`);
            }

            // Regla de facturación
            if (line.billableInRepairOrders && !line.billableInSales) {
                throw bad(`${label}: facturable en órdenes exige facturable en ventas`);
            }

            // Seriales: cada elemento es un equipo físico con sus identificadores, normalizados
            const units = (line.serialUnits ?? []).map((u) => (Array.isArray(u) ? u.map(normSerial) : []));

            if (line.trackingMode === TrackingMode.SERIAL) {
                if (units.length !== line.quantity) {
                    throw bad(`${label}: se esperaban ${line.quantity} equipos con sus seriales y llegaron ${units.length}`);
                }

                const seen = seenByProduct.get(line.productId) ?? new Set<string>();

                units.forEach((serials, n) => {
                    if (serials.length < 1 || serials.length > MAX_SERIALS_PER_UNIT) {
                        throw bad(`${label}, equipo ${n + 1}: debe tener entre 1 y ${MAX_SERIALS_PER_UNIT} IMEI/seriales`);
                    }
                    for (const s of serials) {
                        if (!s || s.length > MAX_SERIAL_LENGTH) {
                            throw bad(`${label}, equipo ${n + 1}: hay seriales vacíos o de más de ${MAX_SERIAL_LENGTH} caracteres`);
                        }
                        // También atrapa IMEI 1 = IMEI 2 dentro del mismo equipo
                        if (seen.has(s)) {
                            throw bad(`${label}, equipo ${n + 1}: el IMEI/serial ${s} está repetido en el ingreso`);
                        }
                        seen.add(s);
                    }
                });

                seenByProduct.set(line.productId, seen);
            } else if (units.length) {
                throw bad(`${label}: un producto por cantidad no lleva seriales`);
            }

            unitsByLine.set(line.lineRef, units);
        });

        return unitsByLine;
    }

    /** Verifica contra la base que ningún serial exista ya para ese producto. */
    private async assertSerialsAreFree(
        em: EntityManager,
        companyId: string,
        lines: InboundLineInput[],
        unitsByLine: Map<string, string[][]>,
    ) {
        const wanted = new Set<string>(); // `${productId}|${serial}`
        const values = new Set<string>();
        for (const line of lines) {
            if (line.trackingMode !== TrackingMode.SERIAL) continue;
            for (const serials of unitsByLine.get(line.lineRef)!) {
                for (const s of serials) { wanted.add(`${line.productId}|${s}`); values.add(s); }
            }
        }
        if (!wanted.size) return;

        const list = [...values];
        const inSerials = await em.find(StockUnitSerial, {
            where: { companyId, value: In(list) }, select: { productId: true, value: true },
        });
        const inUnits = await em.find(StockUnit, {
            where: { companyId, serial: In(list) }, select: { productId: true, serial: true },
        });

        const clashes = [
            ...inSerials.map((r) => ({ productId: r.productId, serial: r.value })),
            ...inUnits.map((u) => ({ productId: u.productId, serial: u.serial })),
        ].filter((x) => wanted.has(`${x.productId}|${x.serial}`)).map((x) => x.serial);

        if (clashes.length) {
            const unique = [...new Set(clashes)];
            throw new RpcException(
                new ConflictException(`Ya existen en el inventario los seriales: ${unique.slice(0, 5).join(', ')}${unique.length > 5 ? '…' : ''}`),
            );
        }
    }

    // ───────────────────────── Salidas y retornos manuales ─────────────────────────

    /**
     * Saca stock de lotes concretos: descuenta saldos, marca las unidades serializadas como ISSUED
     * y deja el kardex (una fila por lote; una por unidad en serializados).
     *
     * DEBE llamarse dentro de la transacción de quien confirma. Bloquea saldos y unidades
     * (FOR UPDATE, en orden estable para evitar deadlocks). Nunca deja stock negativo.
     */
    async registerOutbound(em: EntityManager, input: RegisterOutboundInput): Promise<OutboundLineResult[]> {
        const { companyId, userId, branchId, movementType, lines } = input;
        if (!lines.length) throw bad('No hay líneas para sacar');

        const lotIds = this.validateMoveLines(lines);
        const lotInfo = await this.loadLotsForMove(em, companyId, lotIds);
        const balances = await this.lockBalances(em, lotIds, branchId);
        const unitById = await this.lockUnits(em, companyId, lines.flatMap((l) => l.unitIds ?? []));

        const results: OutboundLineResult[] = [];
        const movements: Array<Partial<StockMovement>> = [];
        const issuedUnitIds: string[] = [];

        lines.forEach((line, i) => {
            const label = `Línea ${i + 1}`;
            const { lot, trackingMode } = lotInfo.get(line.lotId)!;
            const balance = balances.get(line.lotId);
            const available = balance ? balance.onHand - balance.reserved : 0;

            if (line.quantity > available) {
                throw bad(`${label}: el lote #${lot.code} solo tiene ${available} disponible(s) en la sucursal`);
            }

            const ids = line.unitIds ?? [];
            if (trackingMode === TrackingMode.SERIAL) {
                if (ids.length !== line.quantity) {
                    throw bad(`${label}: elige las ${line.quantity} unidades (IMEI/serial) que salen`);
                }
                for (const id of ids) {
                    const u = unitById.get(id);
                    if (!u || u.lotId !== lot.id || u.branchId !== branchId) {
                        throw bad(`${label}: alguna unidad no pertenece al lote #${lot.code} en esta sucursal`);
                    }
                    if (u.status !== UnitStatus.AVAILABLE) {
                        throw bad(`${label}: la unidad ${u.serial} no está disponible (estado ${u.status})`);
                    }
                }
            } else if (ids.length) {
                throw bad(`${label}: un producto por cantidad no lleva unidades`);
            }

            const base = {
                companyId,
                branchId,
                productId: lot.productId,
                lotId: lot.id,
                type: movementType,
                unitCost: lot.unitCost,
                referenceType: input.reference?.type,
                referenceId: input.reference?.id,
                createdById: userId,
            };
            if (trackingMode === TrackingMode.SERIAL) {
                for (const unitId of ids) movements.push({ ...base, unitId, quantity: -1 });
                issuedUnitIds.push(...ids);
            } else {
                movements.push({ ...base, quantity: -line.quantity });
            }

            results.push({
                lineRef: line.lineRef,
                lotId: lot.id,
                lotCode: lot.code,
                productId: lot.productId,
                quantity: line.quantity,
                unitCost: lot.unitCost,
                salePrice: lot.salePrice,
                billableInSales: lot.billableInSales,
                billableInRepairOrders: lot.billableInRepairOrders,
            });
        });

        // Escrituras (después de validar todo)
        for (const line of lines) {
            await em
                .createQueryBuilder()
                .update(StockBalance)
                .set({ onHand: () => `on_hand - ${line.quantity}` }) // quantity ya validada como entero
                .where('lot_id = :lotId AND branch_id = :branchId', { lotId: line.lotId, branchId })
                .execute();
        }
        for (const part of chunk(issuedUnitIds)) {
            await em.update(StockUnit, { id: In(part) }, { status: UnitStatus.ISSUED });
        }
        for (const part of chunk(movements)) await em.insert(StockMovement, part);

        return results;
    }

    /**
     * Regresa stock al MISMO lote y sucursal de donde salió (conserva el costo).
     * Las unidades serializadas deben estar ISSUED y vuelven a AVAILABLE (misma unidad, no se crea otra).
     * Quien llama valida que lo retornado no supere lo que salió.
     */
    async registerReturn(em: EntityManager, input: RegisterReturnInput): Promise<void> {
        const { companyId, userId, branchId, lines } = input;
        if (!lines.length) throw bad('No hay líneas para retornar');

        const lotIds = this.validateMoveLines(lines);
        const lotInfo = await this.loadLotsForMove(em, companyId, lotIds);
        const balances = await this.lockBalances(em, lotIds, branchId);
        const unitById = await this.lockUnits(em, companyId, lines.flatMap((l) => l.unitIds ?? []));

        const movements: Array<Partial<StockMovement>> = [];
        const returnedUnitIds: string[] = [];

        lines.forEach((line, i) => {
            const label = `Línea ${i + 1}`;
            const { lot, trackingMode } = lotInfo.get(line.lotId)!;
            if (!balances.has(line.lotId)) throw bad(`${label}: el lote #${lot.code} no tiene saldo en la sucursal`);

            const ids = line.unitIds ?? [];
            if (trackingMode === TrackingMode.SERIAL) {
                if (ids.length !== line.quantity) {
                    throw bad(`${label}: elige las ${line.quantity} unidades (IMEI/serial) que regresan`);
                }
                for (const id of ids) {
                    const u = unitById.get(id);
                    if (!u || u.lotId !== lot.id || u.branchId !== branchId) {
                        throw bad(`${label}: alguna unidad no pertenece al lote #${lot.code}`);
                    }
                    if (u.status !== UnitStatus.ISSUED) {
                        throw bad(`${label}: la unidad ${u.serial} no está fuera de bodega (estado ${u.status})`);
                    }
                }
            } else if (ids.length) {
                throw bad(`${label}: un producto por cantidad no lleva unidades`);
            }

            const base = {
                companyId,
                branchId,
                productId: lot.productId,
                lotId: lot.id,
                type: MovementType.RETURN_IN,
                unitCost: lot.unitCost,
                referenceType: input.reference?.type,
                referenceId: input.reference?.id,
                createdById: userId,
            };
            if (trackingMode === TrackingMode.SERIAL) {
                for (const unitId of ids) movements.push({ ...base, unitId, quantity: 1 });
                returnedUnitIds.push(...ids);
            } else {
                movements.push({ ...base, quantity: line.quantity });
            }
        });

        for (const line of lines) {
            await em
                .createQueryBuilder()
                .update(StockBalance)
                .set({ onHand: () => `on_hand + ${line.quantity}` })
                .where('lot_id = :lotId AND branch_id = :branchId', { lotId: line.lotId, branchId })
                .execute();
        }
        for (const part of chunk(returnedUnitIds)) {
            await em.update(StockUnit, { id: In(part) }, { status: UnitStatus.AVAILABLE });
        }
        for (const part of chunk(movements)) await em.insert(StockMovement, part);
    }

    /**
     * Mueve stock de una sucursal a otra: mismo lote y mismas unidades.
     * DEBE llamarse dentro de la transacción de quien confirma.
     * Precondición: quien llama ya validó que ambas sucursales son de la empresa y están activas.
     */
    async registerTransfer(em: EntityManager, input: RegisterTransferInput): Promise<TransferLineResult[]> {
        const { companyId, userId, originBranchId, destinationBranchId, lines } = input;
        if (!lines.length) throw bad('No hay líneas para transferir');
        if (originBranchId === destinationBranchId) throw bad('La sucursal destino debe ser distinta a la de origen');

        const lotIds = this.validateMoveLines(lines);
        const lotInfo = await this.loadLotsForMove(em, companyId, lotIds);

        // El lote puede no tener todavía saldo en el destino: se crea en 0 (si ya existe, no se toca)
        await em
            .createQueryBuilder()
            .insert()
            .into(StockBalance)
            .values([...lotIds].sort().map((lotId) => ({
                lotId,
                branchId: destinationBranchId,
                companyId,
                productId: lotInfo.get(lotId)!.lot.productId,
                onHand: 0,
                reserved: 0,
            })))
            .orIgnore()
            .execute();

        // Bloqueo de origen y destino en orden estable (lote, sucursal): evita deadlocks A→B / B→A
        const rows = await em
            .createQueryBuilder(StockBalance, 'b')
            .setLock('pessimistic_write')
            .where('b.lotId IN (:...lotIds)', { lotIds })
            .andWhere('b.branchId IN (:...branchIds)', { branchIds: [originBranchId, destinationBranchId] })
            .orderBy('b.lotId', 'ASC')
            .addOrderBy('b.branchId', 'ASC')
            .getMany();
        const originBalances = new Map(
            rows.filter((b) => b.branchId === originBranchId).map((b) => [b.lotId, b] as [string, StockBalance]),
        );
        const unitById = await this.lockUnits(em, companyId, lines.flatMap((l) => l.unitIds ?? []));

        const results: TransferLineResult[] = [];
        const movements: Array<Partial<StockMovement>> = [];
        const movedUnitIds: string[] = [];

        lines.forEach((line, i) => {
            const label = `Línea ${i + 1}`;
            const { lot, trackingMode } = lotInfo.get(line.lotId)!;
            const balance = originBalances.get(line.lotId);
            const available = balance ? balance.onHand - balance.reserved : 0;

            if (line.quantity > available) {
                throw bad(`${label}: el lote #${lot.code} solo tiene ${available} disponible(s) en la sucursal de origen`);
            }

            const ids = line.unitIds ?? [];
            if (trackingMode === TrackingMode.SERIAL) {
                if (ids.length !== line.quantity) {
                    throw bad(`${label}: elige las ${line.quantity} unidades (IMEI/serial) que se transfieren`);
                }
                for (const id of ids) {
                    const u = unitById.get(id);
                    if (!u || u.lotId !== lot.id || u.branchId !== originBranchId) {
                        throw bad(`${label}: alguna unidad no pertenece al lote #${lot.code} en la sucursal de origen`);
                    }
                    if (u.status !== UnitStatus.AVAILABLE) {
                        throw bad(`${label}: la unidad ${u.serial} no está disponible (estado ${u.status})`);
                    }
                }
            } else if (ids.length) {
                throw bad(`${label}: un producto por cantidad no lleva unidades`);
            }

            const base = {
                companyId,
                productId: lot.productId,
                lotId: lot.id,
                unitCost: lot.unitCost,
                referenceType: input.reference?.type,
                referenceId: input.reference?.id,
                createdById: userId,
            };
            const out = { ...base, branchId: originBranchId, type: MovementType.TRANSFER_OUT };
            const into = { ...base, branchId: destinationBranchId, type: MovementType.TRANSFER_IN };

            if (trackingMode === TrackingMode.SERIAL) {
                for (const unitId of ids) {
                    movements.push({ ...out, unitId, quantity: -1 }, { ...into, unitId, quantity: 1 });
                }
                movedUnitIds.push(...ids);
            } else {
                movements.push({ ...out, quantity: -line.quantity }, { ...into, quantity: line.quantity });
            }

            results.push({
                lineRef: line.lineRef,
                lotId: lot.id,
                lotCode: lot.code,
                productId: lot.productId,
                quantity: line.quantity,
            });
        });

        // Escrituras (después de validar todo)
        for (const line of lines) {
            for (const [branchId, sign] of [[originBranchId, '-'], [destinationBranchId, '+']]) {
                await em
                    .createQueryBuilder()
                    .update(StockBalance)
                    .set({ onHand: () => `on_hand ${sign} ${line.quantity}` }) // quantity ya validada como entero
                    .where('lot_id = :lotId AND branch_id = :branchId', { lotId: line.lotId, branchId })
                    .execute();
            }
        }
        for (const part of chunk(movedUnitIds)) {
            await em.update(StockUnit, { id: In(part) }, { branchId: destinationBranchId });
        }
        for (const part of chunk(movements)) await em.insert(StockMovement, part);

        return results;
    }

    /** Valida forma de las líneas y devuelve los lotes (sin repetir). */
    private validateMoveLines(lines: Array<{ lineRef: string; lotId: string; quantity: number; unitIds?: string[] }>): string[] {
        const refs = new Set<string>();
        const lotIds = new Set<string>();
        lines.forEach((line, i) => {
            const label = `Línea ${i + 1}`;
            if (!line.lineRef || refs.has(line.lineRef)) throw bad(`${label}: referencia de línea inválida o repetida`);
            refs.add(line.lineRef);
            if (!line.lotId) throw bad(`${label}: falta el lote`);
            if (lotIds.has(line.lotId)) throw bad(`${label}: el lote ya está en otra línea; suma las cantidades en una sola`);
            lotIds.add(line.lotId);
            if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
                throw bad(`${label}: la cantidad debe ser un entero mayor a 0`);
            }
            const ids = line.unitIds ?? [];
            if (new Set(ids).size !== ids.length) throw bad(`${label}: hay unidades repetidas`);
        });
        return [...lotIds];
    }

    private async loadLotsForMove(em: EntityManager, companyId: string, lotIds: string[]) {
        const lots = await em.find(Lot, { where: { id: In(lotIds), companyId } });
        if (lots.length !== lotIds.length) throw bad('Alguno de los lotes no existe');

        const productIds = [...new Set(lots.map((l) => l.productId))];
        const products = await em.find(Product, {
            where: { id: In(productIds), companyId },
            select: { id: true, trackingMode: true },
        });
        const trackingByProduct = new Map(products.map((p) => [p.id, p.trackingMode] as [string, TrackingMode]));

        return new Map(
            lots.map((lot) => [
                lot.id,
                { lot, trackingMode: trackingByProduct.get(lot.productId) ?? TrackingMode.QUANTITY },
            ] as [string, { lot: Lot; trackingMode: TrackingMode }]),
        );
    }

    /** FOR UPDATE ordenado por lote: dos salidas concurrentes no se cruzan en deadlock. */
    private async lockBalances(em: EntityManager, lotIds: string[], branchId: string) {
        const rows = await em
            .createQueryBuilder(StockBalance, 'b')
            .setLock('pessimistic_write')
            .where('b.lotId IN (:...lotIds)', { lotIds })
            .andWhere('b.branchId = :branchId', { branchId })
            .orderBy('b.lotId', 'ASC')
            .getMany();
        return new Map(rows.map((b) => [b.lotId, b] as [string, StockBalance]));
    }

    private async lockUnits(em: EntityManager, companyId: string, unitIds: string[]) {
        if (!unitIds.length) return new Map<string, StockUnit>();
        const rows = await em
            .createQueryBuilder(StockUnit, 'u')
            .setLock('pessimistic_write')
            .where('u.id IN (:...unitIds)', { unitIds })
            .andWhere('u.companyId = :companyId', { companyId })
            .orderBy('u.id', 'ASC')
            .getMany();
        return new Map(rows.map((u) => [u.id, u] as [string, StockUnit]));
    }

    // ───────────────────────── Consultas ─────────────────────────

    /**
     * Disponibilidad por producto, separando lo que se puede vender con factura.
     * El stock "disponible" total puede ser mayor que lo facturable: la pantalla de ventas
     * debe mostrar ambos.
     */
    async availability(companyId: string, productIds: string[], branchId?: string): Promise<ProductAvailability[]> {
        const ids = [...new Set(productIds)];
        if (!ids.length) return [];

        const qb = this.dataSource
            .createQueryBuilder(StockBalance, 'b')
            .innerJoin(Lot, 'l', 'l.id = b.lot_id')
            .select('b.product_id', 'productId')
            .addSelect('COALESCE(SUM(b.on_hand), 0)', 'onHand')
            .addSelect('COALESCE(SUM(b.reserved), 0)', 'reserved')
            .addSelect('COALESCE(SUM(b.on_hand - b.reserved), 0)', 'available')
            .addSelect('COALESCE(SUM(CASE WHEN l.billable_in_sales THEN b.on_hand - b.reserved ELSE 0 END), 0)', 'availableBillableInSales')
            .addSelect('COALESCE(SUM(CASE WHEN l.billable_in_repair_orders THEN b.on_hand - b.reserved ELSE 0 END), 0)', 'availableBillableInRepairOrders')
            .where('b.company_id = :companyId', { companyId })
            .andWhere('b.product_id IN (:...ids)', { ids })
            .groupBy('b.product_id');

        if (branchId) qb.andWhere('b.branch_id = :branchId', { branchId });

        const rows = await qb.getRawMany();
        const byProduct = new Map(rows.map((r) => [r.productId as string, r]));

        // Productos sin saldo también se devuelven, en cero
        return ids.map((productId) => {
            const r = byProduct.get(productId);
            return {
                productId,
                onHand: Number(r?.onHand ?? 0),
                reserved: Number(r?.reserved ?? 0),
                available: Number(r?.available ?? 0),
                availableBillableInSales: Number(r?.availableBillableInSales ?? 0),
                availableBillableInRepairOrders: Number(r?.availableBillableInRepairOrders ?? 0),
            };
        });
    }

    /**
     * Lotes de un producto con existencias, para que el vendedor elija
     * (o para resolver el lote que trae el código QR). Más antiguos primero.
     */
    async listLotsWithStock(
        companyId: string,
        productId: string,
        branchId?: string,
        filters: { billableInRepairOrders?: boolean; billableInSales?: boolean } = {},
    ) {
        const qb = this.dataSource
            .createQueryBuilder(StockBalance, 'b')
            .innerJoin(Lot, 'l', 'l.id = b.lot_id')
            .select('l.id', 'lotId')
            .addSelect('l.code', 'code')
            .addSelect('b.branch_id', 'branchId')
            .addSelect('b.on_hand', 'onHand')
            .addSelect('b.reserved', 'reserved')
            .addSelect('b.on_hand - b.reserved', 'available')
            .addSelect('l.sale_price', 'salePrice')
            .addSelect('l.warranty_days', 'warrantyDays')
            .addSelect('l.has_tax', 'hasTax')
            .addSelect('l.price_includes_tax', 'priceIncludesTax')
            .addSelect('l.billable_in_sales', 'billableInSales')
            .addSelect('l.billable_in_repair_orders', 'billableInRepairOrders')
            .addSelect('l.created_at', 'createdAt')
            .where('b.company_id = :companyId', { companyId })
            .andWhere('b.product_id = :productId', { productId })
            .andWhere('b.on_hand > 0')
            .orderBy('l.created_at', 'ASC')
            .addOrderBy('l.code', 'ASC');

        if (branchId) qb.andWhere('b.branch_id = :branchId', { branchId });

        if (filters.billableInRepairOrders !== undefined) {
            qb.andWhere('l.billable_in_repair_orders = :billableInRepairOrders', {
                billableInRepairOrders: filters.billableInRepairOrders,
            });
        }
        if (filters.billableInSales !== undefined) {
            qb.andWhere('l.billable_in_sales = :billableInSales', {
                billableInSales: filters.billableInSales,
            });
        }

        const rows = await qb.getRawMany();
        return rows.map((r) => ({
            lotId: r.lotId as string,
            code: Number(r.code),
            branchId: r.branchId as string,
            onHand: Number(r.onHand),
            reserved: Number(r.reserved),
            available: Number(r.available),
            salePrice: r.salePrice as string,
            warrantyDays: Number(r.warrantyDays),
            hasTax: r.hasTax as boolean,
            priceIncludesTax: r.priceIncludesTax as boolean,
            billableInSales: r.billableInSales as boolean,
            billableInRepairOrders: r.billableInRepairOrders as boolean,
            createdAt: r.createdAt as Date,
        }));
    }

    /** Unidades disponibles (con todos sus IMEI/seriales) de un lote, para elegir cuáles salen. */
    async listAvailableUnits(companyId: string, lotId: string, branchId?: string) {
        const qb = this.dataSource
            .createQueryBuilder(StockUnit, 'u')
            .where('u.companyId = :companyId', { companyId })
            .andWhere('u.lotId = :lotId', { lotId })
            .andWhere('u.status = :status', { status: UnitStatus.AVAILABLE })
            .orderBy('u.serial', 'ASC');
        if (branchId) qb.andWhere('u.branchId = :branchId', { branchId });

        const units = await qb.getMany();
        if (!units.length) return [];

        const serialRows = await this.dataSource.getRepository(StockUnitSerial).find({
            where: { unitId: In(units.map((u) => u.id)) },
            order: { position: 'ASC' },
        });
        const byUnit = new Map<string, string[]>();
        for (const s of serialRows) {
            const arr = byUnit.get(s.unitId) ?? [];
            arr.push(s.value);
            byUnit.set(s.unitId, arr);
        }

        return units.map((u) => ({
            unitId: u.id,
            serial: u.serial,
            serials: byUnit.get(u.id) ?? [u.serial],
        }));
    }

    /** Página de snapshots de lotes (todas las empresas), orden (created_at, id). cursor = "ISO|uuid". */
    async syncLotsPage(params: { cursor?: string | null; createdSince?: string | null; limit?: number }) {
        const limit = Math.min(1000, Math.max(1, Math.trunc(Number(params.limit)) || 500));

        let curTs: string | null = null;
        let curId: string | null = null;
        if (params.cursor) {
            const [ts, id] = String(params.cursor).split('|');
            if (!ts || !id || Number.isNaN(Date.parse(ts)) || !/^[0-9a-f-]{36}$/i.test(id)) {
                throw bad('El cursor no es válido');
            }
            curTs = new Date(ts).toISOString();
            curId = id.toLowerCase();
        }
        let since: string | null = null;
        if (params.createdSince) {
            if (Number.isNaN(Date.parse(String(params.createdSince)))) throw bad('createdSince no es válido');
            since = new Date(params.createdSince).toISOString();
        }

        const rows: Array<{ id: string; ts: Date }> = await this.dataSource.query(
            `SELECT id, date_trunc('milliseconds', created_at) AS ts
           FROM lots
          WHERE ($1::timestamptz IS NULL
                 OR (date_trunc('milliseconds', created_at), id) > ($1::timestamptz, $2::uuid))
            AND ($3::timestamptz IS NULL OR created_at >= $3::timestamptz)
          ORDER BY ts ASC, id ASC
          LIMIT $4`,
            [curTs, curId, since, limit + 1],
        );

        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const items = await buildLotSnapshots(this.dataSource.manager, page.map((r) => r.id));
        const last = page[page.length - 1];
        return {
            items,
            nextCursor: hasMore && last ? `${new Date(last.ts).toISOString()}|${last.id}` : null,
        };
    }

    private async insertUnitsAndMovements(
        em: EntityManager,
        ctx: { companyId: string; userId: string; branchId: string; movementType: MovementType; reference?: { type: string; id: string } },
        line: RegisterInboundInput['lines'][number],
        lotId: string,
        serialGroups?: string[][],
    ) {
        const { companyId, userId, branchId } = ctx;
        const base = {
            companyId, branchId, productId: line.productId, lotId,
            type: ctx.movementType,
            unitCost: Number(line.unitCost).toFixed(4),
            referenceType: ctx.reference?.type,
            referenceId: ctx.reference?.id,
            createdById: userId,
        };
        const units: Array<Partial<StockUnit>> = [];
        const unitSerials: Array<Partial<StockUnitSerial>> = [];
        const movements: Array<Partial<StockMovement>> = [];

        if (line.trackingMode === TrackingMode.SERIAL) {
            for (const serials of serialGroups!) {
                const unitId = randomUUID();
                units.push({ id: unitId, companyId, productId: line.productId, lotId, branchId, serial: serials[0], status: UnitStatus.AVAILABLE });
                serials.forEach((value, position) =>
                    unitSerials.push({ unitId, position, companyId, productId: line.productId, value }));
                movements.push({ ...base, unitId, quantity: 1 });
            }
        } else {
            movements.push({ ...base, quantity: line.quantity });
        }

        try {
            for (const part of chunk(units)) await em.insert(StockUnit, part);
            for (const part of chunk(unitSerials)) await em.insert(StockUnitSerial, part);
            for (const part of chunk(movements)) await em.insert(StockMovement, part);
        } catch (error: any) {
            if (error.code === '23505' && String(error.constraint ?? '').includes('serial')) {
                throw new RpcException(new ConflictException('Alguno de los seriales ya existe en el inventario'));
            }
            throw error;
        }
    }
    /**
     * ¿Se puede editar o quitar el lote? Solo con tablas de stock.
     * Con lock=true bloquea lotes y saldos hasta el commit: una venta concurrente espera.
     */
    async getLotEditStates(
        em: EntityManager,
        items: Array<{ lotId: string; quantity: number }>,
        branchId: string,
        lock = false,
    ): Promise<Map<string, { intact: boolean; reason?: string }>> {
        const out = new Map<string, { intact: boolean; reason?: string }>();
        if (!items.length) return out;
        const ids = items.map((i) => i.lotId);
        const lockOpt = lock ? { lock: { mode: 'pessimistic_write' as const } } : {};

        const lots = await em.find(Lot, { where: { id: In(ids) }, select: { id: true, quantityReceived: true }, order: { id: 'ASC' }, ...lockOpt });
        const balances = await em.find(StockBalance, { where: { lotId: In(ids) }, order: { lotId: 'ASC', branchId: 'ASC' }, ...lockOpt });

        const unitRows = await em.createQueryBuilder(StockUnit, 'u')
            .select('u.lotId', 'lotId')
            .addSelect('COUNT(*)', 'total')
            .addSelect('COUNT(*) FILTER (WHERE u.status = :av)', 'available')
            .where('u.lotId IN (:...ids)', { ids })
            .setParameter('av', UnitStatus.AVAILABLE)
            .groupBy('u.lotId')
            .getRawMany<{ lotId: string; total: string; available: string }>();

        const moveRows = await em.createQueryBuilder(StockMovement, 'm')
            .select('m.lotId', 'lotId')
            .addSelect('COUNT(*)', 'other')
            .where('m.lotId IN (:...ids)', { ids })
            .andWhere('m.type <> :t', { t: MovementType.RECEIPT_IN })
            .groupBy('m.lotId')
            .getRawMany<{ lotId: string; other: string }>();

        const lotById = new Map(lots.map((l) => [l.id, l]));
        const balByLot = new Map<string, StockBalance[]>();
        for (const b of balances) balByLot.set(b.lotId, [...(balByLot.get(b.lotId) ?? []), b]);
        const unitsByLot = new Map(unitRows.map((r) => [r.lotId, { total: Number(r.total), available: Number(r.available) }]));
        const otherMoves = new Map(moveRows.map((r) => [r.lotId, Number(r.other)]));

        for (const it of items) {
            const fail = (reason: string) => out.set(it.lotId, { intact: false, reason });
            const lot = lotById.get(it.lotId);
            const bals = balByLot.get(it.lotId) ?? [];
            const units = unitsByLot.get(it.lotId);

            if (!lot) fail('El lote no existe');
            else if (lot.quantityReceived !== it.quantity) fail('La cantidad del lote no coincide con la del ingreso');
            else if (bals.some((b) => b.branchId !== branchId)) fail('El lote tiene saldo en otra sucursal');
            else if (bals.length !== 1 || bals[0].onHand !== it.quantity || bals[0].reserved !== 0) fail('El stock de este lote ya tuvo cambios');
            else if (units && (units.total !== it.quantity || units.available !== units.total)) fail('Hay equipos de este lote que ya no están disponibles');
            else if ((otherMoves.get(it.lotId) ?? 0) > 0) fail('El lote tiene movimientos de stock posteriores al ingreso');
            else out.set(it.lotId, { intact: true });
        }
        return out;
    }

    /** Edita un lote intacto EN EL SITIO: mismo id y mismo code (el QR sigue válido). */
    async updateInboundLot(em: EntityManager, input: {
        companyId: string; userId: string; branchId: string; lotId: string;
        reference?: { type: string; id: string };
        line: RegisterInboundInput['lines'][number];
    }) {
        const { companyId, userId, branchId, lotId, line } = input;
        const unitsByLine = this.validateInboundLines([line]);

        // Es intacto: su kardex solo tiene el ingreso inicial. Se reescribe.
        await em.delete(StockMovement, { lotId });
        await em.delete(StockUnit, { lotId });             // los seriales caen por cascada
        await this.assertSerialsAreFree(em, companyId, [line], unitsByLine);

        // SQL directo: quantity_received tiene update:false en la entidad
        await em.query(
            `UPDATE lots SET quantity_received = $1, unit_cost = $2, sale_price = $3, warranty_days = $4,
                has_tax = $5, price_includes_tax = $6, billable_in_sales = $7, billable_in_repair_orders = $8
         WHERE id = $9 AND company_id = $10`,
            [line.quantity, Number(line.unitCost).toFixed(4), Number(line.salePrice).toFixed(2), line.warrantyDays,
            line.hasTax, line.priceIncludesTax, line.billableInSales, line.billableInRepairOrders, lotId, companyId],
        );
        await em.update(StockBalance, { lotId, branchId }, { onHand: line.quantity, reserved: 0 });

        await this.insertUnitsAndMovements(
            em,
            { companyId, userId, branchId, movementType: MovementType.RECEIPT_IN, reference: input.reference },
            line, lotId, unitsByLine.get(line.lineRef),
        );

        const snaps = await buildLotSnapshots(em, [lotId]);
        await this.outbox.enqueue(em, snaps.map((s) => ({
            companyId: s.companyId, topic: LOT_TOPICS.UPSERTED, eventType: LOT_EVENTS.UPSERTED,
            key: s.id, payload: s as unknown as Record<string, unknown>,
        })));
    }

    /** Borra lotes intactos con todo lo que cuelga de ellos. El llamador ya verificó que son intactos. */
    async removeInboundLots(em: EntityManager, companyId: string, lotIds: string[]) {
        if (!lotIds.length) return;
        await em.delete(StockMovement, { lotId: In(lotIds) });
        await em.delete(Lot, { id: In(lotIds), companyId });   // saldos, unidades y seriales caen por cascada
    }
}