import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
} from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource, EntityManager, In, IsNull, MoreThan, Not } from 'typeorm';
import { Order } from '../../order-workflow/entities/order.entity';
import { OrderNote } from '../../order-workflow/entities/order-note.entity';
import { NoteLogAction, OrderNoteLog } from '../../order-workflow/entities/order-note-log.entity';
import { DeviceIMEI } from '../../devices/entities/device_imei.entity';
import { BroadcastService } from '../../broadcast/broadcast.service';
import { OrderPartSwap, OrderPartSwapItem, SwapStatus, SwapType } from '../entities/order-part-swap.entity';
import { CreatePartSwapDto } from '../dto/create-part-swap.dto';

export interface RpcUserContext { userId: string; companyId: string; branchId: string }

const clean = (v: string) => v.trim().toUpperCase();

// pon aquí el nombre EXACTO que tiene la placa en tu catálogo, en mayúsculas
const BOARD_NAMES = ['PLACA', 'PLACA BASE', 'TARJETA MADRE'];

// sin tildes ni guiones bajos, para comparar nombres de tipo y estado
const norm = (v?: string) => (v ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/_/g, ' ').trim().toUpperCase();

// pon aquí el nombre de tu tipo de orden (sin tildes) y los estados que bloquean
const BLOCKED_TYPE = 'SERVICIO TECNICO';
const BLOCKED_STATUSES = ['ENTREGADA'];

const isBlocked = (o: Order) =>
  norm(o.type?.name).includes(BLOCKED_TYPE) && BLOCKED_STATUSES.includes(norm(o.currentStatus?.name));

const imeisOf = (o: Order) =>
  (o.device?.imeis ?? []).map((i) => i.imei_number).sort().join(' / ') || 'sin IMEI';

