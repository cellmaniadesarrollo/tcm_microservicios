import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

// Réplica de intake_components (inventory-core), con el mismo id
@Entity('order_part_components')
@Index(['company_id', 'device_type_id'])
export class OrderPartComponent {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') company_id!: string;
  @Column('uuid') product_name_id!: string;
  @Column('uuid') product_type_id!: string;

  // vacío = sirve para cualquier tipo de equipo
  @Column({ type: 'int', nullable: true }) device_type_id!: number | null;

  // nombre de product_names, para mostrarlo
  @Column({ type: 'varchar' }) label!: string;

  @Column({ default: true }) has_value!: boolean;
  @Column({ default: false }) has_percentage!: boolean;
  @Column({ type: 'varchar', length: 10, default: 'PERCENT' }) measure_unit!: string;
  @Column({ default: false }) requires_photo!: boolean;
  @Column({ default: true }) registers_stock!: boolean;
  @Column({ type: 'int', default: 0 }) sort_order!: number;
  @Column({ default: true }) is_active!: boolean;

  // fecha de creación en inventario
  @Column({ type: 'timestamptz', nullable: true }) created_at!: Date | null;
}