import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Features } from '../common/auth/decorators/features.decorator';
import { Groups } from '../common/auth/decorators/groups.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import { CreateDeviceIntakeGatewayDto } from './dto/create-device-intake-gateway.dto';
import { DeviceIntakeSoldStatusGatewayDto } from './dto/sold-status-gateway.dto';
import { DeviceIntakesGatewayService } from './device-intakes.service';
import { parseMultipartRequest } from '../common/helpers/multipart-request.helper';
import { prepareDeviceIntakePhoto } from './helpers/device-intake-photo.helper';
import { FastifyRequest } from 'fastify';
import { MessagePattern, Payload } from '@nestjs/microservices';

@Controller('device-intakes')
@Auth()
@Features('inventory')            // AJUSTAR: el mismo feature que usa stock-vouchers/receipts
export class DeviceIntakesController {
  constructor(private readonly service: DeviceIntakesGatewayService) { }

  // AJUSTAR: mira user-payload.helper.ts para los nombres reales
  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  @Groups('BODEGA', 'ORDER_AUDIT')   // AJUSTAR: grupos reales
  @Post()
  create(@Body() dto: CreateDeviceIntakeGatewayDto, @User() user: any) {
    return this.service.create(dto, this.ctx(user));
  }

  @Get('components')
  components(@Query('deviceTypeId') deviceTypeId: string | undefined, @User() user: any) {
    return this.service.getComponents(deviceTypeId ? Number(deviceTypeId) : undefined, this.ctx(user));
  }

  @Get('by-order/:orderId')
  getByOrder(@Param('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.getByOrder(orderId, this.ctx(user));
  }

  @Groups('BODEGA', 'ORDER_AUDIT')   // los mismos grupos que el POST de crear
  @Post('photo')
  async uploadPhoto(@Req() request: FastifyRequest, @User() user: any) {
    const { files } = await parseMultipartRequest(request);
    const photo = await prepareDeviceIntakePhoto(files);
    return this.service.uploadPhoto(photo, this.ctx(user));   // devuelve { photoKey }
  }

  // NUEVO: devuelve { soldOrderIds: number[] }
  @Post('sold-status')
  soldStatus(@Body() dto: DeviceIntakeSoldStatusGatewayDto, @User() user: any) {
    return this.service.soldStatus(dto.orderIds, this.ctx(user));
  }

  @Get('by-sku')
  findBySku(
    @Query('sku') sku: string,
    @Query('lotCode') lotCode: string | undefined,
    @User() user: any,
  ) {
    return this.service.findBySku(sku?.trim() ?? '', Number(lotCode) || undefined, this.ctx(user));
  }
}