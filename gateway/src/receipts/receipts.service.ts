import { Injectable } from '@nestjs/common';
import { BillingServiceClient } from '../common/microservices/billing-service-client';
import { CreateReceiptGatewayDto } from './dto/create-receipt-gateway.dto';
import { CreateReturnGatewayDto } from './dto/create-return-gateway.dto';

type UserCtx = { userId: string; companyId: string; branchId?: string };

@Injectable()
export class ReceiptsService {
  constructor(private readonly billing: BillingServiceClient) {}

  create(dto: CreateReceiptGatewayDto, user: UserCtx) {
    return this.billing.send('create_receipt', { dto, user });
  }

  createReturn(dto: CreateReturnGatewayDto, user: UserCtx) {
    return this.billing.send('create_return', { dto, user });
  }

  list(user: UserCtx) {
    return this.billing.send('list_receipts', { user });
  }

  findOne(id: string, user: UserCtx) {
    return this.billing.send('get_receipt', { id, user });
  }

  print(id: string, user: UserCtx, format?: string) {
    return this.billing.send('print_receipt', { id, user, format });
  }

  printOptions(id: string, user: UserCtx) {
    return this.billing.send('receipt_print_options', { id, user });
  }
}