import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Traspaso de un repuesto entre órdenes. Une el retorno (IN) y la nueva salida (OUT). INMUTABLE. */
@Entity('stock_voucher_transfers')
@Index('uq_svt_company_request', ['companyId', 'clientRequestId'], { unique: true })
export class StockVoucherTransfer {
    @PrimaryGeneratedColumn('uuid') id!: string;
    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;
    @Column({ name: 'client_request_id', type: 'uuid' }) clientRequestId!: string;
    @Column({ name: 'from_order_id', type: 'int' }) fromOrderId!: number;
    @Column({ name: 'to_order_id', type: 'int' }) toOrderId!: number;
    @Column({ name: 'origin_line_id', type: 'uuid' }) originLineId!: string;
    @Column({ name: 'return_voucher_id', type: 'uuid' }) returnVoucherId!: string;
    @Column({ name: 'issue_voucher_id', type: 'uuid' }) issueVoucherId!: string;
    @Column({ type: 'int' }) quantity!: number;
    @Column({ name: 'created_by_id', type: 'uuid' }) createdById!: string;
    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}