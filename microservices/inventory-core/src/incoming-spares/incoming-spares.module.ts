import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { KafkaModule } from '../kafka/kafka.module';
import { IncomingSparesController } from './controllers/incoming-spares.controller';
import { IncomingSpare } from './entities/incoming-spare.entity';
import { PartRequestEventsListener } from './listeners/part-request-events.listener';
import { IncomingSparesService } from './services/incoming-spares.service';

@Module({
    imports: [TypeOrmModule.forFeature([IncomingSpare]), KafkaModule],
    controllers: [IncomingSparesController],
    providers: [IncomingSparesService, PartRequestEventsListener],
    exports: [IncomingSparesService, PartRequestEventsListener],
})
export class IncomingSparesModule { }