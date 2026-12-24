import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

@Entity('shopify_orders')
@Unique('UQ_shopify_order', ['companyId', 'environment', 'shopifyOrderId'])
@Index('idx_shopify_orders_list', ['companyId', 'environment', 'shopifyCreatedAt'])
export class ShopifyOrder {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column('uuid') companyId!: string;
    @Column({ type: 'varchar', length: 20 }) environment!: ShopifyEnvironment;

    @Column({ type: 'varchar', length: 100 }) shopifyOrderId!: string; // gid://shopify/Order/...
    @Column({ type: 'varchar', length: 50 }) name!: string;            // "#1001"
    @Column({ type: 'int', nullable: true }) orderNumber!: number | null;

    @Column({ type: 'varchar', length: 255, nullable: true }) email!: string | null;
    @Column({ type: 'varchar', length: 255, nullable: true }) customerName!: string | null;
    @Column({ type: 'varchar', length: 50, nullable: true }) phone!: string | null;

    @Column({ type: 'varchar', length: 10 }) currency!: string;
    @Column({ type: 'numeric', precision: 12, scale: 2 }) totalPrice!: string;
    @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 }) subtotalPrice!: string;
    @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 }) totalTax!: string;
    @Column({ type: 'numeric', precision: 12, scale: 2, default: 0 }) totalShipping!: string;

    /** pending | paid | partially_refunded | refunded | voided | authorized ... (tal cual Shopify) */
    @Column({ type: 'varchar', length: 30 }) financialStatus!: string;
    /** null | partial | fulfilled */
    @Column({ type: 'varchar', length: 30, nullable: true }) fulfillmentStatus!: string | null;

    @Column({ type: 'text', array: true, default: () => 'ARRAY[]::text[]' }) paymentGateways!: string[];
    @Column({ default: false }) isManualPayment!: boolean;

    @Column({ type: 'timestamptz', nullable: true }) cancelledAt!: Date | null;
    @Column({ type: 'varchar', length: 50, nullable: true }) cancelReason!: string | null;

    @Column({ type: 'jsonb', nullable: true }) shippingAddress!: Record<string, any> | null;
    @Column({ type: 'text', nullable: true }) note!: string | null;

    @Column({ type: 'timestamptz' }) shopifyCreatedAt!: Date;
    /** Guard de orden: un evento viejo no pisa uno nuevo */
    @Column({ type: 'timestamptz' }) shopifyUpdatedAt!: Date;

    @Column({ type: 'timestamptz', nullable: true }) paymentConfirmedAt!: Date | null;
    @Column({ type: 'uuid', nullable: true }) paymentConfirmedBy!: string | null;

    @Column({ type: 'varchar', length: 100, nullable: true }) trackingNumber!: string | null;
    @Column({ type: 'varchar', length: 100, nullable: true }) trackingCompany!: string | null;
    @Column({ type: 'text', nullable: true }) trackingUrl!: string | null;
    @Column({ type: 'timestamptz', nullable: true }) fulfilledAt!: Date | null;
    @Column({ type: 'uuid', nullable: true }) fulfilledBy!: string | null;

    @CreateDateColumn() createdAt!: Date;
    @UpdateDateColumn() updatedAt!: Date;
}