import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { KafkaConsumerService } from '../../kafka/kafka.consumer';
import { PublishRequest } from '../entities/publish-request.entity';

const TOPIC = 'ms.inventory.core.product.publish.requested';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Contrato de `data`:
 * {
 *   companyId: uuid,
 *   environment: 'development',
 *   products: [{ productId: uuid, description?: string }]
 * }
 * Solo guarda la solicitud; publicar lo hace PublishRequestsWorker.
 */
@Injectable()
export class PublishRequestsListener {
    private readonly logger = new Logger(PublishRequestsListener.name);

    constructor(
        @InjectRepository(PublishRequest)
        private readonly repo: Repository<PublishRequest>,
        private readonly kafkaConsumer: KafkaConsumerService,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(TOPIC, (_type, data, eventId) => this.handle(data, eventId));
    }

    private async handle(data: any, eventId?: string) {
        // Un evento mal formado no se arregla reintentando: se registra y se descarta
        if (!eventId || !UUID.test(data?.companyId ?? '') || !Array.isArray(data?.products)) {
            this.logger.error(`Solicitud inválida descartada: ${JSON.stringify({ eventId, data })}`);
            return;
        }
        // La ubicación y el stock todavía son de prueba
        if (data.environment !== 'development') {
            this.logger.error(`Entorno "${data.environment}" no habilitado para autopublicación (evento ${eventId})`);
            return;
        }

        const rows = data.products
            .filter((p: any) => {
                const ok = UUID.test(p?.productId ?? '');
                if (!ok) this.logger.warn(`productId inválido ignorado: ${p?.productId}`);
                return ok;
            })
            .map((p: any) => ({
                eventId,
                companyId: data.companyId,
                environment: data.environment,
                productId: p.productId,
                description: typeof p.description === 'string' && p.description.trim() ? p.description.trim() : null,
            }));
        if (!rows.length) return;

        // orIgnore: si Kafka reentrega el mismo evento, no se duplica
        await this.repo.createQueryBuilder().insert().values(rows).orIgnore().execute();
        this.logger.log(`📝 ${rows.length} solicitud(es) de publicación guardadas (evento ${eventId})`);
    }
}
