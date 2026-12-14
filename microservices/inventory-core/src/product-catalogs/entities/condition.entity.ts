import {
    Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn,
    CreateDateColumn, UpdateDateColumn, Unique,
} from 'typeorm';
import { CompanyReplica } from '../../companies/entities/company-replica.entity';

/** Condición del producto: Nuevo, Remanufacturado, Usado, Recuperado... (independiente de la calidad). */
@Entity('conditions')
@Unique('uq_conditions_company_code', ['companyId', 'code'])
@Unique('uq_conditions_company_name', ['companyId', 'name'])
export class Condition {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ name: 'company_id', type: 'uuid' })
    companyId!: string;

    /** Clave estable (NEW, REMANUFACTURED...). No cambia aunque el usuario renombre `name`. */
    @Column({ length: 30 })
    code!: string;

    @Column({ length: 100 })
    name!: string;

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