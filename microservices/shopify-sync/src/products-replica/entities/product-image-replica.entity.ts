import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity('product_images_replica')
@Index('idx_pir_product_sort', ['productId', 'sortOrder'])
export class ProductImageReplica {
    @PrimaryColumn('uuid')
    id!: string;

    // Sin FK ni relación, igual que el resto de réplicas
    @Column({ name: 'product_id', type: 'uuid' })
    productId!: string;

    @Column({ name: 'file_key', length: 500 })
    fileKey!: string;

    @Column({ name: 'file_name', length: 255 })
    fileName!: string;

    @Column({ name: 'mime_type', length: 100 })
    mimeType!: string;

    @Column({ name: 'size_bytes', type: 'int' })
    sizeBytes!: number;

    @Column({ name: 'sort_order', type: 'int', default: 0 })
    sortOrder!: number;

    @Column({ name: 'is_primary', default: false })
    isPrimary!: boolean;

    @Column({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;
}