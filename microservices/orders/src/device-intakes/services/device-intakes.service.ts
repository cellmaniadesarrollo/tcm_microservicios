import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Order } from '../../order-workflow/entities/order.entity';
import { OrderWorkflowService } from '../../order-workflow/order-workflow.service';

const ESTADO_BODEGA = 9;
const ESTADO_INVENTARIO = 10;

@Injectable()
export class DeviceIntakesService {
    constructor(
        @InjectRepository(Order) private readonly orderRepo: Repository<Order>,
        private readonly orderWorkflow: OrderWorkflowService,
    ) { }

    /** Datos del equipo de la orden para el ingreso a inventario. No requiere compra ni pago. */
    async getOrderDevice(orderId: number, companyId: string) {
        const order = await this.orderRepo.createQueryBuilder('o')
            .leftJoinAndSelect('o.device', 'device')
            .leftJoinAndSelect('device.imeis', 'imei')
            .leftJoinAndSelect('device.model', 'model')
            .where('o.id = :orderId AND o.company_id = :companyId', { orderId, companyId })
            .getOne();

        if (!order) throw new RpcException(new NotFoundException(`Orden #${orderId} no encontrada`));
        if (!order.device) throw new RpcException(new BadRequestException('La orden no tiene dispositivo'));

        // Todos los IMEI del equipo, en orden estable, sin vacíos ni repetidos
        const imeis = [
            ...new Set(
                (order.device.imeis ?? [])
                    .slice()
                    .sort((a, b) => a.imei_id - b.imei_id)
                    .map((i) => String(i.imei_number ?? '').trim())
                    .filter(Boolean),
            ),
        ];

        return {
            orderNumber: order.order_number,
            deviceId: order.device.device_id,
            modelId: order.device.model?.models_id ?? null,
            imei: imeis[0] ?? null, // compatibilidad
            imeis,                  // todos (1 o 2)
        };
    }

    /** Evento DEVICE_INTAKE_COMPLETED: pasa la orden de BODEGA (9) a EN INVENTARIO (10). Idempotente. */
    async markOrderInInventory(data: { orderId?: number; companyId?: string; userId?: string }) {
        const { orderId, companyId, userId } = data ?? {};
        if (!orderId || !companyId || !userId) {
            // Eventos viejos del outbox (sin companyId/userId): no se reintentan
            console.warn('⚠️ [DeviceIntakes] Evento sin orderId/companyId/userId, se ignora:', data);
            return;
        }

        const order = await this.orderRepo.findOne({
            where: { id: orderId, company_id: companyId },
            select: ['id', 'current_status_id', 'branch_id'],
        });
        if (!order) {
            console.warn(`⚠️ [DeviceIntakes] Orden ${orderId} no encontrada`);
            return;
        }
        if (order.current_status_id === ESTADO_INVENTARIO) return; // evento repetido

        if (order.current_status_id !== ESTADO_BODEGA) {
            console.warn(`⚠️ [DeviceIntakes] Orden ${orderId} está en estado ${order.current_status_id}, no en BODEGA; no se cambia`);
            return;
        }

        await this.orderWorkflow.changeOrderStatus(
            { orderId, toStatusId: ESTADO_INVENTARIO, observation: 'Ingreso a inventario completado' },
            { userId, companyId, branchId: order.branch_id },
        );
    }
}