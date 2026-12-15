import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import { CreateReceiptGatewayDto } from './dto/create-receipt-gateway.dto';
import { CreateReturnGatewayDto } from './dto/create-return-gateway.dto';
import { ReceiptsService } from './receipts.service';
import { PrintReceiptGatewayDto } from './dto/print-receipt-gateway.dto';

@Controller('sales/receipts')
@Auth()
export class ReceiptsController {
  constructor(private readonly service: ReceiptsService) {}

  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  @Get()
  list(@User() user: any) {
    return this.service.list(this.ctx(user));
  }

  @Post()
  create(@Body() dto: CreateReceiptGatewayDto, @User() user: any) {
    return this.service.create(dto, this.ctx(user));
  }

  @Post('returns')
  createReturn(@Body() dto: CreateReturnGatewayDto, @User() user: any) {
    return this.service.createReturn(dto, this.ctx(user));
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.service.findOne(id, this.ctx(user));
  }

  @Get(':id/print-options')
  printOptions(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.service.printOptions(id, this.ctx(user));
  }

  @Post(':id/print')
  print(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PrintReceiptGatewayDto,
    @User() user: any,
  ) {
    return this.service.print(id, this.ctx(user), dto?.format);
  }
}