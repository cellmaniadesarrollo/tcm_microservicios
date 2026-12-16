import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { createHash, randomUUID } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/enums/audit-action.enum';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { SequencesService } from '../../common/sequences/sequences.service';
import { BranchReplica } from '../../companies/entities/branch-replica.entity';
import { Product } from '../../products/entities/product.entity';
import { Lot } from '../../stock/entities/lot.entity';
import { StockUnitSerial } from '../../stock/entities/stock-unit-serial.entity';
import { StockUnit } from '../../stock/entities/stock-unit.entity';
import { UnitStatus } from '../../stock/enums/stock.enums';
import { StockService } from '../../stock/stock.service';
import { UserEmployeeCache } from '../../users-employees-events/entities/user_employee_cache.entity';
import { StockTransferAttachment } from '../entities/stock-transfer-attachment.entity';
import { StockTransferLineUnit } from '../entities/stock-transfer-line-unit.entity';
import { StockTransferLine } from '../entities/stock-transfer-line.entity';
import { StockTransfer } from '../entities/stock-transfer.entity';
import { ReceptionStatus, TransferPhotoStage, TransferStatus } from '../enums/stock-transfer.enums';

const MAX_LINES = 100;
const MAX_NOTE = 500;
const MAX_PHOTOS_PER_LINE = 5;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_PHOTO_BYTES = 25 * 1024 * 1024;
const INSERT_CHUNK = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilePayload { buffer: string; originalname: string; mimetype: string; size: number; lineIndex: number }
export interface StockTransferFilesPayload { photos?: FilePayload[] }
interface UploadedPhoto { key: string; originalName: string; mimeType: string; size: number; lineIndex: number }

export interface TransferCtx { companyId: string; userId: string; branchId: string }

interface TransferInput {
    clientRequestId: string;
    destinationBranchId: string;
    note?: string;
    lines: Array<{ lotId: string; quantity: number; unitIds: string[] }>;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const bad = (msg: string) => new RpcException(new BadRequestException(msg));
const conflict = (msg: string) => new RpcException(new ConflictException(msg));
const notFound = (msg: string) => new RpcException(new NotFoundException(msg));

const asDate = (value: unknown, label: string): string => {
    const s = String(value);
    const d = new Date(`${s}T00:00:00Z`);
    if (!DATE_RE.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
        throw bad(`La fecha "${label}" no es válida (AAAA-MM-DD)`);
    }
    return s;
};

const clampInt = (value: unknown, def: number, min: number, max: number) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def;
};

const asUuid = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !UUID_RE.test(value)) throw bad(`${label} no es válido`);
    return value.toLowerCase();
};

