import { randomUUID } from 'crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { Interval } from '@nestjs/schedule';
import { DataSource, EntityManager, In } from 'typeorm';
import { PrinterType } from '../../labels/types/labels.types';
import { LabelsService } from '../../labels/services/labels.service';
import { PrintJobItem } from '../entities/print-job-item.entity';
import { Lot } from '../../stock/entities/lot.entity';

const CHUNK = 5; // copias por bloque: debe terminar holgadamente antes del timeout

type Ctx = { companyId: string; userId: string };
type Claimed = { id: string; jobId: string; companyId: string; printer: PrinterType; lotId: string; cant: number };

@Injectable()
export class PrintJobsService {
    private readonly logger = new Logger(PrintJobsService.name);
    private readonly busy = new Set<PrinterType>();

    constructor(private readonly dataSource: DataSource, private readonly labels: LabelsService) {
        this.timer = setInterval(() => {
            this.tick().catch((e) => this.logger.error(`tick: ${e?.message}`));
        }, 2000);
        this.logger.log('Cola de impresión iniciada');
    }
    private timer: NodeJS.Timeout;

    onModuleDestroy() {
        clearInterval(this.timer);
    }
    /** Se llama DENTRO de la transacción que crea los lotes. */
    async enqueue(
        em: EntityManager,
        ctx: Ctx,
        printer: PrinterType,
        items: Array<{ lotId: string; cant: number }>,
        receiptId?: string,
    ): Promise<string> {
        const jobId = randomUUID();
        const rows = items.flatMap(({ lotId, cant }) =>
            Array.from({ length: Math.ceil(cant / CHUNK) }, (_, i) => ({
                jobId,
                companyId: ctx.companyId,
                createdBy: ctx.userId,
                receiptId,
                printer,
                lotId,
                cant: Math.min(CHUNK, cant - i * CHUNK),
            })),
        );
        await em.insert(PrintJobItem, rows);
        return jobId;
    }

    /** Crea un job manual (fuera de un ingreso). Valida que los lotes existan. */
    async createManual(ctx: Ctx, dto: { printer: PrinterType; items: { lotId: string; cant: number }[] }) {
        const ids = [...new Set(dto.items.map((i) => i.lotId))];
        const found = await this.dataSource.manager.count(Lot, {
            where: { id: In(ids), companyId: ctx.companyId },
        });
        if (found !== ids.length) {
            throw new RpcException(new BadRequestException('Alguno de los lotes no existe'));
        }
        const jobId = await this.dataSource.transaction((em) =>
            this.enqueue(em, ctx, dto.printer, dto.items),
        );
        return { jobId };
    }

    // ───── Worker ─────
    @Interval(2000)
    async tick() {
        // Bloques colgados (reinicio, caída): no sabemos si salieron
        await this.dataSource.query(
            `WITH stale AS (
               UPDATE print_job_items SET status = 'UNKNOWN', updated_at = now(),
                      error = 'Se interrumpió la impresión. Revisa la impresora.'
                WHERE status = 'PRINTING' AND updated_at < now() - interval '2 minutes'
            RETURNING job_id)
             UPDATE print_job_items SET status = 'PAUSED', updated_at = now()
              WHERE status = 'PENDING' AND job_id IN (SELECT job_id FROM stale)`,
        );
        await Promise.all(Object.values(PrinterType).map((p) => this.drain(p)));
    }

    private async drain(printer: PrinterType) {
        if (this.busy.has(printer)) return;
        this.busy.add(printer);
        try {
            let item: Claimed | undefined;
            while ((item = await this.claim(printer))) await this.process(item);
        } catch (e: any) {
            this.logger.error(`Cola ${printer}: ${e?.message}`);
        } finally {
            this.busy.delete(printer);
        }
    }

    private async claim(printer: PrinterType): Promise<Claimed | undefined> {
        try {
            const rows = await this.dataSource.query(
                `WITH c AS (
                   UPDATE print_job_items SET status = 'PRINTING', error = NULL, updated_at = now()
                    WHERE id = (SELECT id FROM print_job_items
                                 WHERE status = 'PENDING' AND printer = $1
                                 ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED)
                RETURNING id, job_id AS "jobId", company_id AS "companyId", printer, lot_id AS "lotId", cant)
                 SELECT * FROM c`,
                [printer],
            );
            return rows[0];
        } catch (e: any) {
            if (e?.code === '23505') return undefined; // otra instancia está usando la impresora
            throw e;
        }
    }

