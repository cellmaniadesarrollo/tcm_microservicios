import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Features } from '../common/auth/decorators/features.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import { CreatePartSwapGatewayDto } from './dto/create-part-swap-gateway.dto';
import { PartSwapsGatewayService } from './part-swaps.service';

@Auth()
@Controller('part-swaps')
@Features('orders')
export class PartSwapsController {
  constructor(private readonly service: PartSwapsGatewayService) { }

  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  @Get('components')
  components(@Query('deviceTypeId') deviceTypeId: string | undefined, @User() user: any) {
    return this.service.components(deviceTypeId ? Number(deviceTypeId) : undefined, this.ctx(user));
  }

  @Get('candidates')
  candidates(@Query('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.candidates(orderId, this.ctx(user));
  }

  @Get()
  list(@Query('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.list(orderId, this.ctx(user));
  }

  @Post()
  create(@Body() dto: CreatePartSwapGatewayDto, @User() user: any) {
    return this.service.create(dto, this.ctx(user));
  }

  @Post(':id/revert')
  revert(
    @Param('id', ParseIntPipe) id: number,
    @Body('reason') reason: string,
    @User() user: any,
  ) {
    return this.service.revert(id, reason, this.ctx(user));
  }
}