import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { IdentificationType } from './enums/supplier.enums';
import { Country } from '../catalogs/entities/country.entity';
import { Brackets, DataSource, QueryFailedError, Repository } from 'typeorm';
import { CreateSupplierPayload } from './dto/create-supplier.payload';
import { RpcException } from '@nestjs/microservices';
import { Supplier } from './entities/supplier.entity';
import { ListSuppliersPayload } from './dto/list-suppliers.payload';
import { UpdateSupplierPayload } from './dto/update-supplier.payload';
import { PaymentMethod, ReceiptStatus } from '../receipts/enums/receipt.enums';
import { ReceiptPayment } from '../receipts/entities/receipt-payment.entity';
import { Receipt } from '../receipts/entities/receipt.entity';
const IDENTIFICATION_TYPE_LABELS: Record<IdentificationType, string> = {
    [IdentificationType.RUC]: 'RUC',
    [IdentificationType.CEDULA]: 'Cédula',
    [IdentificationType.PASSPORT]: 'Pasaporte',
    [IdentificationType.FOREIGN_ID]: 'Identificación del exterior',
};
const PG_UNIQUE_VIOLATION = '23505';

// Formato por tipo. FOREIGN_ID y PASSPORT son libres (solo no vacíos).
const IDENTIFICATION_RULES: Partial<Record<IdentificationType, { regex: RegExp; message: string }>> = {
    [IdentificationType.RUC]: { regex: /^\d{13}$/, message: 'El RUC debe tener 13 dígitos' },
    [IdentificationType.CEDULA]: { regex: /^\d{10}$/, message: 'La cédula debe tener 10 dígitos' },
};
const SORT_COLUMNS: Record<NonNullable<ListSuppliersPayload['sortBy']>, string> = {
    createdAt: 's.createdAt',
    code: 's.code',
    name: 's.businessName',
    identification: 's.identificationNumber',
};

const MAX_SEARCH_TOKENS = 5;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');


// ═════════ 2. CONSTANTES (fuera de la clase) ═════════
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PAYMENTS_PAGE_SIZE = 50;

// AJUSTA las claves a los valores reales de tu enum PaymentMethod
const PAYMENT_METHOD_LABELS: Record<string, string> = {
    CASH: 'Efectivo',
    TRANSFER: 'Transferencia',
    CHECK: 'Cheque',
    CARD: 'Tarjeta',
    OTHER: 'Otro',
};

const PAYMENT_STATUS_FILTERS = [
    { value: 'ACTIVE', label: 'Vigentes' },
    { value: 'VOIDED', label: 'Anulados' },
    { value: 'ALL', label: 'Todos' },
];

export interface ListSupplierPaymentsQuery {
    page?: number;
    limit?: number;
    supplierId?: string;
    method?: string;
    status?: 'ACTIVE' | 'VOIDED' | 'ALL';
    dateFrom?: string; // YYYY-MM-DD
    dateTo?: string;   // YYYY-MM-DD
    search?: string;
}

const badRequest = (message: string) => new RpcException(new BadRequestException(message));

