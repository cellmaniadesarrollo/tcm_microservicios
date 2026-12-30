import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { KafkaConsumerService } from '../kafka/kafka.consumer';
import { PartRequest } from '../order-part-request/entities/part-request.entity';
import { PartRequestStatusHistory } from '../order-part-request/entities/part-request-status-history.entity';
import { PartRequestStatus } from '../order-part-request/entities/enums/part-request-status.enum';
import { nextCompanyNumber } from '../order-part-request/helpers/company-numbering.helper';

const TOPIC = 'sales-order.parts-requested';
const EVENT = 'SALES_ORDER_PARTS_REQUESTED';

@Injectable()
export class SalesOrderRequestsListener {
    constructor(
        private readonly ds: DataSource,
        private readonly kafkaConsumer: KafkaConsumerService,
    ) { }

    registerHandlers() {
        this.kafkaConsumer.registerHandler(TOPIC, (eventType, data) => this.handle(eventType, data));
    }

    private async handle(eventType: string, data: any) {
        if (eventType !== EVENT) {
            console.warn(`⚠️ [SalesOrderRequestsListener] eventType desconocido: ${eventType}`);
            return;
        }

        for (const line of data.lines) {
            await this.ds.transaction(async (manager) => {
                const exists = await manager.findOne(PartRequest, {
                    where: { sales_order_line_id: line.lineId },
                });
                if (exists) return;

                const numero = await nextCompanyNumber(manager, data.companyId, 'part_request');
                const saved = await manager.save(manager.create(PartRequest, {
                    company_id: data.companyId,
                    numero,
                    technician_id: data.userId,
                    sales_order_line_id: line.lineId,
                    sales_order_number: data.salesOrderNumber,
                    // [PV-12] sirve para buscar en la lista las solicitudes del pedido 12
                    descripcion: `[PV-${data.salesOrderNumber}] ${line.quantity} x ${line.description} - ${data.customerName}`.slice(0, 500),
                    marca: line.brandName || 'N/A',
                    modelo: line.modelName || 'N/A',
                    tipo: line.partType || 'N/A',
                    precio_acordado: line.unitPrice,
                    estado: PartRequestStatus.SOLICITADO,
                }));

                await manager.save(manager.create(PartRequestStatusHistory, {
                    part_request_id: saved.id,
                    estado_anterior: null,
                    estado_nuevo: PartRequestStatus.SOLICITADO,
                    actor_id: data.userId,
                }));
            });
        }
        console.log(`🟢 [${eventType}] pedido ${data.salesOrderNumber}: solicitudes creadas`);
    }
}