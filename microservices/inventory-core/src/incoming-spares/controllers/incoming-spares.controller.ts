import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { IncomingSparesService } from '../services/incoming-spares.service';

@Controller()
export class IncomingSparesController {
    constructor(private readonly service: IncomingSparesService) { }

    @MessagePattern({ cmd: 'incoming_spares_pending' })
    findPending(@Payload() data: { companyId: string; search?: string }) {
        return this.service.findPending(data.companyId, data.search);
    }
}