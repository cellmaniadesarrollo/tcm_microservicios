import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DeviceIntakesService } from '../services/device-intakes.service';

@Controller()
export class DeviceIntakesController {
    constructor(private readonly service: DeviceIntakesService) { }

    @MessagePattern({ cmd: 'order_device_for_intake' })
    getOrderDevice(@Payload() p: { orderId: number; companyId: string }) {
        return this.service.getOrderDevice(p.orderId, p.companyId);
    }
}