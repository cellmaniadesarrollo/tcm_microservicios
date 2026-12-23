import {
    Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn,
} from 'typeorm';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

export type PublishStatus = 'PUBLISHED' | 'DRAFT' | 'UNPUBLISHED' | 'INCOMPLETE';

@Entity('shopify_product_links')
@Unique('UQ_shopify_link_company_env_product', ['companyId', 'environment', 'productId'])
@Index('idx_shopify_link_company_env', ['companyId', 'environment'])
export class ShopifyProductLink {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    companyId!: string;
    @Column({ type: 'varchar', length: 255, nullable: true })
    handle!: string | null;

    /** Último formulario publicado + ids de imágenes del ERP ya enviadas a Shopify */
    @Column({ type: 'jsonb', nullable: true })
    lastPayload!: {
        form: Record<string, any>;
        /** Galería actual en Shopify, en orden */
        images?: { mediaId: string; erpImageId: string | null }[];
    } | null;

    @Column({ type: 'varchar', length: 20 })
    environment!: ShopifyEnvironment;

    /** id en products_replica (sin FK, la réplica se puede truncar) */
    @Column('uuid')
    productId!: string;

    @Column({ type: 'varchar', length: 100 })
    shopifyProductId!: string; // gid://shopify/Product/...

    @Column({ type: 'varchar', length: 100 })
    shopifyVariantId!: string;

    @Column({ type: 'varchar', length: 100 })
    inventoryItemId!: string;

    @Column({ type: 'varchar', length: 100 })
    locationId!: string;

    @Column({ type: 'varchar', length: 20, default: 'PUBLISHED' })
    publishStatus!: PublishStatus;

    /** Qué le falta a un DRAFT: 'description' | 'images'. null = registro anterior a esta columna. */
    @Column({ type: 'text', array: true, nullable: true })
    missing!: string[] | null;

    @Column({ type: 'timestamptz', nullable: true })
    lastSyncedAt!: Date | null;

    @CreateDateColumn() createdAt!: Date;
    @UpdateDateColumn() updatedAt!: Date;
}
