import { Module } from '@nestjs/common';
import { AuthModule } from '../common/auth/auth.module';
import { DeviceIntakesModule } from '../device-intakes/device-intakes.module';
import { OrdersModule } from '../orders/orders.module';
import { PartSwapsController } from './part-swaps.controller';
import { PartSwapsGatewayService } from './part-swaps.service';

@Module({
  imports: [AuthModule, OrdersModule, DeviceIntakesModule],
  controllers: [PartSwapsController],
  providers: [PartSwapsGatewayService],
})
export class PartSwapsModule { }