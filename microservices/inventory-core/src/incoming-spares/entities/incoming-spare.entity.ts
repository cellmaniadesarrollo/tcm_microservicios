import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

export enum IncomingSpareStatus {
    PENDING = 'PENDING',
    RECEIVED = 'RECEIVED',
    CANCELLED = 'CANCELLED',
}

/** Repuesto ya conseguido que todavía no llega. No suma stock. */
@Entity('incoming_spares')
@Index('idx_incoming_spares_pending', ['companyId', 'branchId', 'status'])
export class IncomingSpare {
    @PrimaryColumn({ name: 'part_request_id', type: 'int' })
    partRequestId!: number;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    @Column({ name: 'branch_id', type: 'uuid', nullable: true })
    branchId!: string | null;

    @Column({ name: 'product_id', type: 'uuid', nullable: true })
    productId!: string | null;

    @Column()
    description!: string;

    @Column({ type: 'int' })
    quantity!: number;

    @Column({ name: 'unit_cost', type: 'decimal', precision: 10, scale: 2 })
    unitCost!: string;

    @Column({ name: 'supplier_name' })
    supplierName!: string;

    @Column({ name: 'supplier_identification', type: 'varchar', length: 20, nullable: true })
    supplierIdentification!: string | null;

    @Column({ type: 'enum', enum: IncomingSpareStatus, default: IncomingSpareStatus.PENDING })
    status!: IncomingSpareStatus;

    @Column({ name: 'receipt_id', type: 'uuid', nullable: true })
    receiptId!: string | null;

    @Column({ name: 'lot_id', type: 'uuid', nullable: true })
    lotId!: string | null;

    @CreateDateColumn({ name: 'created_at' })
    createdAt!: Date;
}