// src/stock-transfers/entities/stock-transfer-attachment.entity.ts
import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { TransferPhotoStage } from '../enums/stock-transfer.enums';
import { StockTransferLine } from './stock-transfer-line.entity';
import { StockTransfer } from './stock-transfer.entity';

/** Evidencia fotográfica por línea, al enviar y al recibir. Solo inserción. */
@Entity('stock_transfer_attachments')
@Index('idx_stock_transfer_attachments_transfer', ['transferId'])
@Index('idx_stock_transfer_attachments_line', ['lineId'])
export class StockTransferAttachment {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    @Column({ name: 'transfer_id', type: 'uuid' })
    transferId!: string;

    @Column({ name: 'line_id', type: 'uuid' })
    lineId!: string;

    @Column({ type: 'enum', enum: TransferPhotoStage })
    stage!: TransferPhotoStage;

    @Column({ name: 'file_key', type: 'varchar', length: 500 })
    fileKey!: string;

    @Column({ name: 'original_name', type: 'varchar', length: 255 })
    originalName!: string;

    @Column({ name: 'mime_type', type: 'varchar', length: 100 })
    mimeType!: string;

    @Column({ name: 'size_bytes', type: 'int' })
    sizeBytes!: number;

    /** Base 0, dentro de su línea y etapa. */
    @Column({ name: 'sort_order', type: 'int', default: 0 })
    sortOrder!: number;

    @Column({ name: 'created_by_id', type: 'uuid' })
    createdById!: string;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @ManyToOne(() => StockTransfer, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'transfer_id' })
    transfer!: StockTransfer;

    @ManyToOne(() => StockTransferLine, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'line_id' })
    line!: StockTransferLine;
}