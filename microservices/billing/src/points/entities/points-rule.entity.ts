import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";

// points/entities/points-rule.entity.ts
@Entity('points_rules')
@Index(['companyId', 'active'])
export class PointsRule {
  @PrimaryGeneratedColumn('uuid') id: string;

  @Column('uuid') companyId: string;
  @Column('uuid', { nullable: true }) branchId: string | null; // null = toda la empresa

  @Column() name: string;

  // Cada X dólares = 1 punto (legacy: subtotal / 10)
  @Column('numeric', { precision: 12, scale: 2, default: 10 })
  amountPerPoint: string;

  @Column({ type: 'varchar', default: 'SUBTOTAL' })
  baseAmount: 'SUBTOTAL' | 'TOTAL';

  @Column('numeric', { precision: 12, scale: 2, default: 0 })
  minAmount: string; // monto mínimo del documento para ganar puntos

  // Documentos que generan puntos: ['INVOICE','RECEIPT']
  @Column('simple-array', { default: 'INVOICE,RECEIPT' })
  appliesTo: string[];

  // % para el motorizado (legacy: 50). 0 = todo al cliente
  @Column('numeric', { precision: 5, scale: 2, default: 0 })
  driverSharePct: string;

  @Column({ type: 'varchar', default: 'ROUND' })
  rounding: 'ROUND' | 'FLOOR';

  @Column({ type: 'timestamptz', nullable: true }) validFrom: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) validTo: Date | null;
  @Column({ default: true }) active: boolean;

  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}