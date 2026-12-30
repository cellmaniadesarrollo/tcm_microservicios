import { Controller, Logger } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CreateOrderInput, OrderLineInput, PaymentInput, PrintOrderInput, ProofFile, SalesOrdersService, UserCtx } from '../services/sales-orders.service';
import { InvoiceOrderInput, SalesOrderInvoiceService } from '../services/sales-order-invoice.service';

@Controller()
export class SalesOrdersController {
    private readonly logger = new Logger(SalesOrdersController.name);

    constructor(
        private readonly service: SalesOrdersService,
        private readonly invoicing: SalesOrderInvoiceService,
    ) { }

    @MessagePattern({ cmd: 'sales_order.invoice' })
    invoice(@Payload() d: { id: string; dto: InvoiceOrderInput; user: UserCtx }) {
        return this.invoicing.invoice(d.id, d.dto, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.create' })
    create(@Payload() d: { dto: CreateOrderInput; user: UserCtx }) {
        return this.service.create(d.dto, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.list' })
    list(@Payload() d: { user: UserCtx }) {
        return this.service.list(d.user);
    }

    @MessagePattern({ cmd: 'sales_order.get' })
    get(@Payload() d: { id: string; user: UserCtx }) {
        return this.service.findOne(d.id, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.add_payment' })
    async addPayment(@Payload() d: { id: string; dto: PaymentInput; file?: ProofFile; user: UserCtx }) {
        try {
            return await this.service.addPayment(d.id, d.dto, d.user, d.file);
        } catch (e: any) {
            this.logger.error(`Abono del pedido ${d.id}: ${e?.message}`, e?.stack);
            throw e;
        }
    }

    @MessagePattern({ cmd: 'sales_order.void_payment' })
    voidPayment(@Payload() d: { id: string; paymentId: string; reason: string; user: UserCtx }) {
        return this.service.voidPayment(d.id, d.paymentId, d.reason, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.link_product' })
    linkProduct(@Payload() d: { id: string; lineId: string; productId: string; productSku?: string; productName?: string; lotId?: string; user: UserCtx }) {
        return this.service.linkProduct(d.id, d.lineId, d.productId, d.user, d.productSku, d.productName, d.lotId);
    }

    @MessagePattern({ cmd: 'sales_order.cancel' })
    cancel(@Payload() d: { id: string; user: UserCtx }) {
        return this.service.cancel(d.id, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.change_product' })
    changeProduct(@Payload() d: { id: string; lineId: string; dto: OrderLineInput; user: UserCtx }) {
        return this.service.changeProduct(d.id, d.lineId, d.dto, d.user);
    }

    @MessagePattern({ cmd: 'sales_order.print' })
    print(@Payload() d: { id: string; dto: PrintOrderInput; branchId?: string; user: UserCtx }) {
        return this.service.print(d.id, d.dto, d.user, d.branchId);
    }
}