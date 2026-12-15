import { Injectable } from '@nestjs/common';
import { BillingServiceClient } from '../common/microservices/billing-service-client';
import { CheckPaymentGatewayDto } from './dto/check-payment-gateway.dto';

type UserCtx = { userId: string; companyId: string; branchId?: string };

@Injectable()
export class BillingPaymentChecksService {
  constructor(private readonly billing: BillingServiceClient) {}

  check(dto: CheckPaymentGatewayDto, u: UserCtx) {
    return this.billing.send('payment-checks.check', {
      user: { userId: u.userId, companyId: u.companyId, branchId: u.branchId },
      dto,
    });
  }

  find(documentType: string, documentId: string, u: UserCtx) {
    return this.billing.send('payment-checks.find', {
      user: { userId: u.userId, companyId: u.companyId, branchId: u.branchId },
      documentType,
      documentId,
    });
  }
}