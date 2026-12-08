// src/stock-transfers/entities/stock-transfer.entity.ts
import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { BranchReplica } from '../../companies/entities/branch-replica.entity';
import { CompanyReplica } from '../../companies/entities/company-replica.entity';
import { TransferStatus } from '../enums/stock-transfer.enums';

/**
 * Transferencia entre sucursales. El stock se mueve al ENVIAR.
 * La recepción solo registra cómo llegó (una sola vez) y no toca stock.
 * No se cancela ni se borra: para devolver se hace otra transferencia en sentido contrario.
 */
@Entity('stock_transfers')
@Index('uq_stock_transfers_company_code', ['companyId', 'code'], { unique: true })
@Index('uq_stock_transfers_company_client_request', ['companyId', 'clientRequestId'], { unique: true })
@Index('idx_stock_transfers_origin', ['companyId', 'originBranchId', 'createdAt'])
@Index('idx_stock_transfers_destination', ['companyId', 'destinationBranchId', 'createdAt'])
@Check('chk_stock_transfers_branches', `"origin_branch_id" <> "destination_branch_id"`)
@Check('chk_stock_transfers_received_at', `("status" = 'SENT') = ("received_at" IS NULL)`)
@Check('chk_stock_transfers_received_by', `("received_at" IS NULL) = ("received_by_id" IS NULL)`)
export class StockTransfer {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    /** Correlativo por empresa (SequencesService, clave 'stock_transfer_code'). */
    @Column({ type: 'int', update: false })
    code!: number;

    @Column({ name: 'origin_branch_id', type: 'uuid', update: false })
    originBranchId!: string;

    @Column({ name: 'destination_branch_id', type: 'uuid', update: false })
    destinationBranchId!: string;

    @Column({ type: 'enum', enum: TransferStatus, default: TransferStatus.SENT })
    status!: TransferStatus;

    @Column({ type: 'varchar', length: 500, nullable: true })
    note!: string | null;

    @Column({ name: 'client_request_id', type: 'uuid', update: false })
    clientRequestId!: string;

    @Column({ name: 'request_hash', type: 'varchar', length: 64, update: false })
    requestHash!: string;

    /** Usuario que envió (sin FK: réplica de usuarios). */
    @Column({ name: 'created_by_id', type: 'uuid', update: false })
    createdById!: string;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    // ───────── Recepción ─────────

    @Column({ name: 'received_by_id', type: 'uuid', nullable: true })
    receivedById!: string | null;

    @Column({ name: 'received_at', type: 'timestamptz', nullable: true })
    receivedAt!: Date | null;

    @Column({ name: 'received_note', type: 'varchar', length: 500, nullable: true })
    receivedNote!: string | null;

    /** Idempotencia de la recepción. */
    @Column({ name: 'receive_client_request_id', type: 'uuid', nullable: true })
    receiveClientRequestId!: string | null;

    @Column({ name: 'receive_request_hash', type: 'varchar', length: 64, nullable: true })
    receiveRequestHash!: string | null;

    @ManyToOne(() => CompanyReplica, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'company_id' })
    company!: CompanyReplica;

    @ManyToOne(() => BranchReplica, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'origin_branch_id' })
    originBranch!: BranchReplica;

    @ManyToOne(() => BranchReplica, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'destination_branch_id' })
    destinationBranch!: BranchReplica;
}