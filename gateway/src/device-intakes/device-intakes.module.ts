import { Module } from '@nestjs/common';
import { DeviceIntakesController } from './device-intakes.controller';
import { DeviceIntakesGatewayService } from './device-intakes.service';
import { InventoryCoreModule } from '../inventory-core/inventory-core.module';
import { OrdersModule } from '../orders/orders.module';
import { AuthModule } from '../common/auth/auth.module';

@Module({
  imports: [InventoryCoreModule, OrdersModule, AuthModule],
  controllers: [DeviceIntakesController],
  providers: [DeviceIntakesGatewayService],
  exports: [DeviceIntakesGatewayService],
})
export class DeviceIntakesModule { }