@Injectable()
export class OrderPartSwapsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly broadcast: BroadcastService,
  ) { }

  private async getOrder(m: EntityManager, id: number, user: RpcUserContext) {
    const order = await m.findOne(Order, {
      where: { id, company_id: user.companyId, branch_id: user.branchId },
      relations: ['currentStatus', 'type', 'customer', 'device', 'device.model', 'device.imeis'],
    });
    if (!order) throw new RpcException(new NotFoundException(`La orden ${id} no existe`));
    return order;
  }

  private async addNote(m: EntityManager, orderId: number, text: string, userId: string) {
    const note = await m.save(m.create(OrderNote, {
      order_id: orderId, created_by_id: userId, note: text, is_public: false,
    }));
    await m.save(m.create(OrderNoteLog, {
      note_id: note.id, changed_by_id: userId, action: NoteLogAction.CREATED,
      previous_note: null, new_note: text,
      previous_is_public: null, new_is_public: false,
    }));
    return note;
  }

  // siempre DESPUÉS del commit
  private async publishNotes(notes: OrderNote[], userId: string) {
    for (const n of notes) {
      await this.broadcast.publishOrderUpdated(n.order_id, 'note_added', {
        note: {
          id: n.id, note: n.note, is_public: false, isDeleted: false,
          createdBy: { id: userId }, createdAt: n.createdAt, updatedAt: n.updatedAt,
        },
      });
    }
  }

  // cruza el equipo y sus claves entre las dos órdenes
  private async exchangeDevices(m: EntityManager, a: Order, b: Order) {
    const de = (o: Order) => ({
      device_id: o.device_id, patron: o.patron ?? (null as any), password: o.password ?? (null as any),
    });
    const [deA, deB] = [de(a), de(b)];
    await m.update(Order, a.id, deB);
    await m.update(Order, b.id, deA);
  }

  // la placa se lleva los IMEI, el patrón y la contraseña
  private async exchangeBoard(m: EntityManager, a: Order, b: Order) {
    const idsA = (a.device?.imeis ?? []).map((i) => i.imei_id);
    const idsB = (b.device?.imeis ?? []).map((i) => i.imei_id);
    if (idsA.length) {
      await m.update(DeviceIMEI, { imei_id: In(idsA) }, { device: { device_id: b.device_id } });
    }
    if (idsB.length) {
      await m.update(DeviceIMEI, { imei_id: In(idsB) }, { device: { device_id: a.device_id } });
    }

    const claves = (o: Order) => ({
      patron: o.patron ?? (null as any), password: o.password ?? (null as any),
    });
    const [deA, deB] = [claves(a), claves(b)];
    await m.update(Order, a.id, deB);
    await m.update(Order, b.id, deA);
  }

  async create(dto: CreatePartSwapDto, user: RpcUserContext) {
    if (dto.orderAId === dto.orderBId) {
      throw new RpcException(new BadRequestException('Elige dos órdenes distintas'));
    }
    const isDevice = dto.type === SwapType.DEVICE;
    if (!isDevice && (!dto.items?.length || dto.items.some((i) => clean(i.aIdentifier) === clean(i.bIdentifier)))) {
      throw new RpcException(new BadRequestException('Cada pieza necesita dos identificadores distintos'));
    }

    const { swap, notes } = await this.dataSource.transaction(async (m) => {
      const previous = await m.findOne(OrderPartSwap, {
        where: { company_id: user.companyId, client_request_id: dto.clientRequestId },
        relations: ['items'],
      });
      if (previous) return { swap: previous, notes: [] as OrderNote[] };

      const a = await this.getOrder(m, dto.orderAId, user);
      const b = await this.getOrder(m, dto.orderBId, user);

      const blocked = [a, b].find(isBlocked);
      if (blocked) {
        throw new RpcException(new BadRequestException(
          `La orden #${blocked.order_number} es de servicio técnico y ya fue entregada`,
        ));
      }

      const modelA = a.device?.model?.models_id;
      if (!modelA || modelA !== b.device?.model?.models_id) {
        throw new RpcException(new BadRequestException('Las órdenes deben ser del mismo modelo'));
      }

      const isBoard = !isDevice && (dto.items ?? []).some((i) => BOARD_NAMES.includes(clean(i.partName)));
      if ((isDevice || isBoard) && a.device_id === b.device_id) {
        throw new RpcException(new BadRequestException('Las dos órdenes tienen el mismo equipo'));
      }

      const saved = await m.save(m.create(OrderPartSwap, {
        company_id: user.companyId,
        branch_id: user.branchId,
        order_a_id: a.id,
        order_b_id: b.id,
        client_request_id: dto.clientRequestId,
        note: dto.note?.trim() || null,
        created_by_id: user.userId,
        type: isDevice ? SwapType.DEVICE : SwapType.PARTS,
        device_a_id: a.device_id,
        device_b_id: b.device_id,
        a_imeis: isDevice || isBoard ? imeisOf(a) : null,
        b_imeis: isDevice || isBoard ? imeisOf(b) : null,
        items: (isDevice ? [] : dto.items ?? []).map((i) => m.create(OrderPartSwapItem, {
          component_id: i.componentId,
          product_name_id: i.productNameId,
          part_name: i.partName.trim(),
          a_percentage: i.aPercentage ?? null,
          b_percentage: i.bPercentage ?? null,
          a_identifier: clean(i.aIdentifier),
          b_identifier: clean(i.bIdentifier),
          a_note: i.aNote?.trim() || null,
          b_note: i.bNote?.trim() || null,
        })),
      }));

      if (isDevice) await this.exchangeDevices(m, a, b);
      if (isBoard) await this.exchangeBoard(m, a, b);

      const detail = (mine: 'a' | 'b') => {
        const [antes, ahora] = mine === 'a'
          ? [saved.a_imeis, saved.b_imeis]
          : [saved.b_imeis, saved.a_imeis];
        if (isDevice) return `Dispositivo completo: tenía IMEI ${antes}, ahora tiene ${ahora}`;

        const piezas = saved.items.map((i) => {
          const [had, got] = mine === 'a'
            ? [i.a_identifier, i.b_identifier]
            : [i.b_identifier, i.a_identifier];
          return `${i.part_name}: ahora lleva la del equipo ${got} (antes la del equipo ${had})`;
        }).join('; ');

        return isBoard ? `${piezas}. Por la placa, el IMEI pasó de ${antes} a ${ahora}` : piezas;
      };

      const created = [
        await this.addNote(m, a.id, `Canje #${saved.id} con la orden #${b.order_number}. ${detail('a')}`, user.userId),
        await this.addNote(m, b.id, `Canje #${saved.id} con la orden #${a.order_number}. ${detail('b')}`, user.userId),
      ];
      return { swap: saved, notes: created };
    });

    await this.publishNotes(notes, user.userId);
    // sin la referencia circular item -> swap
    return { ...swap, items: (swap.items ?? []).map(({ swap: _s, ...item }) => item) };
  }

  async revert(swapId: number, reason: string, user: RpcUserContext) {
    const motivo = reason?.trim();
    if (!motivo) {
      throw new RpcException(new BadRequestException('Indica el motivo para revertir'));
    }

    const notes = await this.dataSource.transaction(async (m) => {
      const swap = await m.findOne(OrderPartSwap, {
        where: { id: swapId, company_id: user.companyId, branch_id: user.branchId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!swap) throw new RpcException(new NotFoundException('El canje no existe'));
      if (swap.status === SwapStatus.REVERTED) {
        throw new RpcException(new BadRequestException('El canje ya está revertido'));
      }

      const a = await this.getOrder(m, swap.order_a_id, user);
      const b = await this.getOrder(m, swap.order_b_id, user);
      const isBoard = swap.type === SwapType.PARTS && !!swap.a_imeis;

      // no revertir si después hubo otro canje que dependa de este
      const items = await m.find(OrderPartSwapItem, { where: { swap: { id: swap.id } } });
      const despues = {
        id: Not(swap.id), company_id: user.companyId,
        status: SwapStatus.COMPLETED, createdAt: MoreThan(swap.createdAt),
      };
      const orderIds = In([swap.order_a_id, swap.order_b_id]);
      // equipo o placa dependen de todo lo posterior; otras piezas, de equipos o placas movidos después
      const filtros = swap.type === SwapType.DEVICE || isBoard
        ? [{}]
        : [{ type: SwapType.DEVICE }, { type: SwapType.PARTS, a_imeis: Not(IsNull()) }];
      let later = await m.count(OrderPartSwap, {
        where: filtros.flatMap((f) => [
          { ...despues, ...f, order_a_id: orderIds },
          { ...despues, ...f, order_b_id: orderIds },
        ]),
      });
      if (!later && items.length) {
        later = await m.count(OrderPartSwapItem, {
          where: items.flatMap((it) => {
            const ids = In([it.a_identifier, it.b_identifier]);
            return [
              { component_id: it.component_id, a_identifier: ids, swap: despues },
              { component_id: it.component_id, b_identifier: ids, swap: despues },
            ];
          }),
        });
      }
      if (later) {
        throw new RpcException(new ConflictException('Primero revierte los canjes posteriores'));
      }

      if (swap.type === SwapType.DEVICE) {
        if (a.device_id !== swap.device_b_id || b.device_id !== swap.device_a_id) {
          throw new RpcException(new ConflictException('El equipo de una de las órdenes cambió después del canje'));
        }
        await this.exchangeDevices(m, a, b);
      }

      if (isBoard) {
        if (a.device_id !== swap.device_a_id || b.device_id !== swap.device_b_id
          || imeisOf(a) !== swap.b_imeis || imeisOf(b) !== swap.a_imeis) {
          throw new RpcException(new ConflictException('Los equipos cambiaron después del canje'));
        }
        await this.exchangeBoard(m, a, b);
      }

      await m.update(OrderPartSwap, swap.id, {
        status: SwapStatus.REVERTED, reverted_by_id: user.userId,
        reverted_at: new Date(), revert_reason: motivo,
      });

      const text = `Se revirtió el canje #${swap.id}. Motivo: ${motivo}`;
      return [
        await this.addNote(m, a.id, text, user.userId),
        await this.addNote(m, b.id, text, user.userId),
      ];
    });

    await this.publishNotes(notes, user.userId);
    return { success: true, swapId };
  }

  async listByOrder(orderId: number, user: RpcUserContext) {
    await this.getOrder(this.dataSource.manager, orderId, user);
    const base = { company_id: user.companyId, branch_id: user.branchId };
    const swaps = await this.dataSource.getRepository(OrderPartSwap).find({
      where: [{ ...base, order_a_id: orderId }, { ...base, order_b_id: orderId }],
      relations: ['items'],
      order: { createdAt: 'DESC' },
    });
    if (!swaps.length) return [];

    // los números salen de aquí porque candidates ya no trae las órdenes bloqueadas
    const orders = await this.dataSource.getRepository(Order).find({
      where: { id: In(swaps.flatMap((s) => [s.order_a_id, s.order_b_id])), ...base },
    });
    const numberOf = (id: number) => orders.find((o) => Number(o.id) === Number(id))?.order_number;

    return swaps.map((s) => ({
      ...s,
      order_a_number: numberOf(s.order_a_id),
      order_b_number: numberOf(s.order_b_id),
    }));
  }

  async candidates(orderId: number, user: RpcUserContext) {
    const order = await this.getOrder(this.dataSource.manager, orderId, user);
    const modelId = order.device?.model?.models_id;
    if (!modelId) return [];

    const orders = await this.dataSource.getRepository(Order).find({
      where: {
        id: Not(order.id),
        company_id: user.companyId,
        branch_id: user.branchId,
        device: { model: { models_id: modelId } },
      },
      relations: ['currentStatus', 'type', 'customer', 'device', 'device.model', 'device.imeis'],
      order: { entry_date: 'DESC' },
    });
    // se filtra antes de cortar, para no quedarse con menos de 50 disponibles
    const available = orders.filter((o) => !isBlocked(o)).slice(0, 50);

    // la primera es la orden actual, para mostrar su IMEI
    return [order, ...available].map((o) => ({
      id: o.id,
      order_number: o.order_number,
      status: o.currentStatus?.name,
      entry_date: o.entry_date,
      imeis: (o.device?.imeis ?? []).map((i) => i.imei_number),
      tipo: o.type?.name ?? '',
      cliente: [o.customer?.firstName, o.customer?.lastName].filter(Boolean).join(' '),
    }));
  }
}