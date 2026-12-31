import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClientProxy, ClientProxyFactory, Transport } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { Repository } from 'typeorm';
import { NotificationLog } from '../notifications/entities/notification-log.entity';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PrintJob {
    documentId: string;
    requestId?: string;    // reimpresión manual: cada pulsación imprime
    companyId: string;
    establishment: string; // 001
    label: string;         // "FACTURA 001-001-000000046"
    path?: string;         // ruta del PrintService (por defecto /api/print)
    build: () => Record<string, unknown>;
}

@Injectable()
export class PrintDispatchService {
    private readonly logger = new Logger(PrintDispatchService.name);
    private readonly orders: ClientProxy;

    constructor(@InjectRepository(NotificationLog) private readonly logs: Repository<NotificationLog>) {
        // Orders escucha por RabbitMQ (cola orders_queue), no por TCP
        this.orders = ClientProxyFactory.create({
            transport: Transport.RMQ,
            options: {
                urls: [process.env.RABBIT_URL || 'amqp://rabbitmq:5672'],
                queue: 'orders_queue',
                queueOptions: { durable: false },
            },
        });
    }

    /** Imprime una sola vez por documento (o por pulsación si trae requestId). */
    async print(job: PrintJob) {
        const dedupeKey = job.requestId
            ? `print:${job.documentId}:${job.requestId}`
            : `print:${job.documentId}`;
        let log = await this.logs.findOne({ where: { dedupeKey } });

        if (log?.status === 'SENT') return;
        // Otra entrega del mismo evento lo está procesando
        if (log?.status === 'PENDING' && Date.now() - log.createdAt.getTime() < 60_000) return;

        if (!log) {
            try {
                log = await this.logs.save(
                    this.logs.create({
                        dedupeKey,
                        type: 'DOCUMENT_PRINT',
                        channel: 'PRINT',
                        recipient: job.establishment,
                        status: 'PENDING',
                        message: job.label,
                    }),
                );
            } catch (e: any) {
                if (e?.code === '23505') return; // gana la otra entrega
                throw e;
            }
        } else {
            log.status = 'PENDING';
            await this.logs.save(log);
        }

        try {
            const payload = job.build();
            const url = await this.resolveUrl(job.companyId, job.establishment);
            await this.post(url, payload, job.path);
            log.status = 'SENT';
            log.sentAt = new Date();
            log.errorMessage = undefined;
            this.logger.log(`🖨️ Impreso ${job.label}`);
        } catch (e: any) {
            log.status = 'FAILED';
            log.errorMessage = String(e?.message ?? e).slice(0, 500);
            this.logger.error(`No se pudo imprimir ${job.label}: ${log.errorMessage}`);
        }
        await this.logs.save(log);
    }

    private async resolveUrl(companyId: string, establishment: string): Promise<string> {
        const res = await firstValueFrom(
            this.orders
                .send(
                    { cmd: 'get_print_endpoint' },
                    {
                        internalToken: process.env.INTERNAL_SECRET,
                        user: { companyId },
                        code: establishment,
                    },
                )
                .pipe(timeout(8000)),
        );
        if (!res?.url) throw new Error('No hay URL de impresión registrada');
        return String(res.url).replace(/\/+$/, '');
    }

    private async post(baseUrl: string, payload: Record<string, unknown>, path = '/api/print') {
        let lastError: any;
        for (let i = 1; i <= 3; i++) {
            try {
                const r = await fetch(`${baseUrl}${path}`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'ngrok-skip-browser-warning': '1',
                    },
                    body: JSON.stringify(payload),
                    signal: AbortSignal.timeout(15000),
                });
                if (!r.ok) {
                    const body = await r.text();
                    const detail =
                        r.headers.get('ngrok-error-code') ??
                        body.match(/ERR_NGROK_\d+/)?.[0] ??
                        body.slice(0, 200);
                    throw new Error(`Impresora respondió ${r.status} en ${baseUrl}${path}: ${detail}`);
                }
                return;
            } catch (e: any) {
                lastError = e;
                if (i < 3) await sleep(2000);
            }
        }
        throw lastError;
    }
}