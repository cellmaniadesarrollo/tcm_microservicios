import { Injectable } from '@nestjs/common';
import { DataSource, In, IsNull, Not } from 'typeorm';
import { OrderPartComponent } from '../entities/order-part-component.entity';
import { DevicePart } from '../entities/device-part.entity';

@Injectable()
export class OrderPartComponentsService {
  constructor(private readonly dataSource: DataSource) { }

  /** Registra en el equipo las piezas de su tipo; no duplica ni pisa las que ya tiene. */
  async asegurarPiezas(deviceId: number, companyId: string, deviceTypeId: number) {
    const base = { company_id: companyId, is_active: true };
    const catalogo = await this.dataSource.getRepository(OrderPartComponent).find({
      where: [
        { ...base, device_type_id: deviceTypeId },
        { ...base, device_type_id: IsNull() }, // sirven para cualquier tipo
      ],
    });

    // si una pieza está genérica y por tipo, gana la del tipo
    catalogo.sort((a, b) => Number(a.device_type_id === null) - Number(b.device_type_id === null));
    const unicas = catalogo.filter(
      (c, i) => catalogo.findIndex((x) => x.product_name_id === c.product_name_id) === i,
    );
    if (!unicas.length) return 0;

    await this.dataSource.createQueryBuilder()
      .insert()
      .into(DevicePart)
      .values(unicas.map((c) => ({ deviceId, componentId: c.id, originDeviceId: deviceId })))
      .orIgnore()
      .execute();
    return unicas.length;
  }

  async sync(companyId: string, deviceTypeId: number | undefined, components: any[]) {
    // una lista vacía no desactiva nada
    if (!components?.length) return { synced: 0 };

    const rows = components.map((c) => ({
      id: c.id,
      company_id: companyId,
      product_name_id: c.productNameId,
      product_type_id: c.productTypeId,
      device_type_id: c.deviceTypeId ?? null,
      label: c.label,
      has_value: c.hasValue,
      has_percentage: c.hasPercentage,
      measure_unit: c.measureUnit,
      requires_photo: c.requiresPhoto,
      registers_stock: c.registersStock,
      sort_order: c.sortOrder ?? 0,
      is_active: c.isActive ?? true,
      created_at: c.createdAt ?? null,
    }));

    await this.dataSource.transaction(async (m) => {
      await m.upsert(OrderPartComponent, rows, ['id']);

      // lo que ya no llega de inventario queda inactivo
      const missing = { company_id: companyId, id: Not(In(rows.map((r) => r.id))) };
      const inactive = { is_active: false };
      if (deviceTypeId) {
        await m.update(OrderPartComponent, { ...missing, device_type_id: deviceTypeId }, inactive);
        await m.update(OrderPartComponent, { ...missing, device_type_id: IsNull() }, inactive);
      } else {
        await m.update(OrderPartComponent, missing, inactive);
      }
    });
    return { synced: rows.length };
  }
}