const isDate = (s: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
@Injectable()
export class SuppliersService {
    constructor(
        @InjectRepository(Country)
        private readonly countryRepo: Repository<Country>,
        @InjectRepository(Supplier) private readonly supplierRepo: Repository<Supplier>,
        @InjectDataSource() private readonly dataSource: DataSource,
    ) { }

    async getFormOptions() {
        const countries = await this.countryRepo.find({
            select: { id: true, name: true }, // AJUSTA a las columnas reales de Country
            order: { name: 'ASC' },
        });

        const identificationTypes = Object.values(IdentificationType).map((value) => ({
            value,
            label: IDENTIFICATION_TYPE_LABELS[value],
        }));

        return { identificationTypes, countries };
    }
    async create(dto: CreateSupplierPayload, companyId: string) {
        const identificationNumber = dto.identificationNumber.trim();

        const rule = IDENTIFICATION_RULES[dto.identificationType];
        if (rule && !rule.regex.test(identificationNumber)) {
            throw new RpcException(new BadRequestException(rule.message));
        }

        const country = await this.countryRepo.findOne({ where: { id: dto.countryId }, select: { id: true } });
        if (!country) {
            throw new RpcException(new BadRequestException('El país seleccionado no existe'));
        }

        try {
            return await this.dataSource.transaction(async (manager) => {
                const repo = manager.getRepository(Supplier);

                const duplicate = await repo.findOne({
                    where: { companyId, identificationType: dto.identificationType, identificationNumber },
                    select: { id: true, code: true, businessName: true },
                });
                if (duplicate) {
                    throw new RpcException(new ConflictException(
                        `Ya existe un proveedor con esa identificación: #${duplicate.code} ${duplicate.businessName}`,
                    ));
                }

                // Serializa la generación del código por empresa dentro de la transacción
                await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`suppliers_code:${companyId}`]);
                const [{ next }] = await manager.query(
                    'SELECT COALESCE(MAX(code), 0) + 1 AS next FROM suppliers WHERE company_id = $1',
                    [companyId],
                );

                const supplier = repo.create({
                    companyId,
                    code: Number(next),
                    identificationType: dto.identificationType,
                    identificationNumber,
                    businessName: dto.businessName.trim(),
                    tradeName: dto.tradeName?.trim() || undefined,
                    countryId: dto.countryId,
                    address: dto.address.trim(),
                    phone: dto.phone?.trim() || undefined,
                    email: dto.email?.trim().toLowerCase() || undefined,
                });

                return await repo.save(supplier);
            });
        } catch (error: any) {
            if (error instanceof RpcException) throw error;

            // Red de seguridad ante una carrera: el índice único manda
            if (error instanceof QueryFailedError && (error as any).driverError?.code === PG_UNIQUE_VIOLATION) {
                throw new RpcException(new ConflictException('Ya existe un proveedor con esa identificación'));
            }
            throw error;
        }
    }

    async findAll(query: ListSuppliersPayload, companyId: string) {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;

        const qb = this.supplierRepo
            .createQueryBuilder('s')
            .leftJoin('s.country', 'c')
            .addSelect(['c.id', 'c.name']) // AJUSTA a las columnas reales de Country
            .where('s.companyId = :companyId', { companyId });

        if (query.status !== undefined) qb.andWhere('s.status = :status', { status: query.status });
        if (query.identificationType) qb.andWhere('s.identificationType = :idType', { idType: query.identificationType });
        if (query.countryId) qb.andWhere('s.countryId = :countryId', { countryId: query.countryId });

        const term = query.search?.trim();
        if (term) {
            // Escapa comodines para que "%" o "_" se busquen literalmente
            const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
            const isCode = /^\d{1,9}$/.test(term);
            qb.andWhere(new Brackets((w) => {
                w.where('s.businessName ILIKE :like', { like })
                    .orWhere('s.tradeName ILIKE :like', { like })
                    .orWhere('s.identificationNumber ILIKE :like', { like });
                if (isCode) w.orWhere('s.code = :code', { code: Number(term) });
            }));
        }

        const sortColumn = SORT_COLUMNS[query.sortBy ?? 'createdAt'];
        qb.orderBy(sortColumn, query.sortDir ?? 'DESC')
            .addOrderBy('s.id', 'ASC') // desempate: evita que la paginación repita o salte filas
            .skip((page - 1) * limit)
            .take(limit);

        const [data, total] = await qb.getManyAndCount();

        return {
            data,
            meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
        };
    }

    async findOneFull(id: string, companyId: string) {
        const supplier = await this.supplierRepo
            .createQueryBuilder('s')
            .leftJoin('s.country', 'c')
            .addSelect(['c.id', 'c.name']) // AJUSTA a las columnas reales de Country
            .where('s.id = :id', { id })
            .andWhere('s.companyId = :companyId', { companyId }) // nunca devolver proveedores de otra empresa
            .getOne();

        if (!supplier) {
            throw new RpcException(new NotFoundException('Proveedor no encontrado'));
        }
        return supplier;
    }
    async update(id: string, dto: UpdateSupplierPayload, companyId: string) {
        // Lista blanca explícita: identificationType, identificationNumber y code nunca entran aquí
        const patch: Record<string, unknown> = {};

        if (dto.businessName !== undefined) patch.businessName = dto.businessName.trim();
        if (dto.address !== undefined) patch.address = dto.address.trim();
        if (dto.countryId !== undefined) patch.countryId = dto.countryId;
        if (dto.tradeName !== undefined) patch.tradeName = dto.tradeName?.trim() || null;
        if (dto.phone !== undefined) patch.phone = dto.phone?.trim() || null;
        if (dto.email !== undefined) patch.email = dto.email?.trim().toLowerCase() || null;

        if (Object.keys(patch).length === 0) {
            throw new RpcException(new BadRequestException('No hay campos para actualizar'));
        }

        if (dto.countryId !== undefined) {
            const country = await this.countryRepo.findOne({ where: { id: dto.countryId }, select: { id: true } });
            if (!country) {
                throw new RpcException(new BadRequestException('El país seleccionado no existe'));
            }
        }

        // El companyId en el where evita editar proveedores de otra empresa
        const result = await this.supplierRepo.update({ id, companyId }, patch as any);
        if (!result.affected) {
            throw new RpcException(new NotFoundException('Proveedor no encontrado'));
        }

        return this.findOneFull(id, companyId);
    }

    async updateStatus(id: string, status: boolean, companyId: string) {
        const result = await this.supplierRepo.update({ id, companyId }, { status });
        if (!result.affected) {
            throw new RpcException(new NotFoundException('Proveedor no encontrado'));
        }
        return this.findOneFull(id, companyId);
    }




    async searchOptions(
        query: { q?: string; limit?: number; includeInactive?: boolean },
        companyId: string,
    ) {
        const limit = Math.min(query.limit ?? 20, 50);
        const term = (query.q ?? '').trim().replace(/\s+/g, ' ');
        const tokens = term ? term.split(' ').slice(0, MAX_SEARCH_TOKENS) : [];

        const qb = this.supplierRepo
            .createQueryBuilder('s')
            .select([
                's.id', 's.code', 's.identificationType', 's.identificationNumber',
                's.businessName', 's.tradeName', 's.status',
            ])
            .where('s.companyId = :companyId', { companyId });

        if (!query.includeInactive) qb.andWhere('s.status = true');

        // Cada palabra debe aparecer en algún campo (AND entre palabras, OR entre campos)
        tokens.forEach((token, i) => {
            const p = `t${i}`;
            qb.andWhere(new Brackets((w) => {
                w.where(`s.businessName ILIKE :${p}`)
                    .orWhere(`s.tradeName ILIKE :${p}`)
                    .orWhere(`s.identificationNumber ILIKE :${p}`)
                    .orWhere(`s.email ILIKE :${p}`);
                if (/^\d{1,9}$/.test(token)) w.orWhere(`s.code = :${p}n`);
            }));
            qb.setParameter(p, `%${escapeLike(token)}%`);
            if (/^\d{1,9}$/.test(token)) qb.setParameter(`${p}n`, Number(token));
        });

        // Relevancia: identificación o nombre que EMPIEZAN con lo escrito van primero
        if (term) {
            qb.setParameter('prefix', `${escapeLike(term)}%`);
            qb.orderBy(
                `CASE WHEN s.identificationNumber ILIKE :prefix THEN 0
              WHEN s.businessName ILIKE :prefix THEN 1
              WHEN s.tradeName ILIKE :prefix THEN 2
              ELSE 3 END`,
                'ASC',
            ).addOrderBy('s.businessName', 'ASC');
        } else {
            qb.orderBy('s.businessName', 'ASC');
        }
        qb.addOrderBy('s.id', 'ASC').limit(limit);

        const rows = await qb.getMany();

        return rows.map((s) => ({
            id: s.id,
            code: s.code,
            identificationType: s.identificationType,
            identificationNumber: s.identificationNumber,
            businessName: s.businessName,
            tradeName: s.tradeName ?? null,
            status: s.status,
            label: `${s.identificationNumber} - ${s.businessName}`,
        }));
    }


    /** Opciones para los selects del listado de pagos. */
    async getPaymentFilterOptions(companyId: string) {
        // Solo proveedores con ingresos vigentes (incluye inactivos: pueden tener deuda)
        const suppliers = await this.supplierRepo
            .createQueryBuilder('s')
            .select(['s.id', 's.identificationNumber', 's.businessName'])
            .where('s.companyId = :companyId', { companyId })
            .andWhere(
                `EXISTS (SELECT 1 FROM receipts r WHERE r.supplier_id = s.id AND r.status <> :voided)`,
                { voided: ReceiptStatus.VOIDED },
            )
            .orderBy('s.businessName', 'ASC')
            .getMany();

        return {
            suppliers: suppliers.map((s) => ({
                value: s.id,
                label: `${s.identificationNumber} - ${s.businessName}`,
            })),
            methods: Object.values(PaymentMethod).map((value) => ({
                value,
                label: PAYMENT_METHOD_LABELS[value] ?? value,
            })),
            statuses: PAYMENT_STATUS_FILTERS,
        };
    }

    /**
     * Pagos a proveedores. En la página 1 van primero los pendientes (uno por proveedor).
     * La paginación cuenta SOLO pagos, así los pendientes no descuadran las páginas.
     */
    async listPayments(query: ListSupplierPaymentsQuery, companyId: string) {
        const page = Math.max(Math.trunc(Number(query.page)) || 1, 1);
        const limit = Math.min(Math.max(Math.trunc(Number(query.limit)) || 10, 1), MAX_PAYMENTS_PAGE_SIZE);
        const status = query.status || 'ACTIVE';
        const { supplierId, method, dateFrom, dateTo } = query;
        const term = query.search?.trim();

        if (supplierId && !UUID_RE.test(supplierId)) throw badRequest('El proveedor no es válido');
        if (method && !Object.values(PaymentMethod).includes(method as PaymentMethod)) {
            throw badRequest('El método de pago no es válido');
        }
        if (!PAYMENT_STATUS_FILTERS.some((f) => f.value === status)) throw badRequest('El estado no es válido');
        if (dateFrom && !isDate(dateFrom)) throw badRequest('La fecha inicial no es válida');
        if (dateTo && !isDate(dateTo)) throw badRequest('La fecha final no es válida');
        if (dateFrom && dateTo && dateFrom > dateTo) throw badRequest('El rango de fechas no es válido');

        const qb = this.dataSource
            .createQueryBuilder(ReceiptPayment, 'p')
            .innerJoin('p.receipt', 'r')
            .innerJoin('r.supplier', 's')
            .where('p.companyId = :companyId', { companyId });

        if (supplierId) qb.andWhere('r.supplierId = :supplierId', { supplierId });
        if (method) qb.andWhere('p.method = :method', { method });
        if (status === 'ACTIVE') qb.andWhere('p.voidedAt IS NULL');
        if (status === 'VOIDED') qb.andWhere('p.voidedAt IS NOT NULL');
        if (dateFrom) qb.andWhere('p.paidAt >= :dateFrom', { dateFrom });
        if (dateTo) qb.andWhere('p.paidAt <= :dateTo', { dateTo });
        if (term) {
            const like = `%${escapeLike(term)}%`;
            qb.andWhere(new Brackets((w) => {
                w.where('p.reference ILIKE :like', { like })
                    .orWhere('r.documentNumber ILIKE :like', { like })
                    .orWhere('s.businessName ILIKE :like', { like })
                    .orWhere('s.identificationNumber ILIKE :like', { like });
            }));
        }

        const totals = await qb
            .clone()
            .select('COUNT(*)', 'count')
            .addSelect('COALESCE(SUM(p.amount) FILTER (WHERE p.voidedAt IS NULL), 0)::numeric(14,2)', 'paid')
            .getRawOne<{ count: string; paid: string }>();

        const rows = await qb
            .select('p.id', 'id')
            .addSelect('p.amount', 'amount')
            .addSelect(`to_char(p.paidAt, 'YYYY-MM-DD')`, 'paidAt')
            .addSelect('p.method', 'method')
            .addSelect('p.reference', 'reference')
            .addSelect('p.note', 'note')
            .addSelect('p.proofName', 'proofName')
            .addSelect('p.proofMime', 'proofMime')
            .addSelect('p.createdById', 'createdById')
            .addSelect('p.voidedAt', 'voidedAt')
            .addSelect('p.voidReason', 'voidReason')
            .addSelect('r.id', 'receiptId')
            .addSelect('r.code', 'receiptCode')
            .addSelect('r.documentNumber', 'documentNumber')
            .addSelect('s.id', 'supplierId')
            .addSelect('s.code', 'supplierCode')
            .addSelect('s.businessName', 'businessName')
            .addSelect('s.identificationNumber', 'identificationNumber')
            .orderBy('p.paidAt', 'DESC')
            .addOrderBy('p.createdAt', 'DESC')
            .addOrderBy('p.id', 'ASC')
            .offset((page - 1) * limit)
            .limit(limit)
            .getRawMany();

        const payments = rows.map((p) => ({
            type: 'PAYMENT' as const,
            id: p.id,
            supplier: {
                id: p.supplierId,
                code: Number(p.supplierCode),
                businessName: p.businessName,
                identificationNumber: p.identificationNumber,
            },
            amount: p.amount,
            paidAt: p.paidAt,
            method: { value: p.method, label: PAYMENT_METHOD_LABELS[p.method] ?? p.method },
            reference: p.reference ?? null,
            note: p.note ?? null,
            receipt: { id: p.receiptId, code: Number(p.receiptCode), documentNumber: p.documentNumber ?? null },
            proof: p.proofName ? { name: p.proofName, mime: p.proofMime } : null,
            voided: p.voidedAt ? { at: p.voidedAt, reason: p.voidReason } : null,
            createdById: p.createdById,
        }));

        const pending = page === 1 ? await this.loadPendingBySupplier(companyId, supplierId) : [];
        const total = Number(totals?.count ?? 0);
        const pendingCents = pending.reduce((sum, x) => sum + Math.round(Number(x.balance) * 100), 0);

        return {
            items: [...pending, ...payments],
            summary: {
                paidTotal: totals?.paid ?? '0.00',
                // Solo en la página 1
                pendingTotal: page === 1 ? (pendingCents / 100).toFixed(2) : null,
            },
            meta: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) },
        };
    }

    /** Saldo pendiente actual por proveedor (no depende de fechas ni de método). */
    private async loadPendingBySupplier(companyId: string, supplierId?: string) {
        const qb = this.dataSource
            .createQueryBuilder(Receipt, 'r')
            .innerJoin('r.supplier', 's')
            .select('s.id', 'supplierId')
            .addSelect('s.code', 'supplierCode')
            .addSelect('s.businessName', 'businessName')
            .addSelect('s.identificationNumber', 'identificationNumber')
            .addSelect('COUNT(*)', 'receiptCount')
            .addSelect('SUM(r.total - r.paidTotal)', 'balance')
            .addSelect(`to_char(MIN(r.issueDate), 'YYYY-MM-DD')`, 'oldestIssueDate')
            .where('r.companyId = :companyId', { companyId })
            .andWhere('r.status <> :voided', { voided: ReceiptStatus.VOIDED })
            .andWhere('r.total > r.paidTotal')
            .groupBy('s.id')
            .orderBy('balance', 'DESC')
            .addOrderBy('s.id', 'ASC');

        if (supplierId) qb.andWhere('r.supplierId = :supplierId', { supplierId });

        const rows = await qb.getRawMany();

        return rows.map((x) => ({
            type: 'PENDING' as const,
            id: `pending-${x.supplierId}`,
            supplier: {
                id: x.supplierId,
                code: Number(x.supplierCode),
                businessName: x.businessName,
                identificationNumber: x.identificationNumber,
            },
            balance: x.balance as string,
            receiptCount: Number(x.receiptCount),
            oldestIssueDate: x.oldestIssueDate as string,
        }));
    }
    async countPending(companyId: string) {
        const row = await this.dataSource
            .createQueryBuilder(Receipt, 'r')
            .select('COUNT(*)', 'receipts')
            .addSelect('COUNT(DISTINCT r.supplierId)', 'suppliers')
            .where('r.companyId = :companyId', { companyId })
            .andWhere('r.status <> :voided', { voided: ReceiptStatus.VOIDED })
            .andWhere('r.total > r.paidTotal')
            .getRawOne<{ receipts: string; suppliers: string }>();

        return { receipts: Number(row?.receipts ?? 0), suppliers: Number(row?.suppliers ?? 0) };
    }
}
