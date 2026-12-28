import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { Features } from '../common/auth/decorators/features.decorator';
import { User } from '../common/auth/decorators/user.decorator';
import { parseMultipartRequest } from '../common/helpers/multipart-request.helper';
import { processFileForUpload } from '../common/helpers/process-file.helper';
import { CreatePartSwapGatewayDto, AddPartPhotoGatewayDto } from './dto/create-part-swap-gateway.dto';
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

  @Get('parts')
  parts(@Query('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.parts(orderId, this.ctx(user));
  }

  @Get()
  list(@Query('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.list(orderId, this.ctx(user));
  }

  @Post('photos')
  async uploadPhoto(@Req() request: FastifyRequest, @User() user: any) {
    const { files } = await parseMultipartRequest(request);
    if (files.length !== 1 || !files[0].mimetype.startsWith('image/')) {
      throw new BadRequestException('Envía una sola imagen');
    }
    const f = await processFileForUpload(files[0]);
    if (f.size > 5 * 1024 * 1024) throw new BadRequestException('La foto supera los 5 MB');

    return this.service.uploadPhoto(
      { mime: f.mimetype, base64: f.buffer.toString('base64') },
      this.ctx(user),
    );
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

  @Get('part-photos')
  partPhotos(@Query('orderId', ParseIntPipe) orderId: number, @User() user: any) {
    return this.service.partPhotos(orderId, this.ctx(user));
  }

  @Post('part-photos')
  addPartPhoto(@Body() dto: AddPartPhotoGatewayDto, @User() user: any) {
    return this.service.addPartPhoto(dto, this.ctx(user));
  }
}