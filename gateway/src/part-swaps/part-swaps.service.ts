import { BadRequestException, Injectable } from '@nestjs/common';
import { firstValueFrom, from } from 'rxjs';
import { OrderServiceClient } from '../common/microservices/order-service-client';
import { DeviceIntakesGatewayService } from '../device-intakes/device-intakes.service';
import { CreatePartSwapGatewayDto } from './dto/create-part-swap-gateway.dto';

export interface Ctx { userId: string; companyId: string; branchId: string }

@Injectable()
export class PartSwapsGatewayService {
  constructor(
    private readonly orders: OrderServiceClient,
    private readonly intakes: DeviceIntakesGatewayService,
  ) { }

  async components(deviceTypeId: number | undefined, user: Ctx) {
    const list: any = await this.intakes.getComponents(deviceTypeId, user);
    // actualiza la réplica en orders; si falla, el catálogo carga igual
    try {
      await firstValueFrom(from(this.orders.send('sync_part_components', {
        companyId: user.companyId, deviceTypeId, components: list,
      })));
    } catch (e) {
      console.error('No se pudo sincronizar el catálogo en orders', e);
    }
    return list;
  }

  async create(body: CreatePartSwapGatewayDto, user: Ctx) {
    const { deviceTypeId, ...dto } = body;
    if (dto.type === 'DEVICE') {
      return this.orders.send('create_part_swap', { dto: { ...dto, items: [] }, user });
    }
    if (!dto.items?.length) throw new BadRequestException('Agrega al menos una pieza');
    const components: any = await this.components(deviceTypeId, user);

    const items = dto.items.map((item) => {
      const c = components.find((x: any) => x.id === item.componentId);
      // listComponents ya devuelve solo los activos; el nombre viene en `label`
      if (!c) throw new BadRequestException('Componente no válido para este equipo');

      const values = [item.aPercentage, item.bPercentage];
      if (c.measureUnit !== 'GB' && values.some((v) => v != null && v > 100)) {
        throw new BadRequestException(`${c.label}: el porcentaje no puede ser mayor a 100`);
      }
      return { ...item, productNameId: c.productNameId, partName: c.label };
    });

    return this.orders.send('create_part_swap', { dto: { ...dto, items }, user });
  }

  revert(swapId: number, reason: string, user: Ctx) {
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new BadRequestException('Indica el motivo para revertir');
    }
    return this.orders.send('revert_part_swap', { swapId, reason: reason.trim(), user });
  }

  list(orderId: number, user: Ctx) {
    return this.orders.send('list_part_swaps', { orderId, user });
  }

  candidates(orderId: number, user: Ctx) {
    return this.orders.send('list_part_swap_candidates', { orderId, user });
  }

  parts(orderId: number, user: Ctx) {
    return this.orders.send('list_device_parts', { orderId, user });
  }

  uploadPhoto(file: { mime: string; base64: string }, user: Ctx) {
    return this.orders.send('upload_part_swap_photo', { file, user });
  }

  partPhotos(orderId: number, user: Ctx) {
    return this.orders.send('list_device_part_photos', { orderId, user });
  }

  addPartPhoto(dto: { orderId: number; componentId: string; key: string }, user: Ctx) {
    return this.orders.send('add_device_part_photo', { ...dto, user });
  }
}