import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('device_part_photos')
@Index(['company_id', 'origin_device_id'])
export class DevicePartPhoto {
  @PrimaryGeneratedColumn() id!: number;

  @Column({ type: 'uuid' }) company_id!: string;
  // equipo de origen de la pieza: la foto la sigue si se canjea
  @Column({ type: 'int' }) origin_device_id!: number;
  @Column({ type: 'uuid' }) component_id!: string;
  // orden desde la que se tomó
  @Column({ type: 'int' }) order_id!: number;
  @Column({ type: 'varchar', length: 300 }) photo_key!: string;
  @Column({ type: 'uuid' }) created_by_id!: string;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}