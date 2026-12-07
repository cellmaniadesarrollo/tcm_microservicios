import { BadRequestException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import { Country } from '../../catalogs/entities/country.entity';
import { Supplier } from '../../suppliers/entities/supplier.entity';
import { SuppliersService } from '../../suppliers/suppliers.service';
import { IntakeSupplierData, toSupplierPayload } from '../helpers/intake-supplier.mapper';

@Injectable()
export class IntakeSupplierService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly suppliers: SuppliersService,
    ) { }

    /** Busca el proveedor por tipo y número de identificación; si no existe, lo crea. */
    async resolve(companyId: string, data: IntakeSupplierData): Promise<string> {
        if (!data?.identificationNumber?.trim() || !data.name?.trim() || !data.address?.trim()) {
            throw new RpcException(new BadRequestException(
                'El cliente necesita identificación, nombre y dirección para registrarlo como proveedor',
            ));
        }

        const existing = await this.find(companyId, data);
        if (existing) return existing.id;

        const ecuador = await this.dataSource.manager.findOne(Country, { where: { code: 'EC' } });
        if (!ecuador) {
            throw new RpcException(new BadRequestException('No existe el país Ecuador en el catálogo'));
        }

        try {
            const created = await this.suppliers.create(toSupplierPayload(data, ecuador.id), companyId);
            return created.id;
        } catch (error) {
            // Si otra petición lo creó al mismo tiempo, se reutiliza
            const raced = await this.find(companyId, data);
            if (raced) return raced.id;
            throw error;
        }
    }

    private find(companyId: string, data: IntakeSupplierData) {
        return this.dataSource.manager.findOne(Supplier, {
            where: {
                companyId,
                identificationType: data.identificationType,
                identificationNumber: data.identificationNumber.trim(),
            },
            select: { id: true },
        });
    }
}