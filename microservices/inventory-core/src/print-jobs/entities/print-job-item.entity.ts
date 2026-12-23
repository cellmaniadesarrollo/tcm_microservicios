import {
    Column,
    Entity,
    Generated,
    Index,
    PrimaryGeneratedColumn,
} from 'typeorm';

export type PrintStatus =
    | 'PENDING'
    | 'PRINTING'
    | 'SENT'
    | 'FAILED'
    | 'UNKNOWN'
    | 'PAUSED'
    | 'CANCELLED';

@Entity('print_job_items')
// Solo un bloque imprimiéndose por impresora (tu claim() depende de esto para el 23505)
@Index('uq_print_job_items_printing', ['printer'], {
    unique: true,
    where: `status = 'PRINTING'`,
})
export class PrintJobItem {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ type: 'bigint', insert: false, update: false })
    @Generated('increment')
    seq!: string;

    @Column({ name: 'job_id', type: 'uuid' })
    jobId!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    @Column({ name: 'created_by', type: 'uuid' })
    createdBy!: string;

    @Column({ name: 'receipt_id', type: 'uuid', nullable: true })
    receiptId?: string | null;

    @Column({ type: 'varchar' })
    printer!: string;

    @Column({ name: 'lot_id', type: 'uuid' })
    lotId!: string;

    @Column({ type: 'int' })
    cant!: number;

    @Column({ type: 'varchar', default: 'PENDING' })
    status!: PrintStatus;

    @Column({ type: 'text', nullable: true })
    error?: string | null;

    @Column({ name: 'updated_at', type: 'timestamptz', insert: false, default: () => 'now()' })
    updatedAt!: Date;
}