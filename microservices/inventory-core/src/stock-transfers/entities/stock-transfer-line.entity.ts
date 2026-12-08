// src/stock-transfers/entities/stock-transfer-line.entity.ts
import { Check, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { Lot } from '../../stock/entities/lot.entity';
import { ReceptionStatus } from '../enums/stock-transfer.enums';
import { StockTransfer } from './stock-transfer.entity';

@Entity('stock_transfer_lines')
@Index('uq_stock_transfer_lines_no', ['transferId', 'lineNo'], { unique: true })
@Index('idx_stock_transfer_lines_lot', ['lotId'])
@Check('chk_stock_transfer_lines_quantity', `"quantity" > 0`)
@Check('chk_stock_transfer_lines_issue_note', `"reception_status" IS DISTINCT FROM 'WITH_ISSUE' OR "reception_note" IS NOT NULL`)
export class StockTransferLine {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'transfer_id', type: 'uuid' })
    transferId!: string;

    @Column({ name: 'line_no', type: 'int' })
    lineNo!: number;

    @Column({ name: 'product_id', type: 'uuid' })
    productId!: string;

    @Column({ name: 'lot_id', type: 'uuid' })
    lotId!: string;

    @Column({ type: 'int' })
    quantity!: number;

    /** Nulo mientras no se reciba. */
    @Column({ name: 'reception_status', type: 'enum', enum: ReceptionStatus, nullable: true })
    receptionStatus!: ReceptionStatus | null;

    /** Obligatoria si hay novedad. */
    @Column({ name: 'reception_note', type: 'varchar', length: 500, nullable: true })
    receptionNote!: string | null;

    @ManyToOne(() => StockTransfer, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'transfer_id' })
    transfer!: StockTransfer;

    @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'product_id' })
    product!: Product;

    @ManyToOne(() => Lot, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'lot_id' })
    lot!: Lot;
}