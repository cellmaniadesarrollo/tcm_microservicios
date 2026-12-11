// src/broadcast/broadcast.service.ts
import { Injectable } from '@nestjs/common';
import { KafkaProducerService } from '../kafka/kafka.producer';

const TOPICS = {
  ORDER_CREATED: 'ms.order.created',
  ORDER_UPDATED: 'ms.order.updated',
  SPARE_CANCELLATION_REQUESTED: 'ms.inventory.spare.cancellation.requested',
  // Solicitudes sobre asignaciones origin = 'inventory-core' (el legacy NO consume este topic)
  SPARE_CANCELLATION_REQUESTED_CORE: 'ms.inventory.core.spare.cancellation.requested',
  INVOICE_EMISSION_REQUESTED: 'ms.order.invoice.emission.requested',
  // Facturas de asignaciones inventory-core (lo consume el ms de billing)
  INVOICE_EMISSION_REQUESTED_CORE: 'ms.order.core.invoice.emission.requested',
} as const;

@Injectable()
export class BroadcastService {
  constructor(private readonly kafkaProducer: KafkaProducerService) { }

  async publishOrderCreated(order: any): Promise<void> {
    await this.kafkaProducer.emit(
      TOPICS.ORDER_CREATED,
      'ORDER_CREATED',
      order,
      order.id?.toString(),
    );
  }

  async publishOrderUpdated(
    orderId: number,
    changedScope: string,
    payload: Record<string, any>,
  ): Promise<void> {
    await this.kafkaProducer.emit(
      TOPICS.ORDER_UPDATED,
      'ORDER_UPDATED',
      {
        order_id: orderId,
        changed_scope: changedScope,
        payload,
        updatedAt: new Date().toISOString(),
      },
      orderId.toString(),
    );
  }

  // ── FIX: forma COMPLETA y verídica del registro de cancelación, idéntica
  // a la que manda el bulk/polling. Ningún consumidor (ms-inventory) debe
  // recibir una versión recortada según el canal por el que llegó el evento.
  async publishSpareCancellationRequested(request: {
    id: number;
    request_id: string;
    movement_id: string;
    spare_assignment_id: string;
    order_id: number;
    sku: string;
    product_name: string;
    quantity: number;
    unit_price: number;
    status: string;
    reason: string | null;
    reversal_movement_id: string | null;
    error_detail: string | null;
    retry_count: number;
    confirmed_at: Date | null;
    created_at: Date;
    updated_at: Date;
    requested_by_id: string | null;
    requested_by_username: string | null;
    requested_by_first_name: string | null;
    requested_by_last_name: string | null;
  }, origin: string = 'legacy'): Promise<void> {

    // El topic depende de quién es dueño de la asignación. Cualquier valor distinto
    // de 'inventory-core' va al legacy (comportamiento original).
    const topic = origin === 'inventory-core'
      ? TOPICS.SPARE_CANCELLATION_REQUESTED_CORE
      : TOPICS.SPARE_CANCELLATION_REQUESTED;

    const ok = await this.kafkaProducer.emit(
      topic,
      'SPARE_CANCELLATION_REQUESTED',
      request,
      request.movement_id,
    );
    if (!ok) throw new Error(`No se pudo publicar la solicitud de cancelación ${request.request_id}`);
  }

  async publishInvoiceEmissionRequested(
    payload: { order_id: number;[key: string]: any },
    origin: string = 'legacy',
  ): Promise<void> {
    const topic = origin === 'inventory-core'
      ? TOPICS.INVOICE_EMISSION_REQUESTED_CORE
      : TOPICS.INVOICE_EMISSION_REQUESTED;

    const ok = await this.kafkaProducer.emit(
      topic,
      'INVOICE_EMISSION_REQUESTED',
      payload,
      payload.order_id?.toString(),
    );
    if (!ok) throw new Error(`No se pudo publicar la factura de la orden ${payload.order_id}`);
  }
}