@Injectable()
export class StockTransfersService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly stock: StockService,
        private readonly sequences: SequencesService,
        private readonly audit: AuditLogService,
        private readonly s3: AwsS3Service,
    ) { }

    // ═════════════ Formulario ═════════════

    /** Sucursal de origen (la del usuario) y posibles destinos. */
    async getNewData(ctx: TransferCtx) {
        const branches = await this.activeBranches(this.dataSource.manager, ctx.companyId);
        const origin = branches.find((b) => b.id.toLowerCase() === ctx.branchId);
        if (!origin) throw bad('Tu sucursal no existe o está inactiva');

        return {
            originBranch: { id: origin.id, name: origin.name },
            destinationBranches: branches
                .filter((b) => b.id !== origin.id)
                .map((b) => ({ id: b.id, name: b.name })),
        };
    }

    /** Lotes del producto con disponible en la sucursal del usuario, con sus unidades. */
    async searchLots(ctx: TransferCtx, productId: string) {
        const { companyId, branchId } = ctx;
        const lots = (await this.stock.listLotsWithStock(companyId, productId, branchId))
            .filter((l) => l.available > 0);
        if (!lots.length) return [];

        const units = await this.dataSource.getRepository(StockUnit).find({
            where: { companyId, productId, branchId, status: UnitStatus.AVAILABLE, lotId: In(lots.map((l) => l.lotId)) },
            order: { createdAt: 'ASC' },
        });
        const serialsByUnit = await this.serialsByUnit(this.dataSource.manager, units.map((u) => u.id));

        return lots.map((l) => ({
            ...l,
            units: units
                .filter((u) => u.lotId === l.lotId)
                .map((u) => ({ id: u.id, serials: serialsByUnit.get(u.id) ?? [u.serial] })),
        }));
    }

    // ═════════════ Enviar ═════════════

    async create(dto: any, ctx: TransferCtx, files: StockTransferFilesPayload = {}) {
        const { companyId, userId, branchId } = ctx;

        const input = this.normalizeInput(dto);
        const { clientRequestId, ...content } = input;
        // El origen entra al hash (va al final): el mismo id desde otra sucursal es un conflicto
        const hash = createHash('sha256')
            .update(JSON.stringify({ ...content, originBranchId: branchId }))
            .digest('hex');

        if (input.destinationBranchId === branchId) throw bad('La sucursal destino debe ser distinta a la tuya');

        const where = { companyId, clientRequestId };
        const select = { id: true, requestHash: true } as const;

        const already = await this.dataSource.manager.findOne(StockTransfer, { where, select });
        if (already) return this.replay(this.dataSource.manager, companyId, already, hash);

        // Fotos a S3 antes de la transacción
        const transferId = randomUUID();
        const photos = await this.uploadPhotos(companyId, transferId, files, input.lines.length);
        const cleanup = () => Promise.all(photos.map((p) => this.s3.deleteObject(p.key)));

        try {
            const result = await this.dataSource.transaction(async (em) => {
                await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`stock_transfer_req:${companyId}:${clientRequestId}`]);

                const existing = await em.findOne(StockTransfer, { where, select });
                if (existing) return this.replay(em, companyId, existing, hash);

                const activeIds = new Set((await this.activeBranches(em, companyId)).map((b) => b.id.toLowerCase()));
                if (!activeIds.has(branchId)) throw bad('Tu sucursal no existe o está inactiva');
                if (!activeIds.has(input.destinationBranchId)) throw bad('La sucursal destino no existe o está inactiva');

                const code = await this.sequences.reserve(em, companyId, 'stock_transfer_code');
                const lineIds = input.lines.map(() => randomUUID());

                const moved = await this.stock.registerTransfer(em, {
                    companyId,
                    userId,
                    originBranchId: branchId,
                    destinationBranchId: input.destinationBranchId,
                    reference: { type: 'STOCK_TRANSFER', id: transferId },
                    lines: input.lines.map((l, i) => ({ lineRef: lineIds[i], lotId: l.lotId, quantity: l.quantity, unitIds: l.unitIds })),
                });
                const productByLine = new Map(moved.map((m) => [m.lineRef, m.productId] as [string, string]));

                await em.insert(StockTransfer, {
                    id: transferId,
                    companyId,
                    code,
                    originBranchId: branchId,
                    destinationBranchId: input.destinationBranchId,
                    status: TransferStatus.SENT,
                    note: input.note ?? null,
                    clientRequestId,
                    requestHash: hash,
                    createdById: userId,
                });

                await em.insert(StockTransferLine, input.lines.map((l, i) => ({
                    id: lineIds[i],
                    transferId,
                    lineNo: i + 1,
                    productId: productByLine.get(lineIds[i])!,
                    lotId: l.lotId,
                    quantity: l.quantity,
                })));

                const unitRows = input.lines.flatMap((l, i) => l.unitIds.map((unitId) => ({ lineId: lineIds[i], unitId })));
                for (let i = 0; i < unitRows.length; i += INSERT_CHUNK) {
                    await em.insert(StockTransferLineUnit, unitRows.slice(i, i + INSERT_CHUNK));
                }

                if (photos.length) {
                    const sortByLine = new Map<number, number>();
                    await em.insert(StockTransferAttachment, photos.map((p) => {
                        const sortOrder = sortByLine.get(p.lineIndex) ?? 0;
                        sortByLine.set(p.lineIndex, sortOrder + 1);
                        return {
                            companyId,
                            transferId,
                            lineId: lineIds[p.lineIndex],
                            stage: TransferPhotoStage.SEND,
                            fileKey: p.key,
                            originalName: p.originalName,
                            mimeType: p.mimeType,
                            sizeBytes: p.size,
                            sortOrder,
                            createdById: userId,
                        };
                    }));
                }

                await this.audit.log(em, {
                    companyId, entity: StockTransfer, entityId: transferId,
                    action: AuditAction.CREATED, userId,
                });

                return this.summary(em, companyId, transferId, false);
            });

            if (result.replayed) await cleanup();
            return result;
        } catch (error: any) {
            await cleanup();
            if (error?.code === '23505') {
                if (String(error.constraint ?? '') === 'uq_stock_transfers_company_client_request') {
                    const existing = await this.dataSource.manager.findOne(StockTransfer, { where, select });
                    if (existing) return this.replay(this.dataSource.manager, companyId, existing, hash);
                }
                throw conflict('Conflicto al registrar la transferencia, intenta de nuevo');
            }
            throw error;
        }
    }

    // ═════════════ Recibir ═════════════

    /** Solo registra cómo llegó. NO mueve stock. Una sola vez, desde la sucursal destino. */
    async receive(id: string, dto: any, ctx: TransferCtx, files: StockTransferFilesPayload = {}) {
        const { companyId, userId, branchId } = ctx;
        const input = this.normalizeReceipt(dto);
        const { clientRequestId, ...content } = input;
        const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex');

        // Validar acceso antes de subir nada a S3
        const current = await this.findVisible(this.dataSource.manager, ctx, id);
        if (current.destinationBranchId.toLowerCase() !== branchId) {
            throw bad('Solo la sucursal destino puede recibir la transferencia');
        }
        if (current.status !== TransferStatus.SENT) {
            return this.replayReceipt(this.dataSource.manager, ctx, current, clientRequestId, hash);
        }

        const photos = await this.uploadPhotos(companyId, id, files, input.lines.length);
        const cleanup = () => Promise.all(photos.map((p) => this.s3.deleteObject(p.key)));

        try {
            const result = await this.dataSource.transaction(async (em) => {
                // Bloquea la cabecera: dos recepciones simultáneas se atienden una tras otra
                const transfer = await em.findOne(StockTransfer, {
                    where: { id, companyId }, lock: { mode: 'pessimistic_write' },
                });
                if (!transfer) throw notFound('La transferencia no existe');
                if (transfer.status !== TransferStatus.SENT) {
                    return this.replayReceipt(em, ctx, transfer, clientRequestId, hash);
                }

                const lines = await em.find(StockTransferLine, { where: { transferId: id } });
                const known = new Set(lines.map((l) => l.id));
                if (input.lines.length !== lines.length || input.lines.some((l) => !known.has(l.lineId))) {
                    throw bad('Debes indicar cómo llegó cada línea de la transferencia');
                }

                for (const l of input.lines) {
                    await em.update(StockTransferLine, { id: l.lineId, transferId: id }, {
                        receptionStatus: l.status,
                        receptionNote: l.note ?? null,
                    });
                }

                const status = input.lines.some((l) => l.status === ReceptionStatus.WITH_ISSUE)
                    ? TransferStatus.RECEIVED_WITH_ISSUES
                    : TransferStatus.RECEIVED_OK;

                await em.update(StockTransfer, { id, companyId }, {
                    status,
                    receivedById: userId,
                    receivedAt: new Date(),
                    receivedNote: input.note ?? null,
                    receiveClientRequestId: clientRequestId,
                    receiveRequestHash: hash,
                });

                if (photos.length) {
                    const sortByLine = new Map<number, number>();
                    await em.insert(StockTransferAttachment, photos.map((p) => {
                        const sortOrder = sortByLine.get(p.lineIndex) ?? 0;
                        sortByLine.set(p.lineIndex, sortOrder + 1);
                        return {
                            companyId,
                            transferId: id,
                            lineId: input.lines[p.lineIndex].lineId,
                            stage: TransferPhotoStage.RECEIVE,
                            fileKey: p.key,
                            originalName: p.originalName,
                            mimeType: p.mimeType,
                            sizeBytes: p.size,
                            sortOrder,
                            createdById: userId,
                        };
                    }));
                }

                await this.audit.log(em, {
                    companyId, entity: StockTransfer, entityId: id,
                    action: AuditAction.UPDATED, userId,
                    changes: { status: { from: TransferStatus.SENT, to: status } },
                });

                return this.detail(em, ctx, id, false);
            });

            if (result.replayed) await cleanup();
            return result;
        } catch (error) {
            await cleanup();
            throw error;
        }
    }

    // ═════════════ Consultas ═════════════

    /** Solo lo que la sucursal del usuario envió o le enviaron. */
    async list(ctx: TransferCtx, query: any = {}) {
        const { companyId, branchId } = ctx;
        const page = clampInt(query.page, 1, 1, 100_000);
        const limit = clampInt(query.limit, 20, 1, 100);
        const dir: 'ASC' | 'DESC' = String(query.sortDir ?? 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
        const sortCol = query.sortBy === 'code' ? 't.code' : 't.createdAt';

        const qb = this.dataSource
            .createQueryBuilder(StockTransfer, 't')
            .where('t.companyId = :companyId', { companyId });

        if (query.box === 'OUTGOING') qb.andWhere('t.originBranchId = :branchId', { branchId });
        else if (query.box === 'INCOMING') qb.andWhere('t.destinationBranchId = :branchId', { branchId });
        else if (query.box) throw bad('La bandeja no es válida');
        else qb.andWhere('(t.originBranchId = :branchId OR t.destinationBranchId = :branchId)', { branchId });

        if (query.status) {
            if (!Object.values(TransferStatus).includes(query.status)) throw bad('El estado no es válido');
            qb.andWhere('t.status = :status', { status: query.status });
        }

        const from = query.from ? asDate(query.from, 'desde') : null;
        const to = query.to ? asDate(query.to, 'hasta') : null;
        if (from && to && from > to) throw bad('La fecha "desde" no puede ser posterior a "hasta"');
        if (from) qb.andWhere(`(t.created_at AT TIME ZONE 'America/Guayaquil')::date >= :from`, { from });
        if (to) qb.andWhere(`(t.created_at AT TIME ZONE 'America/Guayaquil')::date <= :to`, { to });

        const search = String(query.search ?? '').trim().slice(0, 100);
        if (search) {
            if (/^\d{1,9}$/.test(search)) {
                qb.andWhere('t.code = :code', { code: Number(search) });
            } else {
                qb.andWhere(
                    `EXISTS (SELECT 1 FROM stock_transfer_lines sl
                               JOIN products p ON p.id = sl.product_id
                              WHERE sl.transfer_id = t.id AND p.sku ILIKE :like)`,
                    { like: `%${search.replace(/[\\%_]/g, '\\$&')}%` },
                );
            }
        }

        const [rows, total] = await qb
            .orderBy(sortCol, dir)
            .addOrderBy('t.id', 'ASC')
            .skip((page - 1) * limit)
            .take(limit)
            .getManyAndCount();

        const em = this.dataSource.manager;
        const lines = rows.length
            ? await em.find(StockTransferLine, { where: { transferId: In(rows.map((r) => r.id)) } })
            : [];
        const branchName = await this.branchNames(em, rows.flatMap((r) => [r.originBranchId, r.destinationBranchId]));
        const userName = await this.userNames(em, rows.flatMap((r) => [r.createdById, r.receivedById]));
        const products = await this.productsByTransfer(em, companyId, lines);

        const items = rows.map((t) => {
            const own = lines.filter((l) => l.transferId === t.id);
            return {
                id: t.id,
                code: t.code,
                status: t.status,
                box: t.originBranchId.toLowerCase() === branchId ? 'OUTGOING' : 'INCOMING',
                originBranch: { id: t.originBranchId, name: branchName.get(t.originBranchId) ?? null },
                destinationBranch: { id: t.destinationBranchId, name: branchName.get(t.destinationBranchId) ?? null },
                createdBy: { id: t.createdById, name: userName.get(t.createdById) ?? null },
                createdAt: t.createdAt,
                receivedBy: t.receivedById
                    ? { id: t.receivedById, name: userName.get(t.receivedById) ?? null }
                    : null,
                receivedAt: t.receivedAt,
                lineCount: own.length,
                totalQuantity: own.reduce((s, l) => s + l.quantity, 0),
                issueCount: own.filter((l) => l.receptionStatus === ReceptionStatus.WITH_ISSUE).length,
                products: products.get(t.id) ?? [],
                ...this.receiveState(t, branchId),
            };
        });

        return { items, meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) } };
    }

    async getDetail(ctx: TransferCtx, id: string) {
        const { replayed, ...detail } = await this.detail(this.dataSource.manager, ctx, id, false);
        return detail;
    }

    // ═════════════ Internos ═════════════

    /** Si la sucursal del usuario no es origen ni destino, responde como si no existiera. */
    private async findVisible(em: EntityManager, ctx: TransferCtx, id: string) {
        const t = await em.findOne(StockTransfer, { where: { id, companyId: ctx.companyId } });
        if (!t || ![t.originBranchId, t.destinationBranchId].some((b) => b.toLowerCase() === ctx.branchId)) {
            throw notFound('La transferencia no existe');
        }
        return t;
    }

    /** Regla única de "se puede recibir", compartida por listado y detalle. */
    private receiveState(t: StockTransfer, branchId: string) {
        if (t.status !== TransferStatus.SENT) return { canReceive: false, receiveBlock: 'ALREADY_RECEIVED' };
        if (t.destinationBranchId.toLowerCase() !== branchId) return { canReceive: false, receiveBlock: 'NOT_DESTINATION' };
        return { canReceive: true, receiveBlock: null };
    }

    private async replayReceipt(
        em: EntityManager, ctx: TransferCtx, t: StockTransfer, clientRequestId: string, hash: string,
    ) {
        if (t.receiveClientRequestId !== clientRequestId) throw conflict('La transferencia ya fue recibida');
        if (t.receiveRequestHash !== hash) throw conflict('Ese clientRequestId ya se usó con datos distintos');
        return this.detail(em, ctx, t.id, true);
    }

    private async detail(em: EntityManager, ctx: TransferCtx, id: string, replayed: boolean) {
        const t = await this.findVisible(em, ctx, id);
        const base = await this.summary(em, ctx.companyId, id, replayed);
        const userName = await this.userNames(em, [t.createdById, t.receivedById]);
        const person = (userId: string) => ({ id: userId, name: userName.get(userId) ?? null });

        return {
            ...base,
            createdBy: person(t.createdById),
            receivedBy: t.receivedById ? person(t.receivedById) : null,
            receivedAt: t.receivedAt,
            receivedNote: t.receivedNote,
            ...this.receiveState(t, ctx.branchId),
        };
    }

    private async branchNames(em: EntityManager, ids: string[]) {
        if (!ids.length) return new Map<string, string>();
        const rows = await em.find(BranchReplica, { where: { id: In([...new Set(ids)]) } });
        return new Map(rows.map((b) => [b.id, b.name] as [string, string]));
    }

    private async userNames(em: EntityManager, ids: Array<string | null>) {
        const list = [...new Set(ids.filter((x): x is string => !!x))];
        if (!list.length) return new Map<string, string>();
        const rows = await em.find(UserEmployeeCache, {
            where: { id: In(list) },
            select: { id: true, first_name: true, last_name: true },
        });
        return new Map(rows.map((u) => [u.id, `${u.first_name} ${u.last_name}`.trim()] as [string, string]));
    }

    /** Productos de cada transferencia, con la primera foto de envío de cada producto (si hay). */
    private async productsByTransfer(em: EntityManager, companyId: string, lines: StockTransferLine[]) {
        type Item = {
            productId: string;
            sku: string | null;
            name: string | null;
            models: string[];
            quantity: number;
            photo: { id: string; url: string } | null;
        };

        const result = new Map<string, Item[]>();
        if (!lines.length) return result;

        const [products, attachments] = await Promise.all([
            em.find(Product, {
                where: { id: In([...new Set(lines.map((l) => l.productId))]), companyId },
                relations: { productName: true, compatibleModels: { model: true } },
                select: {
                    id: true,
                    sku: true,
                    productName: { id: true, name: true },
                    compatibleModels: {
                        productId: true,
                        modelId: true,
                        model: { models_id: true, models_name: true },
                    },
                },
            }),
            em.find(StockTransferAttachment, {
                where: {
                    companyId,
                    transferId: In([...new Set(lines.map((l) => l.transferId))]),
                    stage: TransferPhotoStage.SEND,
                },
                select: { id: true, lineId: true, fileKey: true, sortOrder: true },
                order: { sortOrder: 'ASC', id: 'ASC' },
            }),
        ]);

        const productById = new Map(products.map((p) => [p.id, p]));

        const photoByLine = new Map<string, { id: string; fileKey: string }>();
        for (const a of attachments) {
            if (a.lineId && !photoByLine.has(a.lineId)) photoByLine.set(a.lineId, a);
        }

        // Agrupa por transferencia + producto: varios lotes del mismo producto suman
        const grouped = new Map<string, Map<string, { quantity: number; photo?: { id: string; fileKey: string } }>>();
        for (const l of [...lines].sort((a, b) => a.lineNo - b.lineNo)) {
            let byProduct = grouped.get(l.transferId);
            if (!byProduct) grouped.set(l.transferId, (byProduct = new Map()));

            let entry = byProduct.get(l.productId);
            if (!entry) byProduct.set(l.productId, (entry = { quantity: 0 }));

            entry.quantity += l.quantity;
            entry.photo ??= photoByLine.get(l.id);
        }

        await Promise.all([...grouped].map(async ([transferId, byProduct]) => {
            const items = await Promise.all([...byProduct].map(async ([productId, entry]): Promise<Item> => {
                const p = productById.get(productId);
                return {
                    productId,
                    sku: p?.sku ?? null,
                    name: p?.productName?.name ?? null,
                    models: (p?.compatibleModels ?? [])
                        .flatMap((pm) => (pm.model ? [pm.model.models_name] : []))
                        .sort((a, b) => a.localeCompare(b, 'es')),
                    quantity: entry.quantity,
                    photo: entry.photo
                        ? { id: entry.photo.id, url: await this.s3.getPresignedUrl(entry.photo.fileKey) }
                        : null,
                };
            }));
            result.set(transferId, items);
        }));

        return result;
    }

    private normalizeReceipt(dto: any) {
        if (!dto || typeof dto !== 'object') throw bad('Datos de la recepción inválidos');

        const text = (value: unknown, label: string) => {
            const s = typeof value === 'string' ? value.trim() : '';
            if (s.length > MAX_NOTE) throw bad(`${label} no puede superar ${MAX_NOTE} caracteres`);
            return s || undefined;
        };

        if (!Array.isArray(dto.lines) || !dto.lines.length) throw bad('Indica cómo llegó cada línea');
        if (dto.lines.length > MAX_LINES) throw bad(`Máximo ${MAX_LINES} líneas`);

        const lines = dto.lines.map((l: any, i: number) => {
            const label = `Línea ${i + 1}`;
            const status = l?.status as ReceptionStatus;
            if (!Object.values(ReceptionStatus).includes(status)) throw bad(`${label}: indica si llegó con o sin novedad`);
            const note = text(l?.note, `${label}: la nota`);
            if (status === ReceptionStatus.WITH_ISSUE && !note) throw bad(`${label}: describe la novedad`);
            return { lineId: asUuid(l?.lineId, `${label}: la línea`), status, note };
        });
        if (new Set(lines.map((l) => l.lineId)).size !== lines.length) throw bad('Hay líneas repetidas');

        // El orden de las líneas se conserva: photos_<n> apunta a lines[n]
        return {
            clientRequestId: asUuid(dto.clientRequestId, 'clientRequestId'),
            note: text(dto.note, 'La nota'),
            lines,
        };
    }

    private activeBranches(em: EntityManager, companyId: string) {
        return em.find(BranchReplica, { where: { company: { id: companyId }, status: true }, order: { name: 'ASC' } });
    }

    private async serialsByUnit(em: EntityManager, unitIds: string[]) {
        const map = new Map<string, string[]>();
        if (!unitIds.length) return map;
        const rows = await em.find(StockUnitSerial, { where: { unitId: In(unitIds) }, order: { position: 'ASC' } });
        for (const s of rows) map.set(s.unitId, [...(map.get(s.unitId) ?? []), s.value]);
        return map;
    }

    /** Debe llegar ya normalizado: el orden de las claves alimenta el hash (campos nuevos al final). */
    private normalizeInput(dto: any): TransferInput {
        if (!dto || typeof dto !== 'object') throw bad('Datos de la transferencia inválidos');

        const note = typeof dto.note === 'string' ? dto.note.trim() : '';
        if (note.length > MAX_NOTE) throw bad(`La nota no puede superar ${MAX_NOTE} caracteres`);

        if (!Array.isArray(dto.lines) || !dto.lines.length) throw bad('Agrega al menos una línea');
        if (dto.lines.length > MAX_LINES) throw bad(`Máximo ${MAX_LINES} líneas por transferencia`);

        const lines = dto.lines.map((l: any, i: number) => {
            const label = `Línea ${i + 1}`;
            const quantity = Number(l?.quantity);
            if (!Number.isInteger(quantity) || quantity <= 0) throw bad(`${label}: la cantidad debe ser un entero mayor a 0`);
            const rawUnits = l?.unitIds ?? [];
            if (!Array.isArray(rawUnits)) throw bad(`${label}: unitIds debe ser una lista`);
            const unitIds: string[] = rawUnits.map((u: unknown) => asUuid(u, `${label}: la unidad`)).sort();
            if (new Set(unitIds).size !== unitIds.length) throw bad(`${label}: hay unidades repetidas`);
            return { lotId: asUuid(l?.lotId, `${label}: el lote`), quantity, unitIds };
        });

        return {
            clientRequestId: asUuid(dto.clientRequestId, 'clientRequestId'),
            destinationBranchId: asUuid(dto.destinationBranchId, 'La sucursal destino'),
            note: note || undefined,
            lines,
        };
    }

    private async replay(
        em: EntityManager, companyId: string, existing: Pick<StockTransfer, 'id' | 'requestHash'>, hash: string,
    ) {
        if (existing.requestHash !== hash) throw conflict('Ese clientRequestId ya se usó con datos distintos');
        return this.summary(em, companyId, existing.id, true);
    }

    private async summary(em: EntityManager, companyId: string, transferId: string, replayed: boolean) {
        const transfer = await em.findOne(StockTransfer, { where: { id: transferId, companyId } });
        if (!transfer) throw notFound('La transferencia no existe');

        const lines = await em.find(StockTransferLine, { where: { transferId }, order: { lineNo: 'ASC' } });
        const lineIds = lines.map((l) => l.id);

        const branches = await em.find(BranchReplica, {
            where: { id: In([transfer.originBranchId, transfer.destinationBranchId]) },
        });
        const lots = await em.find(Lot, { where: { id: In(lines.map((l) => l.lotId)), companyId } });
        const products = await em.find(Product, {
            where: { id: In(lines.map((l) => l.productId)), companyId },
            select: { id: true, sku: true },
        });
        const lineUnits = await em.find(StockTransferLineUnit, { where: { lineId: In(lineIds) } });
        const serials = await this.serialsByUnit(em, lineUnits.map((u) => u.unitId));
        const attachments = await em.find(StockTransferAttachment, {
            where: { transferId, companyId }, order: { sortOrder: 'ASC' },
        });
        const photos = await Promise.all(attachments.map(async (a) => ({
            lineId: a.lineId,
            photo: {
                id: a.id,
                stage: a.stage,
                originalName: a.originalName,
                mimeType: a.mimeType,
                sizeBytes: a.sizeBytes,
                url: await this.s3.getPresignedUrl(a.fileKey),
            },
        })));

        const branch = (id: string) => ({ id, name: branches.find((b) => b.id === id)?.name ?? null });

        return {
            id: transfer.id,
            code: transfer.code,
            status: transfer.status,
            originBranch: branch(transfer.originBranchId),
            destinationBranch: branch(transfer.destinationBranchId),
            note: transfer.note,
            createdById: transfer.createdById,
            createdAt: transfer.createdAt,
            lines: lines.map((l) => ({
                id: l.id,
                lineNo: l.lineNo,
                productId: l.productId,
                productSku: products.find((p) => p.id === l.productId)?.sku ?? null,
                lotId: l.lotId,
                lotCode: lots.find((x) => x.id === l.lotId)?.code ?? null,
                quantity: l.quantity,
                receptionStatus: l.receptionStatus ?? null,
                receptionNote: l.receptionNote ?? null,
                units: lineUnits
                    .filter((u) => u.lineId === l.id)
                    .map((u) => ({ unitId: u.unitId, serials: serials.get(u.unitId) ?? [] })),
                attachments: photos.filter((p) => p.lineId === l.id).map((p) => p.photo),
            })),
            replayed,
        };
    }

    /** Revalida (llega por RPC) y sube a S3. Si una subida falla, borra las que sí subieron. */
    private async uploadPhotos(
        companyId: string, transferId: string, files: StockTransferFilesPayload, lineCount: number,
    ): Promise<UploadedPhoto[]> {
        const list = files?.photos ?? [];
        if (!Array.isArray(list)) throw bad('Las fotos no son válidas');

        const perLine = new Map<number, number>();
        let totalBytes = 0;

        const items = list.map((f) => {
            const idx = Number(f?.lineIndex);
            if (!Number.isInteger(idx) || idx < 0 || idx >= lineCount) throw bad('Hay fotos de una línea que no existe');
            const count = (perLine.get(idx) ?? 0) + 1;
            if (count > MAX_PHOTOS_PER_LINE) throw bad(`Máximo ${MAX_PHOTOS_PER_LINE} fotos por línea (línea ${idx + 1})`);
            perLine.set(idx, count);

            if (!f?.mimetype?.startsWith('image/')) throw bad('Las fotos deben ser imágenes');
            const buf = Buffer.from(String(f.buffer ?? ''), 'base64');
            if (!buf.length) throw bad(`La foto ${f.originalname} está vacía`);
            if (buf.length > MAX_PHOTO_BYTES) throw bad(`La foto ${f.originalname} es demasiado grande`);
            totalBytes += buf.length;
            if (totalBytes > MAX_TOTAL_PHOTO_BYTES) throw bad('Las fotos superan el tamaño total permitido (25 MB)');

            return { f, buf, lineIndex: idx };
        });

        const prefix = `stock-transfers/${companyId}/${transferId}/`;
        const results = await Promise.allSettled(
            items.map((it) => this.s3.uploadBuffer(it.buf, it.f.originalname, it.f.mimetype, prefix)),
        );

        const uploaded: UploadedPhoto[] = [];
        results.forEach((r, i) => {
            if (r.status !== 'fulfilled') return;
            uploaded.push({
                key: r.value,
                originalName: items[i].f.originalname.slice(0, 255),
                mimeType: items[i].f.mimetype,
                size: items[i].buf.length,
                lineIndex: items[i].lineIndex,
            });
        });
        if (uploaded.length !== items.length) {
            await Promise.all(uploaded.map((u) => this.s3.deleteObject(u.key)));
            throw new RpcException(new InternalServerErrorException('No se pudieron subir las fotos'));
        }
        return uploaded;
    }
}