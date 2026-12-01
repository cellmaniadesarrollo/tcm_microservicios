import {
  Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn,
} from 'typeorm';

export type PointsMovement = 'EARN' | 'REVERSAL' | 'REDEEM' | 'ADJUST' | 'EXPIRE';
export type PointsDocType = 'INVOICE' | 'RECEIPT' | 'CREDIT_NOTE' | 'RETURN';

@Entity('points_ledger')
@Index(['companyId', 'beneficiaryId'])
@Index(['documentType', 'documentId'])
// Idempotencia: un documento no puede ganar/reversar dos veces al mismo beneficiario
@Index(['documentType', 'documentId', 'beneficiaryId', 'movementType'], { unique: true })
export class PointsLedger {
  @PrimaryGeneratedColumn('uuid') id: string;

  @Column('uuid') companyId: string;
  @Column('uuid', { nullable: true }) branchId: string | null;

  /** Cliente (id int como texto) o motorizado (uuid). */
  @Column({ type: 'varchar', length: 36 }) beneficiaryId: string;

  @Column({ type: 'varchar', default: 'CUSTOMER' })
  beneficiaryType: 'CUSTOMER' | 'DRIVER';

  @Column({ type: 'varchar' }) movementType: PointsMovement;

  // + gana, − quita
  @Column('numeric', { precision: 12, scale: 2 }) points: string;

  // Documento que originó el movimiento
  @Column({ type: 'varchar' }) documentType: PointsDocType;
  @Column('uuid') documentId: string;
  @Column({ type: 'varchar', nullable: true }) documentNumber: string | null;

  // Si es REVERSAL, apunta al EARN original
  @Column('uuid', { nullable: true }) reversesLedgerId: string | null;
  @ManyToOne(() => PointsLedger, { nullable: true })
  @JoinColumn({ name: 'reversesLedgerId' })
  reverses?: PointsLedger;

  @Column('uuid', { nullable: true }) ruleId: string | null;
  @Column('numeric', { precision: 12, scale: 2, nullable: true })
  baseAmount: string | null;

  @Column('uuid', { nullable: true }) createdBy: string | null;
  @Column({ type: 'text', nullable: true }) note: string | null;

  @CreateDateColumn() createdAt: Date;
}