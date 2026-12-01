import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Kafka, Producer, logLevel } from 'kafkajs';
import { v4 as uuidv4 } from 'uuid';
import { KafkaEvent } from './interfaces/kafka-event.interface';

const SERVICE_NAME = process.env.KAFKA_SERVICE_NAME || 'ms-shopify-sync';

@Injectable()
export class KafkaProducerService implements OnModuleInit, OnModuleDestroy {
    private producer: Producer;
    private readonly kafka: Kafka;

    constructor() {
        this.kafka = new Kafka({
            clientId: `${SERVICE_NAME}-producer`,
            brokers: (process.env.KAFKA_BOOTSTRAP_SERVERS || 'kafka:9092').split(','),
            retry: {
                initialRetryTime: 100,
                retries: 12,
                factor: 1.5,
                maxRetryTime: 30000,
            },
            connectionTimeout: 10000,
            requestTimeout: 25000,
            logLevel: logLevel.ERROR,
        });

        this.producer = this.kafka.producer({
            allowAutoTopicCreation: true,
            idempotent: true,
        });
    }

    async onModuleInit() {
        try {
            await this.producer.connect();
            console.log(`✅ Kafka Producer conectado - ${SERVICE_NAME}`);
        } catch (error: any) {
            console.error('❌ Error conectando Kafka Producer:', error.message);
        }
    }

    async onModuleDestroy() {
        try {
            await this.producer.disconnect();
        } catch (e) { }
    }

    /** NUNCA lanza: devuelve false si no pudo publicar. */
    async emit<T>(
        topic: string,
        eventType: string,
        data: T,
        key?: string,
        eventId?: string,
    ): Promise<boolean> {
        const maxAttempts = 5;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                const event: KafkaEvent<T> = {
                    eventId: eventId ?? uuidv4(),
                    eventType,
                    timestamp: new Date().toISOString(),
                    source: SERVICE_NAME,
                    version: 1,
                    data,
                };

                await this.producer.send({
                    topic,
                    messages: [
                        {
                            key: key || (data as any)?.id?.toString() || uuidv4(),
                            value: JSON.stringify(event),
                        },
                    ],
                });

                console.log(`📤 [Kafka] Evento emitido → ${topic} | ${eventType}`);
                return true;
            } catch (error: any) {
                const isMetadataError =
                    error.message?.includes('does not host this topic-partition') ||
                    error.message?.includes('is not the leader');

                if (isMetadataError && attempt < maxAttempts) {
                    console.warn(
                        `⚠️ Error de metadata en Kafka (intento ${attempt}/${maxAttempts}). Reintentando...`,
                    );
                    await new Promise((r) => setTimeout(r, 800 * attempt));
                    continue;
                }
                console.error(
                    `❌ [Kafka] Error al emitir ${eventType} a ${topic}:`,
                    error.message,
                );
                return false;
            }
        }
        return false;
    }
}