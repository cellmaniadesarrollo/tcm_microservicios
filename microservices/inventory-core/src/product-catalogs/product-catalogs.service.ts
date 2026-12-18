import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityTarget, Repository } from 'typeorm';
import { ProductKind } from '../common/enums/product-kind.enum';
import { ProductType } from './entities/product-type.entity';
import { Color } from './entities/color.entity';
import { Quality } from './entities/quality.entity';
import { Condition } from './entities/condition.entity';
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
    productFk?: keyof Product;                        // FK directa en products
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
export class ProductCatalogsService {
    private readonly logger = new Logger(ProductCatalogsService.name);

    constructor(private readonly dataSource: DataSource) { }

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
            .addSelect('m.models_name', 'name')
            .where('m.brand = :brandId', { brandId })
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
                .slice(0, max - 4) || 'ITEM';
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
                    name: dto.name.trim(),
                    isSystem: false,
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
                    name: dto.name.trim(),
                    area: dto.area,
                    isSystem: false,
                };
                break;
            case 'specs':
                data = {
                    code: await this.uniqueCode(repo, companyId, dto.name, 30),
                    name: dto.name.trim(),
                    unit: dto.unit?.trim() || null,
                    isSystem: false,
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
            if (e?.code === '23503') throw new ConflictException(inUseMsg);
            throw e;
        }
        return { id, deleted: true };
    }

    /** No-op por si el consumer de réplica sigue llamándolo al crear una empresa nueva. */
    async seedCompany(_companyId: string): Promise<void> {
        this.logger.debug('seedCompany omitido: la carga de seeds está deshabilitada.');
    }
}