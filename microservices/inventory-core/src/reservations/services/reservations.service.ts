import { BadRequestException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { EntityManager, In } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { TrackingMode } from '../../products/enums/product.enums';
import { Lot } from '../../stock/entities/lot.entity';
import { StockBalance } from '../../stock/entities/stock-balance.entity';
import { StockUnit } from '../../stock/entities/stock-unit.entity';
import { MovementType, UnitStatus } from '../../stock/enums/stock.enums';
import { OutboundLineInput, StockService } from '../../stock/stock.service';
import { ReservationRequest, ReservationStatus, StockReservation } from '../entities/reservation.entity';

const bad = (m: string) => new RpcException(new BadRequestException(m));

export interface ReserveLineInput {
    orderId: string;
    orderLineId: string;
    productId: string;
    quantity: number;
    lotId?: string;
}

/** Todos los métodos deben llamarse dentro de una transacción. */
@Injectable()
export class ReservationsService {
    constructor(private readonly stock: StockService) { }

    /** Evita que dos procesos repartan el mismo stock a la vez. */
    private lock(em: EntityManager, companyId: string) {
        return em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`reservations:${companyId}`]);
    }

    /** Registra el pedido y aparta lo que haya. Es seguro repetir la llamada. */
    async reserve(em: EntityManager, companyId: string, branchId: string, lines: ReserveLineInput[]) {
        await this.lock(em, companyId);
        for (const line of lines) {
            if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw bad('Cantidad no válida');

            const prev = await em.findOne(ReservationRequest, {
                where: { orderLineId: line.orderLineId, companyId },
            });

            if (!prev) {
                await em.insert(ReservationRequest, { ...line, companyId, branchId });
                continue;
            }

            const changed =
                prev.productId !== line.productId ||
                prev.quantity !== line.quantity ||
                prev.branchId !== branchId ||
                (!!line.lotId && prev.lotId !== line.lotId);

            // Si la solicitud anterior está cancelada o cambió, se reinicia
            if (prev.status === ReservationStatus.CANCELLED ||
                (prev.status === ReservationStatus.ACTIVE && changed)) {
                await this.release(em, prev);
                await em.update(ReservationRequest, { orderLineId: line.orderLineId }, {
                    ...line, companyId, branchId, lotId: line.lotId ?? null,
                    status: ReservationStatus.ACTIVE, reservedQuantity: 0,
                });
            }
        }
        await this.fulfil(em, companyId, branchId, lines.map((l) => l.productId));

        // Con lote elegido: se aparta completo o no se aparta nada (el error revierte la transacción)
        for (const line of lines.filter((l) => l.lotId)) {
            const req = await em.findOneOrFail(ReservationRequest, {
                where: { orderLineId: line.orderLineId, companyId },
            });
            if (req.status !== ReservationStatus.ACTIVE || req.lotId !== line.lotId || req.reservedQuantity < req.quantity) {
                console.log('[reserve] diagnóstico:', JSON.stringify({
                    branchId, lotId: line.lotId, req,
                    lote: await em.findOne(Lot, { where: { id: line.lotId } }),
                    saldos: await em.find(StockBalance, { where: { lotId: line.lotId } }),
                    otrasReservas: await em.find(ReservationRequest, {
                        where: { companyId, productId: line.productId, status: ReservationStatus.ACTIVE },
                    }),
                }));
                throw bad('El lote elegido no tiene suficiente stock disponible');
            }
        }
    }

    /** Reparte el stock disponible entre los pedidos pendientes, del más antiguo al más nuevo. */
    async fulfil(em: EntityManager, companyId: string, branchId: string, productIds: string[]) {
        if (!productIds.length) return;
        await this.lock(em, companyId);

        const requests = await em.find(ReservationRequest, {
            where: { companyId, branchId, productId: In([...new Set(productIds)]), status: ReservationStatus.ACTIVE },
            order: { createdAt: 'ASC' },
        });

        for (const req of requests) {
            let missing = req.quantity - req.reservedQuantity;
            if (missing <= 0) continue;

            const product = await em.findOneOrFail(Product, {
                where: { id: req.productId, companyId },
                select: { id: true, trackingMode: true },
            });

            // Con lote elegido se aparta aunque no sea facturable (se vende con recibo).
            // Sin lote elegido, solo se toman los facturables, los más antiguos primero.
            const lots = await em.find(Lot, {
                where: {
                    companyId, productId: req.productId,
                    ...(req.lotId ? { id: req.lotId } : { billableInSales: true }),
                },
                order: { createdAt: 'ASC', code: 'ASC' },
            });

            if (!lots.length) continue;

            const balances = await em.find(StockBalance, {
                where: { branchId, lotId: In(lots.map((l) => l.id)) },
                order: { lotId: 'ASC' },
                lock: { mode: 'pessimistic_write' },
            });
            const byLot = new Map(balances.map((b) => [b.lotId, b]));

            for (const lot of lots) {
                if (missing <= 0) break;
                const balance = byLot.get(lot.id);
                let take = Math.min(missing, balance ? balance.onHand - balance.reserved : 0);
                if (take <= 0) continue;

                if (product.trackingMode === TrackingMode.SERIAL) {
                    const units = await em.find(StockUnit, {
                        where: { lotId: lot.id, branchId, status: UnitStatus.AVAILABLE },
                        order: { createdAt: 'ASC', id: 'ASC' },
                        take,
                        lock: { mode: 'pessimistic_write' },
                    });
                    take = units.length;
                    if (!take) continue;
                    await em.update(StockUnit, { id: In(units.map((u) => u.id)) }, { status: UnitStatus.RESERVED });
                    await em.insert(StockReservation, units.map((u) => ({
                        orderLineId: req.orderLineId, lotId: lot.id, unitId: u.id, quantity: 1,
                    })));
                } else {
                    await em.insert(StockReservation, {
                        orderLineId: req.orderLineId, lotId: lot.id, unitId: null, quantity: take,
                    });
                }

                await em.increment(StockBalance, { lotId: lot.id, branchId }, 'reserved', take);
                missing -= take;
            }

            await em.update(ReservationRequest, { orderLineId: req.orderLineId }, { reservedQuantity: req.quantity - missing });
        }
    }

    /** Cancelar un pedido: libera su stock y lo ofrece a los siguientes en la fila. */
    async cancel(em: EntityManager, companyId: string, orderId: string) {
        await this.lock(em, companyId);
        const requests = await em.find(ReservationRequest, {
            where: { companyId, orderId, status: ReservationStatus.ACTIVE },
        });
        for (const req of requests) {
            await this.release(em, req);
            await em.update(ReservationRequest, { orderLineId: req.orderLineId },
                { status: ReservationStatus.CANCELLED, reservedQuantity: 0 });
        }
        for (const branchId of new Set(requests.map((r) => r.branchId))) {
            await this.fulfil(em, companyId, branchId, requests.filter((r) => r.branchId === branchId).map((r) => r.productId));
        }
    }

    /** Libera una sola línea (cambio de producto). Devuelve el orderId o null. */
    async cancelLine(em: EntityManager, companyId: string, orderLineId: string) {
        await this.lock(em, companyId);
        const req = await em.findOne(ReservationRequest, {
            where: { companyId, orderLineId, status: ReservationStatus.ACTIVE },
        });
        if (!req) return null;
        await this.release(em, req);
        await em.update(ReservationRequest, { orderLineId },
            { status: ReservationStatus.CANCELLED, reservedQuantity: 0 });
        await this.fulfil(em, companyId, req.branchId, [req.productId]);
        return req.orderId;
    }

    /** Al facturar: convierte la reserva en salida real de inventario. */
    async consume(em: EntityManager, companyId: string, userId: string, orderId: string, movementType: MovementType) {
        await this.lock(em, companyId);
        const requests = await em.find(ReservationRequest, {
            where: { companyId, orderId, status: ReservationStatus.ACTIVE },
        });
        if (!requests.length) throw bad('El pedido no tiene reservas activas');
        if (requests.some((r) => r.reservedQuantity < r.quantity)) {
            throw bad('Todavía falta mercadería por llegar para este pedido');
        }

        const results: Awaited<ReturnType<StockService['registerOutbound']>> = [];
        for (const branchId of new Set(requests.map((r) => r.branchId))) {
            // La salida admite una sola línea por lote: se agrupa
            const byLot = new Map<string, OutboundLineInput>();
            for (const req of requests.filter((r) => r.branchId === branchId)) {
                for (const res of await this.release(em, req)) {
                    const line = byLot.get(res.lotId) ?? { lineRef: res.lotId, lotId: res.lotId, quantity: 0 };
                    line.quantity += res.quantity;
                    if (res.unitId) line.unitIds = [...(line.unitIds ?? []), res.unitId];
                    byLot.set(res.lotId, line);
                }
                await em.update(ReservationRequest, { orderLineId: req.orderLineId }, { status: ReservationStatus.CONSUMED });
            }
            results.push(...await this.stock.registerOutbound(em, {
                companyId, userId, branchId, movementType,
                reference: { type: 'SALES_ORDER', id: orderId },
                lines: [...byLot.values()],
            }));
        }
        return results;
    }

    /** Devuelve el stock apartado a disponible y retorna lo que estaba reservado. */
    private async release(em: EntityManager, req: ReservationRequest) {
        const rows = await em.find(StockReservation, {
            where: { orderLineId: req.orderLineId },
            order: { lotId: 'ASC' },
        });
        for (const r of rows) {
            await em.decrement(StockBalance, { lotId: r.lotId, branchId: req.branchId }, 'reserved', r.quantity);
            if (r.unitId) await em.update(StockUnit, { id: r.unitId }, { status: UnitStatus.AVAILABLE });
        }
        await em.delete(StockReservation, { orderLineId: req.orderLineId });
        return rows;
    }
}