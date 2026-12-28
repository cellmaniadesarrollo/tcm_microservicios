import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { OrderPartComponentsService } from '../services/order-part-components.service';

@Controller()
export class OrderPartComponentsController {
  constructor(private readonly service: OrderPartComponentsService) { }

  @MessagePattern({ cmd: 'sync_part_components' })
  sync(@Payload() p: { companyId: string; deviceTypeId: number; components: any[] }) {
    return this.service.sync(p.companyId, p.deviceTypeId, p.components);
  }
}