import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { DeviceIntakesService } from '../services/device-intakes.service';

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class DeviceIntakesController {
    constructor(private readonly service: DeviceIntakesService) { }

    @MessagePattern({ cmd: 'device-intakes.create' })
    create(@Payload() p: { dto: any; purchase: any; companyId: string; userId: string }) {
        return this.service.create(p.dto, p.purchase, p.companyId, p.userId);
    }

    @MessagePattern({ cmd: 'device-intakes.get-by-order' })
    getByOrder(@Payload() p: { orderId: number; companyId: string }) {
        return this.service.getByOrder(p.companyId, p.orderId);
    }

    @MessagePattern({ cmd: 'device-intakes.components' })
    components(@Payload() p: { companyId: string; deviceTypeId?: number }) {
        return this.service.listComponents(p.companyId, p.deviceTypeId);
    }

    @MessagePattern({ cmd: 'device-intakes.upload-photo' })
    uploadPhoto(@Payload() p: { companyId: string; file: any }) {
        return this.service.uploadPhoto(p.companyId, p.file);
    }

    // NUEVO
    @MessagePattern({ cmd: 'device-intakes.sold-status' })
    soldStatus(@Payload() p: { companyId: string; orderIds: number[] }) {
        return this.service.soldStatus(p.companyId, p.orderIds);
    }

    @MessagePattern({ cmd: 'device-intakes.find-by-sku' })
    findBySku(@Payload() p: { companyId: string; sku: string; lotCode?: number }) {
        return this.service.findBySku(p.companyId, p.sku, p.lotCode);
    }
}