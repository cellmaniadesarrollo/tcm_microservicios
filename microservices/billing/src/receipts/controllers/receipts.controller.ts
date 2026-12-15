import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { ReceiptsService } from '../services/receipts.service';
import { PrintRequestService } from '../../documents/services/print-request.service';

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class ReceiptsController {
  constructor(
    private readonly service: ReceiptsService,
    private readonly printRequests: PrintRequestService,
  ) {}

  @MessagePattern({ cmd: 'create_receipt' })
  create(@Payload() d: any) {
    console.log('create_receipt payload', JSON.stringify(d?.dto));
    return this.service.createReceipt(d.user.companyId, d.user.userId, d.dto);
  }

  @MessagePattern({ cmd: 'list_receipts' })
  list(@Payload() d: any) {
    return this.service.list(d.user.companyId);
  }

  @MessagePattern({ cmd: 'create_return' })
  createReturn(@Payload() d: any) {
    return this.service.createReturn(d.user.companyId, d.user.userId, d.dto);
  }

  @MessagePattern({ cmd: 'get_receipt' })
  getReceipt(@Payload() d: any) {
    return this.service.findOne(d.user.companyId, d.id);
  }

  @MessagePattern({ cmd: 'print_receipt' })
  print(@Payload() d: any) {
    const f = ['FULL', 'MINIMAL', 'WARRANTY'].includes(d.format) ? d.format : 'FULL';
    return this.printRequests.request(d.user.companyId, d.id, 'RECEIPT', f);
  }

  @MessagePattern({ cmd: 'receipt_print_options' })
  printOptions(@Payload() d: any) {
    return this.printRequests.printOptions(d.user.companyId, d.id);
  }
}