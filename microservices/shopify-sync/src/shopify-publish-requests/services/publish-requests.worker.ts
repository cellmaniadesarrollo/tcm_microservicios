import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, LessThanOrEqual, Repository } from 'typeorm';
import { ProductsReplicaService } from '../../products-replica/products-replica.service';
import { ShopifyProductLink } from '../../shopify-products/entities/shopify-product-link.entity';
import { ShopifyProductsService, type SerializedFile } from '../../shopify-products/services/shopify-products.service';
import { PublishRequest } from '../entities/publish-request.entity';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';

const LOCK_KEY = 730_400_1;
const BATCH = 5;
const MAX_ATTEMPTS = 8;
const RETRY_STEP_MS = 30_000;
const IMAGES_WAIT_MS = 5 * 60_000; // cuánto esperar fotos antes de crear como DRAFT
const MAX_IMAGES = 10;

/** La solicitud no puede procesarse todavía; no es un error. */
class NotReady extends Error { }

@Injectable()
export class PublishRequestsWorker {
    private readonly logger = new Logger(PublishRequestsWorker.name);
    private running = false;

    constructor(
        @InjectRepository(PublishRequest)
        private readonly requests: Repository<PublishRequest>,
        @InjectRepository(ShopifyProductLink)
        private readonly links: Repository<ShopifyProductLink>,
        private readonly replica: ProductsReplicaService,
        private readonly shopify: ShopifyProductsService,
        private readonly s3: AwsS3Service,
        private readonly dataSource: DataSource,
    ) { }

    @Cron(CronExpression.EVERY_10_SECONDS)
    async tick() {
        if (this.running) return;
        this.running = true;
        const qr = this.dataSource.createQueryRunner();
        try {
            await qr.connect();
            const [{ locked }] = await qr.query('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_KEY]);
            if (!locked) return;
            try {
                const batch = await this.requests.find({
                    where: { status: 'PENDING', nextAttemptAt: LessThanOrEqual(new Date()) },
                    order: { nextAttemptAt: 'ASC' },
                    take: BATCH,
                });
                for (const req of batch) await this.process(req);
            } finally {
                await qr.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
            }
        } catch (e: any) {
            this.logger.error(`Error en el worker de publicación: ${e?.message ?? e}`);
        } finally {
            await qr.release();
            this.running = false;
        }
    }

    private async process(req: PublishRequest) {
        try {
            req.result = await this.execute(req);
            req.status = 'DONE';
            req.lastError = null;
            this.logger.log(`✅ Producto ${req.productId} → ${req.result}`);
        } catch (e: any) {
            req.attempts++;
            req.lastError = e?.message ?? String(e);
            if (req.attempts >= MAX_ATTEMPTS) {
                req.status = 'FAILED';
                this.logger.error(`💀 Producto ${req.productId} falló definitivamente: ${req.lastError}`);
            } else {
                req.nextAttemptAt = new Date(Date.now() + RETRY_STEP_MS * req.attempts);
                const msg = `Producto ${req.productId} (intento ${req.attempts}/${MAX_ATTEMPTS}): ${req.lastError}`;
                if (e instanceof NotReady) this.logger.log(`⏳ ${msg}`);
                else this.logger.warn(`⚠️ ${msg}`);
            }
        }
        await this.requests.save(req);
    }

    private async execute(req: PublishRequest): Promise<string> {
        const { companyId, environment, productId } = req;

        const link = await this.links.findOne({ where: { companyId, environment, productId } });
        if (link && link.publishStatus !== 'INCOMPLETE') {
            // Ya está en Shopify: solo stock, no se pisa lo editado allá
            await this.shopify.syncStock(companyId, productId, environment);
            return 'STOCK_ONLY';
        }

        const product = await this.replica.findOne(companyId, productId);
        if (!product) throw new NotReady('el producto aún no llegó a la réplica');

        const images = (await this.replica.getImages(productId)).slice(0, MAX_IMAGES);
        if (!images.length && Date.now() - req.createdAt.getTime() < IMAGES_WAIT_MS) {
            throw new NotReady('esperando imágenes en la réplica');
        }

        const files: SerializedFile[] = [];
        for (const img of images) {
            const { buffer } = await this.s3.getObjectBuffer(img.fileKey);
            files.push({
                buffer: buffer.toString('base64'),
                originalname: img.fileName,
                mimetype: img.mimeType,
                size: buffer.length,
            });
        }
        const description = req.description || product.description?.trim() || '';
        const status = files.length && description ? 'ACTIVE' : 'DRAFT';

        await this.shopify.publish(companyId, productId, environment, files, { status, description });
        return status;
    }
}