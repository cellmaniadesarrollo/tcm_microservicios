import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from 'typeorm';
import { CompanyReplica } from '../../companies/entities/company-replica.entity';

@Entity('shopify_credentials')
@Unique('UQ_shopify_credentials_company', ['companyId'])
export class ShopifyCredential {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    companyId!: string;

    @ManyToOne(() => CompanyReplica, { onDelete: 'CASCADE', nullable: false })
    @JoinColumn({ name: 'companyId' })
    company!: CompanyReplica;

    /** ej. teamcellmania-test.myshopify.com */
    @Column({ type: 'varchar', length: 255 })
    shopDomain!: string;

    /** ej. 2026-10 */
    @Column({ type: 'varchar', length: 20 })
    apiVersion!: string;

    // 🔐 Cifrados con AES-256-GCM (formato iv.tag.ciphertext en base64)
    @Column({ type: 'text' })
    adminAccessTokenEnc!: string;

    @Column({ type: 'text' })
    webhookSecretEnc!: string;

    @Column({ type: 'text', nullable: true })
    storefrontTokenEnc!: string | null;

    @Column({ type: 'text', array: true, default: () => "ARRAY['Bank Deposit']" })
    manualGatewayNames!: string[];

    @Column({ default: true })
    isActive!: boolean;

    @CreateDateColumn()
    createdAt!: Date;

    @UpdateDateColumn()
    updatedAt!: Date;
}