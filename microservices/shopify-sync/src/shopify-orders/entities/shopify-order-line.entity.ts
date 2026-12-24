import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('shopify_order_lines')
export class ShopifyOrderLine {
    @PrimaryGeneratedColumn('uuid') id!: string;

    @Index() @Column('uuid') orderId!: string;
    @Column({ type: 'varchar', length: 50 }) shopifyLineId!: string;

    @Column({ type: 'varchar', length: 100, nullable: true }) sku!: string | null;
    @Column({ type: 'varchar', length: 500 }) title!: string;
    @Column({ type: 'varchar', length: 255, nullable: true }) variantTitle!: string | null;
    @Column({ type: 'int' }) quantity!: number;
    @Column({ type: 'numeric', precision: 12, scale: 2 }) price!: string;
    @Column({ type: 'varchar', length: 50, nullable: true }) shopifyProductId!: string | null;

    /** Enlace por SKU con el ERP. null = línea sin producto del ERP (creado a mano en Shopify) */
    @Column({ type: 'uuid', nullable: true }) productId!: string | null;
}