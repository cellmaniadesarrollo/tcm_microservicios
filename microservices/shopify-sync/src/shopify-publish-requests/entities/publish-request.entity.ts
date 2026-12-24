import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

export type PublishRequestStatus = 'PENDING' | 'DONE' | 'FAILED';

@Entity('shopify_publish_requests')
@Unique('UQ_publish_request_event_product', ['eventId', 'productId'])
@Index('idx_publish_request_pending', ['status', 'nextAttemptAt'])
export class PublishRequest {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ type: 'varchar', length: 100 })
    eventId!: string;

    @Column('uuid')
    companyId!: string;

    @Column({ type: 'varchar', length: 20 })
    environment!: ShopifyEnvironment;

    @Column('uuid')
    productId!: string;

    /** Descripción para Shopify (inventario no la tiene). */
    @Column({ type: 'text', nullable: true })
    description!: string | null;

    @Column({ type: 'varchar', length: 20, default: 'PENDING' })
    status!: PublishRequestStatus;

    @Column({ type: 'int', default: 0 })
    attempts!: number;

    @Column({ type: 'timestamptz', default: () => 'now()' })
    nextAttemptAt!: Date;

    /** ACTIVE, DRAFT o STOCK_ONLY */
    @Column({ type: 'varchar', length: 20, nullable: true })
    result!: string | null;

    @Column({ type: 'text', nullable: true })
    lastError!: string | null;

    @CreateDateColumn() createdAt!: Date;
    @UpdateDateColumn() updatedAt!: Date;
}
