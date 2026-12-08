// src/stock-transfers/entities/stock-transfer-line-unit.entity.ts
import { Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { StockTransferLine } from './stock-transfer-line.entity';

/** Qué unidades (IMEI/serial) viajaron en cada línea serializada. */
@Entity('stock_transfer_line_units')
export class StockTransferLineUnit {
    @PrimaryColumn({ name: 'line_id', type: 'uuid' })
    lineId!: string;

    @PrimaryColumn({ name: 'unit_id', type: 'uuid' })
    unitId!: string;

    @ManyToOne(() => StockTransferLine, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'line_id' })
    line!: StockTransferLine;
}