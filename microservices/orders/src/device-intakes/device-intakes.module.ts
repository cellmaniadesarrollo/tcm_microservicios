import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Order } from '../order-workflow/entities/order.entity';
import { DeviceIntakesController } from './controllers/device-intakes.controller';
import { DeviceIntakesService } from './services/device-intakes.service';

@Module({
    imports: [TypeOrmModule.forFeature([Order])],
    controllers: [DeviceIntakesController],
    providers: [DeviceIntakesService],
})
export class DeviceIntakesModule { }