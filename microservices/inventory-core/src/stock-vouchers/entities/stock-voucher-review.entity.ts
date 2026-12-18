import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type ReviewStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

@Entity('stock_voucher_reviews')
export class StockVoucherReview {
  @PrimaryColumn({ type: 'uuid', name: 'voucher_id' })
  voucherId!: string;

  @Column({ type: 'uuid', name: 'company_id' })
  companyId!: string;

  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  status!: ReviewStatus;

  @Column({ type: 'uuid', name: 'reviewed_by_id', nullable: true })
  reviewedById!: string | null;

  @Column({ type: 'timestamptz', name: 'reviewed_at', nullable: true })
  reviewedAt!: Date | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  /** Vale de retorno generado si se rechazó */
  @Column({ type: 'uuid', name: 'return_voucher_id', nullable: true })
  returnVoucherId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  /** true si la aceptó el sistema porque la orden fue entregada */
  @Column({ type: 'boolean', name: 'auto_accepted', default: false })
  autoAccepted!: boolean;

  /** El encargado ya vio el aviso de autoaceptación */
  @Column({ type: 'boolean', name: 'auto_seen', default: false })
  autoSeen!: boolean;
}