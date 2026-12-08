import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';

@Entity('device_reviews')
@Unique('uq_device_reviews_order', ['company_id', 'order_id'])
export class DeviceReview {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  order_id!: number;

  @Column({ type: 'uuid' })
  company_id!: string;

  @Column({ type: 'smallint' })
  score!: number; // 1 a 10

  @Column('text', { array: true, default: () => "'{}'" })
  working_tags!: string[];

  @Column({ type: 'varchar', length: 300, nullable: true })
  note!: string | null;

  @Column({ type: 'varchar' })
  reviewed_by_id!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}