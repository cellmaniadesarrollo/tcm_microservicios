import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { OrderPartSwapsService, RpcUserContext } from '../services/order-part-swap.service';
import { CreatePartSwapDto } from '../dto/create-part-swap.dto';

@Controller()
export class OrderPartSwapsController {
  constructor(private readonly service: OrderPartSwapsService) { }

  @MessagePattern({ cmd: 'create_part_swap' })
  create(@Payload() p: { dto: CreatePartSwapDto; user: RpcUserContext }) {
    return this.service.create(p.dto, p.user);
  }

  @MessagePattern({ cmd: 'revert_part_swap' })
  revert(@Payload() p: { swapId: number; reason: string; user: RpcUserContext }) {
    return this.service.revert(p.swapId, p.reason, p.user);
  }

  @MessagePattern({ cmd: 'list_part_swaps' })
  list(@Payload() p: { orderId: number; user: RpcUserContext }) {
    return this.service.listByOrder(p.orderId, p.user);
  }

  @MessagePattern({ cmd: 'list_part_swap_candidates' })
  candidates(@Payload() p: { orderId: number; user: RpcUserContext }) {
    return this.service.candidates(p.orderId, p.user);
  }

  @MessagePattern({ cmd: 'list_device_parts' })
  parts(@Payload() p: { orderId: number; user: RpcUserContext }) {
    return this.service.parts(p.orderId, p.user);
  }

  @MessagePattern({ cmd: 'upload_part_swap_photo' })
  uploadPhoto(@Payload() p: { file: { mime: string; base64: string }; user: RpcUserContext }) {
    return this.service.uploadPhoto(p.file, p.user);
  }

  @MessagePattern({ cmd: 'list_device_part_photos' })
  partPhotos(@Payload() p: { orderId: number; user: RpcUserContext }) {
    return this.service.partPhotos(p.orderId, p.user);
  }

  @MessagePattern({ cmd: 'add_device_part_photo' })
  addPartPhoto(@Payload() p: { orderId: number; componentId: string; key: string; user: RpcUserContext }) {
    return this.service.addPartPhoto(p.orderId, p.componentId, p.key, p.user);
  }
}