import { Check, Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

export enum ReservationStatus {
    ACTIVE = 'ACTIVE',
    CANCELLED = 'CANCELLED',
    CONSUMED = 'CONSUMED',
}

/** Lo que pide una línea de pedido. Existe aunque todavía no haya stock. */
@Entity('stock_reservation_requests')
@Index('idx_reservation_requests_pending', ['companyId', 'branchId', 'productId', 'status'])
@Check(`"reserved_quantity" >= 0 AND "reserved_quantity" <= "quantity"`)
export class ReservationRequest {
    @PrimaryColumn({ name: 'order_line_id', type: 'uuid' })
    orderLineId!: string;

    @Column({ name: 'order_id', type: 'uuid' })
    orderId!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    @Column({ name: 'branch_id', type: 'uuid' })
    branchId!: string;

    @Column({ name: 'product_id', type: 'uuid' })
    productId!: string;

    @Column({ type: 'int' })
    quantity!: number;

    @Column({ name: 'reserved_quantity', type: 'int', default: 0 })
    reservedQuantity!: number;

    @Column({ type: 'enum', enum: ReservationStatus, default: ReservationStatus.ACTIVE })
    status!: ReservationStatus;

    /** Define el turno: el pedido más antiguo recibe stock primero. */
    @CreateDateColumn({ name: 'created_at' })
    createdAt!: Date;

    /** Lote exigido. null = el más antiguo con stock. */
    @Column({ name: 'lot_id', type: 'uuid', nullable: true })
    lotId!: string | null;
}

/** De qué lote (y qué equipo, si es serializado) se apartó el stock. */
@Entity('stock_reservations')
@Index('idx_stock_reservations_line', ['orderLineId'])
export class StockReservation {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'order_line_id', type: 'uuid' })
    orderLineId!: string;

    @Column({ name: 'lot_id', type: 'uuid' })
    lotId!: string;

    @Column({ name: 'unit_id', type: 'uuid', nullable: true })
    unitId!: string | null;

    @Column({ type: 'int' })
    quantity!: number;
}