    private async process(item: Claimed) {
        let status: 'SENT' | 'FAILED' | 'UNKNOWN' = 'SENT';
        let error: string | null = null;
        try {
            const res = await this.labels.print(
                { printer: item.printer, items: [{ lotId: item.lotId, cant: item.cant }] },
                item.companyId,
            );
            const r = res.items[0];
            if (!r.ok) {
                status = r.unknown ? 'UNKNOWN' : 'FAILED';
                error = r.message;
            }
        } catch (e: any) {
            status = 'FAILED';
            error = e?.message ?? 'No se pudo realizar la impresión.';
        }
        await this.dataSource.transaction(async (em) => {
            await em.update(PrintJobItem, { id: item.id }, { status, error });
            await em.query('UPDATE print_job_items SET updated_at = now() WHERE id = $1', [item.id]);
            // Si algo falla, el resto del trabajo espera al usuario
            if (status !== 'SENT') await this.move(em, { jobId: item.jobId }, ['PENDING'], 'PAUSED');
        });
    }

    private async move(
        em: EntityManager,
        where: Partial<Pick<PrintJobItem, 'id' | 'jobId' | 'companyId'>>,
        from: PrintJobItem['status'][],
        to: PrintJobItem['status'],
    ) {
        await em
            .createQueryBuilder()
            .update(PrintJobItem)
            .set({ status: to, updatedAt: () => 'now()' } as any)
            .where({ ...where, status: In(from) })
            .execute();
    }

    // ───── Acciones del usuario ─────
    async active(ctx: Ctx) {
        const rows: Array<Omit<Claimed, 'companyId'> & { receiptId: string; status: string; error: string | null }> =
            await this.dataSource.query(
                `SELECT id, job_id AS "jobId", receipt_id AS "receiptId", printer,
                        lot_id AS "lotId", cant, status, error
                   FROM print_job_items
                  WHERE job_id IN (
                        SELECT job_id FROM print_job_items
                         WHERE company_id = $1 AND created_by = $2
                           AND (status NOT IN ('SENT','CANCELLED') OR updated_at > now() - interval '10 minutes'))
                  ORDER BY seq`,
                [ctx.companyId, ctx.userId],
            );
        if (!rows.length) return [];

        const lots = await this.dataSource.manager.find(Lot, {
            where: { id: In([...new Set(rows.map((r) => r.lotId))]), companyId: ctx.companyId },
            relations: { product: { productName: true } },
        });
        const names = new Map(
            lots.map((l) => [l.id, `${l.product.productName?.name ?? l.product.sku} · Lote ${l.code}`]),
        );

        const jobs = new Map<string, { jobId: string; receiptId: string; printer: string; items: unknown[] }>();
        for (const { jobId, receiptId, printer, ...item } of rows) {
            if (!jobs.has(jobId)) jobs.set(jobId, { jobId, receiptId, printer, items: [] });
            jobs.get(jobId)!.items.push({ ...item, name: names.get(item.lotId) ?? '' });
        }
        return [...jobs.values()];
    }

    /** Reintenta fallidas y reanuda pausadas. Las dudosas NO: se deciden una por una. */
    async retry(ctx: Ctx, jobId: string) {
        await this.move(this.dataSource.manager, { jobId, companyId: ctx.companyId }, ['FAILED', 'PAUSED'], 'PENDING');
        return { ok: true };
    }

    async reprintItem(ctx: Ctx, id: string) {
        await this.move(this.dataSource.manager, { id, companyId: ctx.companyId }, ['FAILED', 'UNKNOWN', 'SENT'], 'PENDING');
        return { ok: true };
    }

    /** El usuario revisó la impresora y la etiqueta sí salió. */
    async confirmItem(ctx: Ctx, id: string) {
        await this.move(this.dataSource.manager, { id, companyId: ctx.companyId }, ['UNKNOWN'], 'SENT');
        return { ok: true };
    }

    async cancel(ctx: Ctx, jobId: string) {
        await this.move(
            this.dataSource.manager,
            { jobId, companyId: ctx.companyId },
            ['PENDING', 'PAUSED', 'FAILED', 'UNKNOWN'],
            'CANCELLED',
        );
        return { ok: true };
    }
}