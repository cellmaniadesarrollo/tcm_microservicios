import { Injectable } from "@nestjs/common";
import { DataSource, In } from "typeorm";
import { InvoicesService } from "./invoices.service";
import { SpareAssignmentsService } from "../spare-assignments/spare-assignments.service";
import { OrderDelivery } from "../order-workflow/entities/order-delivery.entity";
import { RpcException } from "@nestjs/microservices";
import { InvoiceEmissionStatus, OrderInvoice } from "./entities/order-invoice.entity";
import { SpareAssignment, SpareAssignmentStatus } from "../spare-assignments/entities/spare-assignment.entity";

@Injectable()
export class SpareBillingService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly invoices: InvoicesService,
        private readonly spares: SpareAssignmentsService,
    ) { }

    /** newValue: repuestos que aún no están guardados en ordenes */
    async prepare(orderId: number, companyId: string, newValue = 0) {
        const em = this.dataSource.manager;
        const delivery = await em.findOne(OrderDelivery, { where: { order_id: orderId, company_id: companyId } });
        if (!delivery) throw new RpcException('La orden no está cerrada');

        const invoice = await em.findOne(OrderInvoice, { where: { order_id: orderId } });
        if (invoice && invoice.status !== InvoiceEmissionStatus.ERROR) {
            throw new RpcException('La orden ya tiene factura y no se puede modificar');
        }
        if (Number(delivery.discount_total) > 0 || Number(delivery.priority_surcharge_amount) > 0) {
            throw new RpcException('La orden tiene descuento o recargo: se factura manualmente');
        }

        const spares = await em.find(SpareAssignment, {
            where: { order_id: orderId, status: In([SpareAssignmentStatus.ACTIVE, SpareAssignmentStatus.POST_DELIVERY]) },
        });
        if (spares.some((s) => !s.is_billable_in_repair_orders)) {
            throw new RpcException('Hay repuestos no facturables');
        }

        const details = await this.invoices.buildInvoiceDetails(em, orderId, spares);
        const labor = details.find((d) => d.service_code === 'MANO_DE_OBRA_ORDENES');
        const added = spares
            .filter((s) => s.status === SpareAssignmentStatus.POST_DELIVERY)
            .reduce((t, s) => t + s.quantity * (Number(s.unit_price) + Number(s.installation_price ?? 0)), newValue);

        const rest = Math.round((Number(labor?.unit_price ?? 0) - added) * 100) / 100;
        if (rest < 0) throw new RpcException('El repuesto supera la mano de obra cobrada');

        if (labor) labor.unit_price = rest;
        return { delivery, invoice, details: details.filter((d) => d.unit_price > 0 || !d.service_code) };
    }

    async emit(orderId: number, user: { userId: string; companyId: string }) {
        const { delivery: d, invoice, details } = await this.prepare(orderId, user.companyId);
        if (!d.billing_id) throw new RpcException('Faltan los datos de facturación del cliente');

        if (invoice) { // estaba en ERROR: se actualiza y reenvía
            await this.dataSource.manager.update(OrderInvoice, invoice.id, {
                details: details as any,
                billing_id: d.billing_id,
                billing_name: d.billing_name ?? '',
                billing_id_number: d.billing_id_number ?? '',
            });
            return this.invoices.resendInvoice(invoice.id, user);
        }
        return this.invoices.requestInvoiceEmission(
            orderId, user.companyId, d.branch_id, user.userId, d.payment_method_id, details,
            { id: d.billing_id, name: d.billing_name ?? '', idNumber: d.billing_id_number ?? '' },
        );
    }

    async receive(data: any) {
        for (const l of data.lines) {
            await this.spares.assignSpare({
                id: l.movementId, movementId: l.movementId, orderId: data.orderId, quantity: l.quantity,
                spare: { ...l, isBillableInRepairOrders: true },
                origin: 'inventory-core', countsForOrder: false,
                createdById: data.requestedById, createdAt: new Date(), updatedAt: new Date(),
            });
        }
        await this.emit(data.orderId, { userId: data.requestedById, companyId: data.companyId });
    }
}