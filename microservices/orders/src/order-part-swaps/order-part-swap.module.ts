import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BroadcastModule } from '../broadcast/broadcast.module';
import { OrderPartSwap, OrderPartSwapItem } from './entities/order-part-swap.entity';
import { OrderPartComponent } from './entities/order-part-component.entity';
import { OrderPartSwapsController } from './controllers/order-part-swap.controller';
import { OrderPartComponentsController } from './controllers/order-part-components.controller';
import { OrderPartSwapsService } from './services/order-part-swap.service';
import { OrderPartComponentsService } from './services/order-part-components.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([OrderPartSwap, OrderPartSwapItem, OrderPartComponent]),
    BroadcastModule,
  ],
  controllers: [OrderPartSwapsController, OrderPartComponentsController],
  providers: [OrderPartSwapsService, OrderPartComponentsService],
})
export class OrderPartSwapsModule { }