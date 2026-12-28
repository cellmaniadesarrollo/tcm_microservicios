import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity('shopify_webhook_events')
@Unique('UQ_shopify_webhook_event', ['companyId', 'eventId'])
@Index('idx_shopify_webhook_status', ['status'])
export class ShopifyWebhookEvent {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column('uuid') companyId!: string;

    /** X-Shopify-Event-Id (o Webhook-Id): clave de deduplicación */
    @Column({ type: 'varchar', length: 100 }) eventId!: string;
    @Column({ type: 'varchar', length: 50 }) topic!: string;

    @Column({ type: 'varchar', length: 20, default: 'RECEIVED' })
    status!: 'RECEIVED' | 'PROCESSED' | 'FAILED';
    @Column({ type: 'text', nullable: true }) error!: string | null;

    @Column({ type: 'jsonb' }) payload!: Record<string, any>;
    @CreateDateColumn() createdAt!: Date;
    @Column({ type: 'timestamptz', nullable: true }) processedAt!: Date | null;
}