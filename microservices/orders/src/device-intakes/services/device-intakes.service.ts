import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Order } from '../../order-workflow/entities/order.entity';

@Injectable()
export class DeviceIntakesService {
    constructor(@InjectRepository(Order) private readonly orderRepo: Repository<Order>) { }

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

        return {
            orderNumber: order.order_number,
            deviceId: order.device.device_id,
            modelId: order.device.model?.models_id ?? null,
            imei: order.device.imeis?.[0]?.imei_number ?? null,
        };
    }
}