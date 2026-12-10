import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ServiceEntity } from '../../services-catalog/entities/service.entity';
import { ServiceTypeEntity } from '../../services-catalog/entities/service-type.entity';

export const ORDER_SERVICE_TYPE = 'ÓRDENES DE REPARACIÓN';
export const ORDER_SERVICES = {
    LABOR: { code: 'ORD-MANO-OBRA', name: 'MANO DE OBRA' },
    TECHNICAL: { code: 'ORD-SERV-TECNICO', name: 'SERVICIO TÉCNICO' },
} as const;

@Injectable()
export class OrderServicesCatalog {
    private readonly cache = new Map<string, { labor: ServiceEntity; technical: ServiceEntity }>();

    constructor(private readonly ds: DataSource) { }

    /** Crea el tipo y los dos servicios si no existen. Seguro ante órdenes simultáneas. */
    async ensure(companyId: string, userId: string) {
        const hit = this.cache.get(companyId);
        if (hit) return hit;

        await this.ds.createQueryBuilder().insert().into(ServiceTypeEntity)
            .values({ companyId, name: ORDER_SERVICE_TYPE, description: 'Servicios facturados desde órdenes', createdBy: userId })
            .orIgnore().execute();
        const type = await this.ds.getRepository(ServiceTypeEntity)
            .findOneOrFail({ where: { companyId, name: ORDER_SERVICE_TYPE } });

        for (const s of Object.values(ORDER_SERVICES)) {
            await this.ds.createQueryBuilder().insert().into(ServiceEntity).values({
                companyId, serviceTypeId: type.id, code: s.code, name: s.name,
                description: 'Precio variable: se toma de la orden',
                subtotal: '0.00',   // no se usa: el precio sale de la orden
                vatRateId: null,
                isActive: false,    // oculto en selectores de venta; el builder no filtra por activo
                createdBy: userId,
            }).orIgnore().execute();
        }

        const repo = this.ds.getRepository(ServiceEntity);
        const [labor, technical] = await Promise.all([
            repo.findOneOrFail({ where: { companyId, code: ORDER_SERVICES.LABOR.code } }),
            repo.findOneOrFail({ where: { companyId, code: ORDER_SERVICES.TECHNICAL.code } }),
        ]);
        const res = { labor, technical };
        this.cache.set(companyId, res);
        return res;
    }
}