import {
  BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post,
} from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Groups } from '../common/auth/decorators/groups.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import { BillingPaymentChecksService } from './billing-payment-checks.service';
import { CheckPaymentGatewayDto } from './dto/check-payment-gateway.dto';

@Controller('billing/payment-checks')
@Auth()
export class BillingPaymentChecksController {
  constructor(private readonly service: BillingPaymentChecksService) {}

  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  /** Solo admin y boss. Sin PATCH ni DELETE: el check es inmutable. */
  @Post()
  @Groups('COMPANY_ADMIN', 'ADMINS', 'BOSS')
  check(@Body() dto: CheckPaymentGatewayDto, @User() user: any) {
    return this.service.check(dto, this.ctx(user));
  }

  /** Consulta el check de un documento. Cualquier usuario autenticado. */
  @Get(':documentType/:documentId')
  find(
    @Param('documentType') documentType: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @User() user: any,
  ) {
    const type = documentType.toUpperCase();
    if (type !== 'INVOICE' && type !== 'RECEIPT')
      throw new BadRequestException('documentType debe ser INVOICE o RECEIPT.');
    return this.service.find(type, documentId, this.ctx(user));
  }
}