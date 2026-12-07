// intake-component.entity.ts
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('intake_components')
@Index('uq_intake_component_name', ['companyId', 'productNameId', 'deviceTypeId'], { unique: true })
export class IntakeComponent {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
    @Column({ name: 'product_name_id', type: 'uuid' }) productNameId!: string;
    @Column({ name: 'product_type_id', type: 'uuid' }) productTypeId!: string;
    @Column({ name: 'device_type_id', type: 'int', nullable: true }) deviceTypeId?: number | null;
    @Column({ name: 'has_value', default: true }) hasValue!: boolean;
    @Column({ name: 'has_percentage', default: false }) hasPercentage!: boolean;
    @Column({ name: 'requires_photo', default: false }) requiresPhoto!: boolean;
    @Column({ name: 'registers_stock', default: true }) registersStock!: boolean;
    @Column({ name: 'sort_order', type: 'int', default: 0 }) sortOrder!: number;
    @Column({ name: 'is_active', default: true }) isActive!: boolean;
    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}