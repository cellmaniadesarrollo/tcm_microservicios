import { Injectable } from '@nestjs/common';
import { KafkaConsumerService } from '../../kafka/kafka.consumer';
import { IncomingSparesService } from '../services/incoming-spares.service';

@Injectable()
export class PartRequestEventsListener {
    constructor(
        private readonly incoming: IncomingSparesService,
        private readonly kafkaConsumer: KafkaConsumerService,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler('ms.part-request.found',
            (_, data) => this.incoming.register(data));
    }
}