import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export enum InvoiceRequestStatus {
    RECEIVED = 'received',   // llegó de órdenes, aún no se procesa
    PROCESSING = 'processing',
    ISSUED = 'issued',       // autorizada por el SRI
    ERROR = 'error',
}

/** Registro de cada solicitud de factura recibida desde órdenes. Billing es la fuente de verdad del estado. */
@Entity('order_invoice_requests')
@Index('uq_oir_order', ['orderId'], { unique: true })
@Index('idx_oir_branch', ['branchId'])
@Index('idx_oir_updated', ['updatedAt'])
export class OrderInvoiceRequest {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'order_id', type: 'int' })
    orderId!: number;

    /** Viene en emisor.establishment (branchId de closeOrder). La compañía se resuelve con la réplica de sucursales. */
    @Column({ name: 'branch_id', type: 'varchar' })
    branchId!: string;

    @Column({ name: 'company_id', type: 'uuid', nullable: true })
    companyId!: string | null;

    /** emisor_id: ID del cliente de facturación (billing.id). */
    @Column({ name: 'billing_client_id', type: 'varchar', nullable: true })
    billingClientId!: string | null;

    @Column({ name: 'requested_by_user_id', type: 'varchar', nullable: true })
    requestedByUserId!: string | null;

    @Column({ name: 'payment_method_id', type: 'int', nullable: true })
    paymentMethodId!: number | null;

    @Column({ name: 'type_id', type: 'varchar', nullable: true })
    typeId!: string | null;

    @Column({ name: 'is_resend', default: false })
    isResend!: boolean;

    /** Cuántas veces llegó esta orden (original + reenvíos). */
    @Column({ name: 'received_count', type: 'int', default: 1 })
    receivedCount!: number;

    @Column({ type: 'jsonb' })
    details!: any[];

    /** Payload completo tal cual llegó, para auditar. */
    @Column({ name: 'raw_payload', type: 'jsonb' })
    rawPayload!: any;

    @Column({ type: 'varchar', length: 20, default: InvoiceRequestStatus.RECEIVED })
    status!: InvoiceRequestStatus;

    @Column({ name: 'error_message', type: 'text', nullable: true })
    errorMessage!: string | null;

    // Se llenan cuando exista la emisión real
    @Column({ name: 'invoice_id', type: 'varchar', nullable: true })
    invoiceId!: string | null;

    @Column({ name: 'invoice_number', type: 'varchar', nullable: true })
    invoiceNumber!: string | null;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
    updatedAt!: Date;

    @Column({ name: 'sri_document_id', type: 'uuid', nullable: true })
    @Index('idx_oir_sri_document')
    sriDocumentId!: string | null;
}