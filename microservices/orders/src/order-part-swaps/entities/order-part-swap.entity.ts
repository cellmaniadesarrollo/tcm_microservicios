import {
  Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne,
  OneToMany, PrimaryGeneratedColumn, Unique,
} from 'typeorm';
import { Order } from '../../order-workflow/entities/order.entity';

export enum SwapStatus { COMPLETED = 'COMPLETED', REVERTED = 'REVERTED' }
export enum SwapType { PARTS = 'PARTS', DEVICE = 'DEVICE' }

@Entity('order_part_swaps')
@Unique(['company_id', 'client_request_id'])
export class OrderPartSwap {
  @PrimaryGeneratedColumn() id!: number;

  @Column({ type: 'uuid' }) company_id!: string;
  @Column({ type: 'uuid' }) branch_id!: string;

  @Index() @Column() order_a_id!: number;
  @ManyToOne(() => Order) @JoinColumn({ name: 'order_a_id' }) orderA!: Order;

  @Index() @Column() order_b_id!: number;
  @ManyToOne(() => Order) @JoinColumn({ name: 'order_b_id' }) orderB!: Order;

  @Column({ type: 'varchar', length: 10, default: SwapType.PARTS })
  type!: SwapType;

  // solo en canje de dispositivo completo: lo que tenía cada orden ANTES
  @Column({ type: 'int', nullable: true }) device_a_id?: number | null;
  @Column({ type: 'int', nullable: true }) device_b_id?: number | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) a_imeis?: string | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) b_imeis?: string | null;

  @Column({ type: 'varchar', length: 20, default: SwapStatus.COMPLETED })
  status!: SwapStatus;

  @Column({ type: 'varchar', length: 60 }) client_request_id!: string;
  @Column({ type: 'text', nullable: true }) note?: string | null;
  @Column({ type: 'uuid' }) created_by_id!: string;
  @Column({ type: 'uuid', nullable: true }) reverted_by_id?: string;
  @Column({ type: 'timestamp', nullable: true }) reverted_at?: Date;
  @Column({ type: 'text', nullable: true }) revert_reason?: string;
  @Column({ type: 'jsonb', nullable: true }) a_photo_keys?: string[] | null;
  @Column({ type: 'jsonb', nullable: true }) b_photo_keys?: string[] | null;
  @CreateDateColumn() createdAt!: Date;

  @OneToMany(() => OrderPartSwapItem, (i) => i.swap, { cascade: true })
  items!: OrderPartSwapItem[];
}

@Entity('order_part_swap_items')
export class OrderPartSwapItem {
  @PrimaryGeneratedColumn() id!: number;

  @ManyToOne(() => OrderPartSwap, (s) => s.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'swap_id' })
  swap!: OrderPartSwap;

  // intake_components.id (inventory-core)
  @Column({ type: 'uuid' }) component_id!: string;
  @Column({ type: 'uuid' }) product_name_id!: string;
  // copia del nombre: el historial no cambia si se edita el catálogo
  @Column({ type: 'varchar', length: 120 }) part_name!: string;

  // % o GB, según measureUnit del componente
  @Column({ type: 'numeric', precision: 7, scale: 2, nullable: true }) a_percentage?: number | null;
  @Column({ type: 'numeric', precision: 7, scale: 2, nullable: true }) b_percentage?: number | null;

  // pieza que tenía cada orden ANTES del canje
  @Index() @Column({ type: 'varchar', length: 80 }) a_identifier!: string;
  @Index() @Column({ type: 'varchar', length: 80 }) b_identifier!: string;

  @Column({ type: 'text', nullable: true }) a_note?: string | null;
  @Column({ type: 'text', nullable: true }) b_note?: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true }) a_photo_key?: string | null;
  @Column({ type: 'varchar', length: 300, nullable: true }) b_photo_key?: string | null;
}