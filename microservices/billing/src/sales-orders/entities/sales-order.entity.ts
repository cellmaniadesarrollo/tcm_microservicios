import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum SalesOrderStatus { OPEN = 'OPEN', CANCELLED = 'CANCELLED', INVOICED = 'INVOICED' }
export enum OrderPaymentMethod { CASH = 'CASH', TRANSFER = 'TRANSFER', CARD = 'CARD', CHECK = 'CHECK', OTHER = 'OTHER' }

@Entity('sales_orders')
@Index('uq_sales_orders_number', ['companyId', 'number'], { unique: true })
@Index('uq_sales_orders_request', ['companyId', 'clientRequestId'], { unique: true })
export class SalesOrder {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
    @Column({ type: 'int' }) number!: number;
    @Column({ name: 'client_request_id', type: 'uuid' }) clientRequestId!: string;
    @Column({ name: 'customer_id', type: 'varchar', length: 50 }) customerId!: string;
    @Column({ name: 'customer_name', length: 200 }) customerName!: string;
    /** Precio final, IVA incluido. */
    @Column({ type: 'numeric', precision: 12, scale: 2 }) total!: string;
    @Column({ type: 'enum', enum: SalesOrderStatus, default: SalesOrderStatus.OPEN }) status!: SalesOrderStatus;
    @Column({ type: 'varchar', length: 500, nullable: true }) notes!: string | null;
    @Column({ name: 'created_by_id', type: 'uuid' }) createdById!: string;
    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('sales_order_lines')
@Index(['orderId'])
export class SalesOrderLine {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'order_id', type: 'uuid' }) orderId!: string;
    @Column({ name: 'brand_id', type: 'int', nullable: true }) brandId!: number | null;
    @Column({ name: 'brand_name', type: 'varchar', length: 100, nullable: true }) brandName!: string | null;
    @Column({ name: 'model_id', type: 'int', nullable: true }) modelId!: number | null;
    @Column({ name: 'model_name', type: 'varchar', length: 150, nullable: true }) modelName!: string | null;
    /** null = todavía no existe en el catálogo (POR IDENTIFICAR). */
    @Column({ name: 'product_id', type: 'uuid', nullable: true }) productId!: string | null;
    @Column({ length: 300 }) description!: string;
    @Column({ name: 'part_type', type: 'varchar', length: 100, nullable: true }) partType!: string | null;
    @Column({ type: 'int' }) quantity!: number;
    @Column({ name: 'unit_price', type: 'numeric', precision: 12, scale: 2 }) unitPrice!: string;
    /** Total real de la línea, IVA incluido. null = todavía sin precio real. */
    @Column({ name: 'final_total', type: 'numeric', precision: 12, scale: 2, nullable: true }) finalTotal!: string | null;
    @Column({ name: 'replaced_at', type: 'timestamptz', nullable: true }) replacedAt!: Date | null;
    @Column({ name: 'replaced_by_name', type: 'varchar', length: 150, nullable: true }) replacedByName!: string | null;
    @Column({ name: 'product_sku', type: 'varchar', length: 80, nullable: true }) productSku!: string | null;
    @Column({ name: 'product_name', type: 'varchar', length: 300, nullable: true }) productName!: string | null;
    @Column({ name: 'lot_codes', type: 'varchar', length: 200, nullable: true }) lotCodes!: string | null;
}

/** Los pagos nunca se borran ni se editan: solo se anulan. */
@Entity('sales_order_payments')
@Index('uq_sales_order_payments_request', ['companyId', 'clientRequestId'], { unique: true })
@Index(['orderId'])
export class SalesOrderPayment {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
    @Column({ name: 'order_id', type: 'uuid' }) orderId!: string;
    @Column({ name: 'client_request_id', type: 'uuid' }) clientRequestId!: string;
    @Column({ type: 'numeric', precision: 12, scale: 2 }) amount!: string;
        @Column({ type: 'varchar', length: 2 }) method!: string;
    @Column({ type: 'varchar', length: 100, nullable: true }) reference!: string | null;
    /** Quién cobró y cuándo: los pone el servidor. */
    @Column({ name: 'collected_by_id', type: 'uuid' }) collectedById!: string;
    @Column({ name: 'collected_by_name', type: 'varchar', length: 150, nullable: true }) collectedByName!: string | null;
    @CreateDateColumn({ name: 'paid_at', type: 'timestamptz' }) paidAt!: Date;
    @Column({ name: 'voided_at', type: 'timestamptz', nullable: true }) voidedAt!: Date | null;
    @Column({ name: 'voided_by_id', type: 'uuid', nullable: true }) voidedById!: string | null;
    @Column({ name: 'void_reason', type: 'varchar', length: 500, nullable: true }) voidReason!: string | null;
        @Column({ name: 'proof_key', type: 'varchar', length: 500, nullable: true }) proofKey!: string | null;
}