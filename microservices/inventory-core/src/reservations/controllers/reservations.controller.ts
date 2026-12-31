import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DataSource, In } from 'typeorm';
import { MainBranchService } from '../../companies/main-branch.service';
import { MovementType } from '../../stock/enums/stock.enums';
import { CreateReservationDto, UserCtx } from '../dto/reservation.dto';
import { Lot } from '../../stock/entities/lot.entity';
import { ReservationRequest, ReservationStatus, StockReservation } from '../entities/reservation.entity';
import { ReservationsService } from '../services/reservations.service';
import { loadDescriber } from '../helpers/line-description.helper';

@Controller()
export class ReservationsController {
    constructor(
        private readonly dataSource: DataSource,
        private readonly reservations: ReservationsService,
        private readonly mainBranch: MainBranchService,
    ) { }

    @MessagePattern({ cmd: 'reservation.create' })
    async create(@Payload() { dto, user }: { dto: CreateReservationDto; user: UserCtx }) {
        console.log('[reservation.create] entrada:', JSON.stringify(dto));
        try {
            // La mercadería ingresa a la Matriz, así que ahí se reserva
            const branchId = await this.mainBranch.getMainBranchId(user.companyId);
            await this.dataSource.transaction((em) =>
                this.reservations.reserve(em, user.companyId, branchId,
                    dto.lines.map((l) => ({ ...l, orderId: dto.orderId }))));
            return await this.status({ orderId: dto.orderId, user });
        } catch (e) {
            console.error('[reservation.create] ERROR:', e);
            throw e;
        }
    }

    @MessagePattern({ cmd: 'reservation.status' })
    async status(@Payload() { orderId, user }: { orderId: string; user: UserCtx }) {
        const all = await this.dataSource.getRepository(ReservationRequest).find({
            where: { orderId, companyId: user.companyId },
            order: { createdAt: 'ASC' },
        });
        // Las líneas canceladas no cuentan
        const lines = all.filter((l) => l.status !== ReservationStatus.CANCELLED);

        const rows = lines.length
            ? await this.dataSource.getRepository(StockReservation).find({
                where: { orderLineId: In(lines.map((l) => l.orderLineId)) },
            })
            : [];
        const lots = rows.length
            ? await this.dataSource.getRepository(Lot).find({
                where: { id: In(rows.map((r) => r.lotId)), companyId: user.companyId },
            })
            : [];
        const lotById = new Map(lots.map((l) => [l.id, l]));

        let describe: Awaited<ReturnType<typeof loadDescriber>> = () => null;
        try {
            describe = await loadDescriber(
                this.dataSource,
                user.companyId,
                [...new Set(lines.map((l) => l.productId))],
                rows.map((r) => r.unitId).filter((id): id is string => !!id),
            );
        } catch (e) {
            console.error('[reservation.status] No se pudo armar la descripción:', e);
        }

        return {
            orderId,
            complete: lines.length > 0 && lines.every((l) => l.reservedQuantity === l.quantity),
            lines: lines.map((line) => ({
                ...line,
                lots: rows.filter((r) => r.orderLineId === line.orderLineId).map((r) => {
                    const lot = lotById.get(r.lotId)!;
                    return {
                        lotId: r.lotId,
                        unitId: r.unitId,
                        code: lot.code,
                        quantity: r.quantity,
                        salePrice: lot.salePrice,
                        hasTax: lot.hasTax,
                        priceIncludesTax: lot.priceIncludesTax,
                        description: describe(line.productId, r.unitId),
                    };
                }),
            })),
        };
    }

    @MessagePattern({ cmd: 'reservation.cancel_line' })
    async cancelLine(@Payload() { orderLineId, user }: { orderLineId: string; user: UserCtx }) {
        const orderId = await this.dataSource.transaction((em) =>
            this.reservations.cancelLine(em, user.companyId, orderLineId));
        return orderId ? this.status({ orderId, user }) : null;
    }

    @MessagePattern({ cmd: 'reservation.cancel' })
    async cancel(@Payload() { orderId, user }: { orderId: string; user: UserCtx }) {
        await this.dataSource.transaction((em) => this.reservations.cancel(em, user.companyId, orderId));
        return this.status({ orderId, user });
    }

    @MessagePattern({ cmd: 'reservation.consume' })
    consume(@Payload() { orderId, user }: { orderId: string; user: UserCtx }) {
        return this.dataSource.transaction((em) =>
            this.reservations.consume(em, user.companyId, user.userId, orderId, MovementType.SALE_OUT));
    }
}