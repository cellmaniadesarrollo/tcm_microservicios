import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from '../order-workflow/entities/order.entity';
import { OrderWorkflowModule } from '../order-workflow/order-workflow.module';
import { DeviceIntakesController } from './controllers/device-intakes.controller';
import { DeviceIntakesService } from './services/device-intakes.service';
import { DeviceIntakesEventsListener } from './listeners/device-intakes-events.listener';

@Module({
    imports: [TypeOrmModule.forFeature([Order]), OrderWorkflowModule],
    controllers: [DeviceIntakesController],
    providers: [DeviceIntakesService, DeviceIntakesEventsListener],
    exports: [DeviceIntakesEventsListener],
})
export class DeviceIntakesModule { }