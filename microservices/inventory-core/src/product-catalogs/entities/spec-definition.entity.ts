import {
    Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn,
    CreateDateColumn, UpdateDateColumn, Unique,
    OneToMany,
} from 'typeorm';
import { CompanyReplica } from '../../companies/entities/company-replica.entity';
import { ProductSpec } from '../../products/entities/product-spec.entity';

/** Característica técnica que se puede asignar a un producto: RAM, ROM, Batería, Pantalla... */
@Entity('spec_definitions')
@Unique('uq_spec_definitions_company_code', ['companyId', 'code'])
@Unique('uq_spec_definitions_company_name', ['companyId', 'name'])
export class SpecDefinition {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    /** Clave estable. ej: RAM, ROM, BATTERY_MAH */
    @Column({ length: 30 })
    code!: string;

    @Column({ length: 100 })
    name!: string; // ej: Memoria RAM

    /** Unidad opcional: GB, mAh, pulgadas. */
    @Column({ type: 'varchar', length: 20, nullable: true })
    unit!: string | null;

    /** true = sembrada por el sistema, no se puede eliminar. */
    @Column({ name: 'is_system', default: false })
    isSystem!: boolean;

    @Column({ default: true })
    status!: boolean;

    @ManyToOne(() => CompanyReplica, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'company_id' })
    company!: CompanyReplica;

    @CreateDateColumn({ name: 'created_at' })
    createdAt!: Date;

    @UpdateDateColumn({ name: 'updated_at' })
    updatedAt!: Date;

}