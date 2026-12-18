import { Injectable } from '@nestjs/common';
import { KafkaConsumerService } from '../kafka/kafka.consumer';
import { SalesRelayService } from './sales-relay.service';

@Injectable()
export class SalesEventsListener {
  constructor(
    private readonly service: SalesRelayService,
    private readonly kafkaConsumer: KafkaConsumerService,
  ) {}

  registerHandlers() {
    this.kafkaConsumer.registerHandler('ms.sales.completed', (_t, data) =>
      this.service.handleSaleCompleted(data),
    );
  }
}