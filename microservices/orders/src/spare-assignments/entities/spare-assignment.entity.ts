// src/spare-assignments/entities/spare-assignment.entity.ts
import {
    Entity,
    PrimaryColumn,
    Column,
    Index,
} from 'typeorm';

export enum SpareAssignmentStatus {
    ACTIVE = 'active',
    CANCELLATION_REQUESTED = 'cancellation_requested',
    RETURNED = 'returned',
    POST_DELIVERY = 'post_delivery',
}
export const SPARE_ORIGIN = {
    LEGACY: 'legacy',
    INVENTORY_CORE: 'inventory-core',
} as const;
@Entity('spare_assignments')
@Index(['order_id'])
@Index(['status'])
export class SpareAssignment {

    // _id del documento orderFindingSpare en Mongo (fuente de verdad).
    // NO autoincremental: es determinístico, así que un truncate/reconciliación
    // del bulk siempre reproduce el mismo id. Elimina el riesgo de que este
    // valor "cambie de significado" entre syncs, a diferencia del serial de Postgres.
    @PrimaryColumn({ type: 'varchar' })
    id!: string;

    @Column({ type: 'varchar', unique: true })
    movement_id!: string;

    @Column()
    order_id!: number;

    @Column({ type: 'int' })
    quantity!: number;

    @Column({ type: 'varchar' })
    sku!: string;

    @Column({ type: 'varchar' })
    product_name!: string;

    @Column({ type: 'decimal', precision: 10, scale: 2 })
    unit_price!: number;

    @Column({ type: 'int', nullable: true })
    batch_number!: number | null;

    @Column({ type: 'boolean', default: false })
    is_billable_in_repair_orders!: boolean;

    @Column({
        type: 'varchar',
        enum: SpareAssignmentStatus,
        default: SpareAssignmentStatus.ACTIVE,
    })
    status!: SpareAssignmentStatus;

    @Column({ type: 'uuid', nullable: true })
    cancellation_request_id!: string | null;

    @Column({ type: 'timestamp', nullable: true })
    returned_at!: Date | null;

    @Column({ type: 'timestamp' })
    created_at!: Date;

    @Column({ type: 'timestamp' })
    updated_at!: Date;

    // Sistema que originó la asignación. Los eventos legacy no traen origin = 'legacy'.
    // Con 'inventory-core', la cancelación y los retornos siguen el flujo del sistema nuevo.
    @Column({ type: 'varchar', length: 30, default: SPARE_ORIGIN.LEGACY })
    origin!: string;

    @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
    installation_price!: number | null;

    /** Extra "INSTALACION" generado para esta asignación. */
    @Column({ type: 'int', nullable: true })
    extra_service_id!: number | null;

    /** Quien hizo la salida (para created_by_id del extra). */
    @Column({ type: 'uuid', nullable: true })
    created_by_id!: string | null;

    @Column({ type: 'boolean', default: true })
    counts_for_order!: boolean;
}