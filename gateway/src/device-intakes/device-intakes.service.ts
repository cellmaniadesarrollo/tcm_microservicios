import { BadRequestException, Injectable } from '@nestjs/common';
import { InventoryCoreServiceClient } from '../common/microservices/inventory-core-service-client';
import { OrderServiceClient } from '../common/microservices/order-service-client';
import { CreateDeviceIntakeGatewayDto } from './dto/create-device-intake-gateway.dto';

interface Ctx { userId: string; companyId: string; branchId?: string }

@Injectable()
export class DeviceIntakesGatewayService {
  constructor(
    private readonly inventory: InventoryCoreServiceClient,
    private readonly orders: OrderServiceClient,
  ) { }

  async create(body: CreateDeviceIntakeGatewayDto, ctx: Ctx) {
    // El proveedor viaja dentro de order, no dentro del dto
    const { supplier, ...dto } = body;

    // 1) Equipo de la orden (sin compra ni pago: se paga después en inventario)
    const device: any = await this.orders.send('order_device_for_intake', {
      orderId: dto.orderId,
      companyId: ctx.companyId,
    });

    // Todos los IMEI del equipo (1 o 2), sin vacíos ni repetidos
    const rawImeis: unknown[] =
      Array.isArray(device?.imeis) && device.imeis.length ? device.imeis : [device?.imei];

    const imeis: string[] = Array.from(
      new Set(
        rawImeis
          .map((x) => String(x ?? '').trim())
          .filter((x): x is string => x.length > 0),
      ),
    ).slice(0, 2);

    if (!imeis.length) throw new BadRequestException('El dispositivo no tiene IMEI');

    // 2) Ingreso en inventory-core
    return this.inventory.send('device-intakes.create', {
      dto,
      purchase: {
        orderNumber: device.orderNumber,
        deviceId: device.deviceId,
        imei: imeis[0],
        imeis,
        supplier,
      },
      companyId: ctx.companyId,
      userId: ctx.userId,
    });
  }

  getByOrder(orderId: number, ctx: Ctx) {
    return this.inventory.send('device-intakes.get-by-order', { orderId, companyId: ctx.companyId });
  }

  getComponents(deviceTypeId: number | string | undefined, ctx: Ctx) {
    const typeId = deviceTypeId == null || deviceTypeId === '' ? undefined : Number(deviceTypeId);
    return this.inventory.send('device-intakes.components', {
      companyId: ctx.companyId,
      deviceTypeId: Number.isNaN(typeId) ? undefined : typeId,
    });
  }

  uploadPhoto(file: { buffer: string; originalname: string; mimetype: string; size: number }, ctx: Ctx) {
    return this.inventory.send('device-intakes.upload-photo', { companyId: ctx.companyId, file });
  }

  soldStatus(orderIds: number[], ctx: Ctx) {
    return this.inventory.send('device-intakes.sold-status', { companyId: ctx.companyId, orderIds });
  }

  findBySku(sku: string, lotCode: number | undefined, ctx: Ctx) {
    return this.inventory.send('device-intakes.find-by-sku', { companyId: ctx.companyId, sku, lotCode });
  }
}