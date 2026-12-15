import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { DataSource, EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { CompanyReplica } from '../companies/entities/company-replica.entity';
import { ProductKind } from '../common/enums/product-kind.enum';
import { ProductType } from './entities/product-type.entity';
import { Color } from './entities/color.entity';
import { Quality } from './entities/quality.entity';
import { Condition } from './entities/condition.entity';
import { DEFAULT_CONDITION_CODE } from '../products/constants/product.constants';

import productTypesSeed from './seeds/product-types.json';
import colorsSeed from './seeds/colors.json';
import productUsagesSeed from './seeds/product-usages.json';
import qualitiesSeed from './seeds/qualities.json';
import productNamesSeed from './seeds/product-names.json';
import conditionsSeed from './seeds/conditions.json';
import { Brand } from '../devices-replica/entities/brand.entity';
import { Model } from '../devices-replica/entities/model.entity';
import { cleanDisplayName, normalizeNameKey } from '../common/helpers/normalize-name';
import { ProductName } from './entities/product-name.entity';
import { WarehouseArea } from '../products/enums/product.enums';
import { ProductUsage } from './entities/product-usage.entity';
import { Product } from '../products/entities/product.entity';
import { ProductUsageLink } from '../products/entities/product-usage-link.entity';
import { SpecDefinition } from './entities/spec-definition.entity';
import { ProductSpec } from '../products/entities/product-spec.entity';

type CatalogKey = 'types' | 'colors' | 'qualities' | 'names' | 'usages' | 'specs' | 'conditions';

interface CatalogConfig {
    entity: EntityTarget<any>;
    label: string;
    productFk?: keyof Product;                       // FK directa en products
    link?: { entity: EntityTarget<any>; fk: string }; // tabla puente
}

const CATALOGS: Record<CatalogKey, CatalogConfig> = {
    types: { entity: ProductType, label: 'tipo', productFk: 'productTypeId' },
    colors: { entity: Color, label: 'color', productFk: 'colorId' },
    qualities: { entity: Quality, label: 'calidad', productFk: 'qualityId' },
    names: { entity: ProductName, label: 'nombre', productFk: 'productNameId' },
    usages: { entity: ProductUsage, label: 'uso', link: { entity: ProductUsageLink, fk: 'usageId' } },
    specs: { entity: SpecDefinition, label: 'especificación', link: { entity: ProductSpec, fk: 'specDefinitionId' } },
    conditions: { entity: Condition, label: 'condición', productFk: 'conditionId' },
};
/** Clave del advisory lock: evita que varias instancias siembren a la vez. */
const SEED_LOCK_KEY = 730_100_1;
const INSERT_CHUNK = 500;

export interface UsageOption {
    id: string;          // UUID de product_usages (es lo que se envía al crear el producto)
    code: string;        // SELLABLE, REPAIR_PART, CUSTOMIZABLE...
    name: string;
    area: WarehouseArea;
}
export interface SelectOption {
    id: string | number;
    name: string;
    isSystem?: boolean;
}
export interface SpecOption {
    id: string;
    code: string;
    name: string;
    unit: string | null;
    isSystem: boolean;
}
export interface PartRequestFormOptions {
    types: SelectOption[];
    colors: SelectOption[];
    qualities: SelectOption[];
    brands: SelectOption[];
    names: SelectOption[];
    kinds: SelectOption[];
    usages: UsageOption[];
    specs: SpecOption[];
    conditions: SelectOption[];
}
const toUpperTrim = (v?: string) => v?.trim().toUpperCase();
@Injectable()
export class ProductCatalogsService implements OnApplicationBootstrap {
    private readonly logger = new Logger(ProductCatalogsService.name);

    constructor(private readonly dataSource: DataSource) { }

    /** Al iniciar la aplicación: completa los catálogos de TODAS las empresas ya replicadas. */
    async onApplicationBootstrap(): Promise<void> {
        await this.seedAllCompanies();
    }

    async seedAllCompanies(): Promise<void> {
        await this.dataSource.transaction(async (em) => {
            await em.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_KEY]);
            const companies = await em.find(CompanyReplica, { select: { id: true } });
            await this.seed(em, companies.map((c) => c.id));
        });
    }

    /** Llamar desde el consumer de la réplica cuando llega una empresa nueva. */
    async seedCompany(companyId: string): Promise<void> {
        await this.dataSource.transaction(async (em) => {
            await em.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_KEY]);
            await this.seed(em, [companyId]);
        });
    }

    // ------------------------------------------------------------------

    private async seed(em: EntityManager, companyIds: string[]): Promise<void> {
        if (companyIds.length === 0) {
            this.logger.log('Seed de catálogos: no hay empresas replicadas todavía.');
            return;
        }

        const types = await this.insertMissing(
            em, ProductType, companyIds,
            productTypesSeed.map((t) => ({
                kind: t.kind as ProductKind,
                code: t.code,
                name: t.name,
            })),
        );

        const colors = await this.insertMissing(
            em, Color, companyIds,
            colorsSeed.map((c) => ({ name: c.name, hex: c.hex })),
        );

        const qualities = await this.insertMissing(
            em, Quality, companyIds,
            qualitiesSeed.map((q) => ({ code: q.code, name: q.name, isSystem: q.isSystem })),
        );

        const names = await this.insertMissing(
            em, ProductName, companyIds,
            productNamesSeed.map((n) => {
                const name = cleanDisplayName(n.name);
                return { name, normalizedKey: normalizeNameKey(name) };
            }),
        );

        const usages = await this.insertMissing(
            em, ProductUsage, companyIds,
            productUsagesSeed.map((u) => ({
                code: u.code,
                name: u.name,
                area: u.area as WarehouseArea,
                isSystem: u.isSystem,
            })),
        );

        const conditions = await this.insertMissing(
            em, Condition, companyIds,
            conditionsSeed.map((c) => ({ code: c.code, name: c.name, isSystem: c.isSystem })),
        );

        // Productos existentes sin condición -> "Nuevo" de su empresa (idempotente)
        const [, backfilled] = await em.query(
            `UPDATE products p
                SET condition_id = c.id
               FROM conditions c
              WHERE c.company_id = p.company_id
                AND c.code = $1
                AND p.condition_id IS NULL`,
            [DEFAULT_CONDITION_CODE],
        );

        this.logger.log(
            `Seed de catálogos (${companyIds.length} empresa/s): ` +
            `+${types} tipos, +${colors} colores, +${qualities} calidades, +${names} nombres, ` +
            `+${conditions} condiciones, ${backfilled} productos con condición "Nuevo"`,
        );
    }

    /**
- Inserta solo lo que no existe (INSERT ... ON CONFLICT DO NOTHING).
- La clave natural la dan los UNIQUE de cada tabla, por lo que nunca
- sobrescribe lo que el usuario haya editado ni duplica.
- Devuelve cuántas filas se insertaron realmente.
     */
    private async insertMissing<T extends ObjectLiteral>(
        em: EntityManager,
        entity: EntityTarget<T>,
        companyIds: string[],
        template: QueryDeepPartialEntity<T>[],
    ): Promise<number> {
        const rows = companyIds.flatMap((companyId) =>
            template.map((t) => ({ ...t, companyId })),
        );

        let inserted = 0;
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
            const result = await em
                .createQueryBuilder()
                .insert()
                .into(entity)
                .values(rows.slice(i, i + INSERT_CHUNK) as QueryDeepPartialEntity<T>[])
                .orIgnore()
                .returning('id')
                .execute();
            inserted += result.raw.length;
        }
        return inserted;
    }
    /** Datos para llenar los selects del formulario "nueva solicitud de repuesto". */
    async getPartRequestFormOptions(companyId: string): Promise<PartRequestFormOptions> {
        const where = { companyId, status: true };
        const select = { id: true, name: true } as const;
        const selectSys = { id: true, name: true, isSystem: true } as const;
        const order = { name: 'ASC' } as const;

        const [types, colors, qualities, brands, names, usages, specs, conditions] = await Promise.all([
            this.dataSource.getRepository(ProductType).find({ where, select, order }),
            this.dataSource.getRepository(Color).find({ where, select, order }),
            this.dataSource.getRepository(Quality).find({ where, select: selectSys, order }),
            this.dataSource
                .getRepository(Brand)
                .createQueryBuilder('b')
                .select('b.brands_id', 'id')
                .addSelect('b.brands_name', 'name')
                .orderBy('b.brands_name', 'ASC')
                .getRawMany<SelectOption>(),
            this.dataSource.getRepository(ProductName).find({ where, select, order }),
            this.dataSource.getRepository(ProductUsage).find({
                where,
                select: { id: true, code: true, name: true, area: true, isSystem: true },
                order,
            }),
            this.dataSource.getRepository(SpecDefinition).find({
                where,
                select: { id: true, code: true, name: true, unit: true, isSystem: true },
                order,
            }),
            this.dataSource.getRepository(Condition).find({
                where,
                select: { id: true, code: true, name: true, isSystem: true },
                order,
            }),
        ]);

        return {
            types, colors, qualities, brands, names,
            kinds: Object.values(ProductKind).map((k) => ({ id: k, name: k })),
            usages, specs, conditions,
        };
    }
    async findModelsByBrand(brandId: number, search?: string): Promise<{ id: number; name: string }[]> {
        const qb = this.dataSource
            .getRepository(Model)
            .createQueryBuilder('m')
            .select('m.models_id', 'id')
            .addSelect('m.models_name', 'name') // ← ajusta al nombre real de la columna
            .where('m.brand = :brandId', { brandId }) // ← ajusta si la FK se llama distinto
            .orderBy('m.models_name', 'ASC');

        if (search?.trim()) {
            qb.andWhere('m.models_name ILIKE :search', { search: `%${search.trim()}%` });
        }

        const rows = await qb.getRawMany<{ id: number | string; name: string }>();
        return rows.map((r) => ({ id: Number(r.id), name: r.name }));
    }

    /** Código estable generado desde el nombre: "Memoria RAM" -> MEMORIA_RAM (MEMORIA_RAM_2 si ya existe). */
    private async uniqueCode(repo: Repository<any>, companyId: string, name: string, max: number) {
        const base =
            name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
                .slice(0, max - 4) || 'ITEM'; // deja espacio para el sufijo _N
        let code = base;
        for (let n = 2; await repo.exist({ where: { companyId, code } }); n++) {
            code = `${base}_${n}`;
        }
        return code;
    }

    async createCatalogItem(catalog: string, companyId: string, dto: any) {
        const cfg = CATALOGS[catalog as CatalogKey];
        if (!cfg) throw new BadRequestException('Catálogo inválido');

        const repo = this.dataSource.getRepository(cfg.entity);

        let data: Record<string, any>;
        switch (catalog as CatalogKey) {
            case 'types':
                data = {
                    kind: dto.kind,
                    code: toUpperTrim(dto.code),
                    name: toUpperTrim(dto.name),
                };
                break;
            case 'colors':
                data = {
                    name: toUpperTrim(dto.name),
                    hex: dto.hex ? dto.hex.trim().toUpperCase() : null,
                };
                break;
            case 'qualities':
                data = {
                    code: await this.uniqueCode(repo, companyId, dto.name, 30),
                    name: dto.name.trim(), isSystem: false,
                };
                break;
            case 'names': {
                const name = cleanDisplayName(dto.name).toUpperCase();
                data = { name, normalizedKey: normalizeNameKey(name) };
                break;
            }
            case 'usages':
                data = {
                    code: await this.uniqueCode(repo, companyId, dto.name, 50),
                    name: dto.name.trim(), area: dto.area, isSystem: false,
                };
                break;
            case 'specs':
                data = {
                    code: await this.uniqueCode(repo, companyId, dto.name, 30),
                    name: dto.name.trim(), unit: dto.unit?.trim() || null, isSystem: false,
                };
                break;
            case 'conditions':
                data = {
                    code: await this.uniqueCode(repo, companyId, dto.name, 30),
                    name: dto.name.trim(),
                    isSystem: false,
                };
                break;
        }

        try {
            return await repo.save(repo.create({ ...data, companyId }));
        } catch (e: any) {
            if (e?.code === '23505') throw new ConflictException(`Ya existe ese ${cfg.label} (código o nombre repetido)`);
            throw e;
        }
    }

    async deleteCatalogItem(catalog: string, companyId: string, id: string) {
        const cfg = CATALOGS[catalog as CatalogKey];
        if (!cfg) throw new BadRequestException('Catálogo inválido');

        const repo = this.dataSource.getRepository(cfg.entity);
        const item = await repo.findOne({ where: { id, companyId } });
        if (!item) throw new NotFoundException(`No se encontró el ${cfg.label}`);
        if ((item as any).isSystem) {
            throw new ConflictException(`El ${cfg.label} es del sistema y no se puede eliminar`);
        }

        const inUse = cfg.productFk
            ? await this.dataSource.getRepository(Product).exist({ where: { companyId, [cfg.productFk]: id } as any })
            : await this.dataSource.getRepository(cfg.link!.entity).exist({ where: { [cfg.link!.fk]: id } as any });

        const inUseMsg = `El ${cfg.label} está en uso por productos. Desactívalo en lugar de eliminarlo.`;
        if (inUse) throw new ConflictException(inUseMsg);

        try {
            await repo.delete({ id, companyId });
        } catch (e: any) {
            if (e?.code === '23503') throw new ConflictException(inUseMsg); // carrera: alguien lo usó justo ahora
            throw e;
        }
        return { id, deleted: true };
    }
}