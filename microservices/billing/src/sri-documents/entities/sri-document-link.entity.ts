import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum DocumentLinkSource {
    ORDERS = 'ORDERS',
    SALES_ORDER = 'SALES_ORDER',
    // futuros: POS, ECOMMERCE, etc.
}

/** Vincula un documento SRI con el registro de otro sistema que lo originó. Sin FK al origen. */
@Entity('sri_document_links')
@Index('uq_sri_doc_links_source', ['companyId', 'source', 'sourceId'], { unique: true })
@Index('idx_sri_doc_links_document', ['documentId'])
export class SriDocumentLink {
    @PrimaryGeneratedColumn('uuid') id!: string;

    @Column({ name: 'company_id', type: 'uuid' }) companyId!: string;

    @Column({ name: 'document_id', type: 'uuid' }) documentId!: string;

    @Column({ type: 'varchar', length: 20 }) source!: DocumentLinkSource;

    /** Id en el sistema de origen, como texto (216, un uuid, un ObjectId...). */
    @Column({ name: 'source_id', type: 'varchar', length: 64 }) sourceId!: string;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}