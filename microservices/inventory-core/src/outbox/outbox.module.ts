import { Module } from '@nestjs/common';
import { OutboxController } from './controllers/outbox.controller';
import { OutboxService } from './services/outbox.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxEvent } from './entities/outbox-event.entity';
import { ClientsModule, Transport } from '@nestjs/microservices';

@Module({
  imports: [
    ClientsModule.register([
      {
        name: 'SPARE_BILLING',
        transport: Transport.RMQ,
        options: {
          urls: [process.env.RABBIT_URL || 'amqp://rabbitmq:5672'],
          queue: 'orders_spare_billing_queue',
          queueOptions: { durable: true },
          persistent: true,
        },
      },
    ]),
    TypeOrmModule.forFeature([OutboxEvent])],
  controllers: [OutboxController],
  providers: [OutboxService],
  exports: [OutboxService],
})
export class OutboxModule { }
