import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { PaymentChecksService } from '../services/payment-check.service';

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class PaymentChecksController {
  constructor(private readonly service: PaymentChecksService) {}

  @MessagePattern({ cmd: 'payment-checks.check' })
  check(@Payload() d: any) {
    return this.service.check(d.user.companyId, d.user.userId, d.dto);
  }

  @MessagePattern({ cmd: 'payment-checks.find' })
  find(@Payload() d: any) {
    return this.service.findOne(d.user.companyId, d.documentType, d.documentId);
  }
}