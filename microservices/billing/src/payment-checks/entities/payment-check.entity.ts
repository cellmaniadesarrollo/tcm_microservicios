import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type PaymentCheckDocType = 'INVOICE' | 'RECEIPT'; // futuro: 'ORDER' | 'DEBT'

/** Si existe la fila, el documento está revisado. Es inmutable: nunca se actualiza ni se borra. */
@Entity('payment_checks')
@Index('uq_payment_checks_doc', ['documentType', 'documentId'], { unique: true })
@Index('idx_payment_checks_company_date', ['companyId', 'checkedAt'])
@Index('idx_payment_checks_checked_by', ['companyId', 'checkedById'])
export class PaymentCheck {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
  @Column({ name: 'branch_id', type: 'uuid', nullable: true }) branchId!: string | null;

  @Column({ name: 'document_type', type: 'varchar', length: 10 }) documentType!: PaymentCheckDocType;
  @Column({ name: 'document_id', type: 'uuid' }) documentId!: string;

  /** Snapshot de lo que se revisó. */
  @Column({ name: 'checked_total', type: 'decimal', precision: 14, scale: 2 }) checkedTotal!: string;
  /** Códigos Tabla 24 separados por coma, ej. "01,19". */
  @Column({ name: 'checked_methods', type: 'varchar', length: 100, nullable: true }) checkedMethods!: string | null;

  @Column({ name: 'checked_by_id', type: 'uuid' }) checkedById!: string;
  @Column({ name: 'checked_by_name', type: 'varchar', length: 150 }) checkedByName!: string;
  @Column({ name: 'checked_at', type: 'timestamptz' }) checkedAt!: Date;

  @Column({ type: 'varchar', length: 500, nullable: true }) notes!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}