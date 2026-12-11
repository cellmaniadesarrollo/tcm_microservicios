import { Injectable } from '@nestjs/common';
import { KafkaConsumerService } from '../../kafka/kafka.consumer';
import { DeviceIntakesService } from '../services/device-intakes.service';

const TOPICS = { COMPLETED: 'device-intake.completed' } as const;
const EVENTS = { COMPLETED: 'DEVICE_INTAKE_COMPLETED' } as const;

@Injectable()
export class DeviceIntakesEventsListener {
    constructor(
        private readonly service: DeviceIntakesService,
        private readonly kafkaConsumer: KafkaConsumerService,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(
            TOPICS.COMPLETED,
            (eventType, data) => this.handleCompleted(eventType, data),
        );
    }

    private async handleCompleted(eventType: string, data: any) {
        if (eventType !== EVENTS.COMPLETED) {
            console.warn(`⚠️ [DeviceIntakesEventsListener] eventType desconocido: ${eventType}`);
            return;
        }
        console.log(`🟢 [${eventType}] orden ${data?.orderId} ingresada a inventario`);
        await this.service.markOrderInInventory(data);
    }
}