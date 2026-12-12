import { Entity, PrimaryColumn, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { Product } from './product.entity';
import { SpecDefinition } from '../../product-catalogs/entities/spec-definition.entity';

/** Valor de una especificación en un producto. Un producto tiene como máximo un valor por especificación. */
@Entity('product_specs')
@Index('idx_product_specs_spec', ['specDefinitionId'])
export class ProductSpec {
    @PrimaryColumn({ name: 'product_id', type: 'uuid' })
    productId!: string;

    @PrimaryColumn({ name: 'spec_definition_id', type: 'uuid' })
    specDefinitionId!: string;

    /** Texto libre: "8", "128", "Negro mate". null = el producto tiene la característica sin valor (NFC, 5G). */
    @Column({ type: 'varchar', length: 100, nullable: true })
    value!: string | null;

    @ManyToOne(() => Product, (p) => p.specs, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'product_id' })
    product!: Product;

    @ManyToOne(() => SpecDefinition, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'spec_definition_id' })
    specDefinition!: SpecDefinition;
}