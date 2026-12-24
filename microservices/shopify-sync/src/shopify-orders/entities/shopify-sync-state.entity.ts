import { Column, Entity, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

@Entity('shopify_sync_state')
@Unique('UQ_shopify_sync_state', ['companyId', 'environment'])
export class ShopifySyncState {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column('uuid') companyId!: string;
    @Column({ type: 'varchar', length: 20 }) environment!: ShopifyEnvironment;

    /** Mayor updated_at de Shopify ya procesado */
    @Column({ type: 'timestamptz', nullable: true }) ordersCursor!: Date | null;
    @Column({ type: 'timestamptz', nullable: true }) lastRunAt!: Date | null;
    @Column({ type: 'varchar', length: 20, nullable: true }) lastRunStatus!: 'OK' | 'FAILED' | null;
    @Column({ type: 'text', nullable: true }) lastError!: string | null;
    @Column({ type: 'varchar', length: 20, nullable: true }) protectedFields!: 'OK' | 'BLOCKED' | null;

    @UpdateDateColumn() updatedAt!: Date;
}