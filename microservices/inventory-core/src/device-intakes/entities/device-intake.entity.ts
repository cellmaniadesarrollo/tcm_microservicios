// device-intakes/entities/device-intake.entity.ts
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { ImeiStatus, IntakeMode } from '../enums/device-intake.enums';

@Entity('device_intakes')
@Index('uq_device_intake_order', ['companyId', 'orderId'], { unique: true })
@Index('uq_device_intake_client_request', ['companyId', 'clientRequestId'], { unique: true })
export class DeviceIntake {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
    @Column({ name: 'order_id', type: 'int' }) orderId!: number;
    @Column({ name: 'supplier_id', type: 'uuid', nullable: true }) supplierId?: string;
    @Column({ name: 'receipt_id', type: 'uuid', nullable: true }) receiptId?: string;
    @Column({ name: 'device_purchase_id', type: 'int', nullable: true }) devicePurchaseId?: number | null;
    @Column({ name: 'device_id', type: 'int' }) deviceId!: number;
    /** Primer IMEI (compatibilidad con lo existente). */
    @Column({ length: 50 }) imei!: string;
    /** Todos los IMEI del equipo (puede tener 2). */
    @Column({ name: 'imeis', type: 'text', array: true, nullable: true }) imeis?: string[] | null;
    @Column({ name: 'imei_status', type: 'enum', enum: ImeiStatus }) imeiStatus!: ImeiStatus;
    @Column({ type: 'enum', enum: IntakeMode }) mode!: IntakeMode;
    @Column({ name: 'purchase_amount', type: 'numeric', precision: 12, scale: 2, nullable: true }) purchaseAmount?: string | null;
    @Column({ name: 'entered_value', type: 'numeric', precision: 12, scale: 2 }) enteredValue!: string;
    @Column({ type: 'text', nullable: true }) note?: string | null;
    @Column({ name: 'client_request_id', type: 'uuid' }) clientRequestId!: string;
    @Column({ name: 'request_hash', length: 64 }) requestHash!: string;
    @Column({ name: 'created_by_id', type: 'uuid' }) createdById!: string;
    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}