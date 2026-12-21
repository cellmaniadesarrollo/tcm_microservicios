// device-intake-item.entity.ts
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { ComponentCondition } from '../enums/device-intake.enums';

@Entity('device_intake_items')
@Index('idx_device_intake_items_intake', ['intakeId'])
export class DeviceIntakeItem {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'intake_id', type: 'uuid' }) intakeId!: string;
    @Column({ name: 'product_name_id', type: 'uuid' }) productNameId!: string;
    @Column({ name: 'product_type_id', type: 'uuid' }) productTypeId!: string;
    @Column({ type: 'enum', enum: ComponentCondition }) condition!: ComponentCondition;
    @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 }) value!: string;
    @Column({ type: 'numeric', precision: 5, scale: 2, nullable: true }) percentage?: string | null;
    @Column({ name: 'product_id', type: 'uuid', nullable: true }) productId?: string | null;
    @Column({ name: 'lot_id', type: 'uuid', nullable: true }) lotId?: string | null;
    @Column({ name: 'stock_unit_id', type: 'uuid', nullable: true }) stockUnitId?: string | null;
    @Column({ type: 'text', nullable: true }) note?: string | null;
    @Column({ name: 'photo_key', type: 'varchar', length: 300, nullable: true }) photoKey?: string | null;
    @Column({ type: 'varchar', nullable: true }) sku?: string | null;
    @Column({ name: 'lot_code', type: 'int', nullable: true }) lotCode?: number | null;
}