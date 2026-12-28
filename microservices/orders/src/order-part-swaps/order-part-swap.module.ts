import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BroadcastModule } from '../broadcast/broadcast.module';
import { OrderPartSwap, OrderPartSwapItem } from './entities/order-part-swap.entity';
import { OrderPartComponent } from './entities/order-part-component.entity';
import { DevicePart } from './entities/device-part.entity';
import { OrderPartSwapsController } from './controllers/order-part-swap.controller';
import { OrderPartComponentsController } from './controllers/order-part-components.controller';
import { OrderPartSwapsService } from './services/order-part-swap.service';
import { OrderPartComponentsService } from './services/order-part-components.service';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { DevicePartPhoto } from './entities/device-part-photo.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([OrderPartSwap, OrderPartSwapItem, OrderPartComponent, DevicePart, DevicePartPhoto]),
    BroadcastModule,
    AwsS3Module
  ],
  controllers: [OrderPartSwapsController, OrderPartComponentsController],
  providers: [OrderPartSwapsService, OrderPartComponentsService],
    exports: [OrderPartComponentsService],
})
export class OrderPartSwapsModule { }