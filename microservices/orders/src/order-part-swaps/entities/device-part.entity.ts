import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity('device_parts')
@Index(['deviceId', 'componentId'], { unique: true })
export class DevicePart {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'device_id', type: 'int' }) deviceId!: number;
  @Column({ name: 'component_id', type: 'uuid' }) componentId!: string;
  @Column({ type: 'varchar', length: 10, default: 'PRESENT' }) status!: 'PRESENT' | 'MISSING';
  /** Equipo del que vino la pieza; es el mismo deviceId si es original. */
  @Column({ name: 'origin_device_id', type: 'int' }) originDeviceId!: number;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}