import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifyOrder } from '../entities/shopify-order.entity';
import { ShopifyOrderLine } from '../entities/shopify-order-line.entity';
import { ShopifyOrdersSyncService } from './shopify-orders-sync.service';

const MARK_PAID = `
mutation MarkPaid($input: OrderMarkAsPaidInput!) {
  orderMarkAsPaid(input: $input) {
    order { id displayFinancialStatus }
    userErrors { field message }
  }
}`;

const FULFILLMENT_ORDERS = `
query FO($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) { nodes { id status } }
  }
}`;

const FULFILL = `
mutation Fulfill($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment { id status }
    userErrors { field message }
  }
}`;

export interface FulfillInput {
    trackingNumber?: string;
    trackingCompany?: string;
    trackingUrl?: string;
    notifyCustomer?: boolean;
}

@Injectable()
export class ShopifyOrderActionsService {
    private readonly busy = new Set<string>();

    constructor(
        @InjectRepository(ShopifyOrder) private readonly orders: Repository<ShopifyOrder>,
        @InjectRepository(ShopifyOrderLine) private readonly lines: Repository<ShopifyOrderLine>,
        @InjectRepository(ProductReplica) private readonly replica: Repository<ProductReplica>,
        private readonly gql: ShopifyGraphqlService,
        private readonly sync: ShopifyOrdersSyncService,
    ) { }

    // ───────── Detalle ─────────
    async detail(companyId: string, env: ShopifyEnvironment, id: string) {
        const o = await this.find(companyId, env, id);
        const ls = await this.lines.find({ where: { orderId: o.id } });

        const ids = [...new Set(ls.map((l) => l.productId).filter((x): x is string => !!x))];
        const erp = ids.length
            ? await this.replica.find({ where: { companyId, id: In(ids) }, select: { id: true, name: true } })
            : [];
        const erpName = new Map(erp.map((p) => [p.id, p.name]));

        return {
            id: o.id,
            shopifyOrderId: o.shopifyOrderId,
            name: o.name,
            createdAt: o.shopifyCreatedAt,
            updatedAt: o.shopifyUpdatedAt,
            customer: { name: o.customerName, email: o.email, phone: o.phone },
            shippingAddress: o.shippingAddress,
            note: o.note,
            currency: o.currency,
            totals: {
                subtotal: o.subtotalPrice, shipping: o.totalShipping, tax: o.totalTax, total: o.totalPrice,
            },
            financialStatus: o.financialStatus,
            fulfillmentStatus: o.fulfillmentStatus,
            paymentState: this.paymentState(o),
            paymentGateways: o.paymentGateways,
            isManualPayment: o.isManualPayment,
            cancelledAt: o.cancelledAt,
            cancelReason: o.cancelReason,
            paymentConfirmation: o.paymentConfirmedAt
                ? { at: o.paymentConfirmedAt, byUserId: o.paymentConfirmedBy }
                : null,
            shipment: o.fulfilledAt
                ? {
                    at: o.fulfilledAt, byUserId: o.fulfilledBy,
                    trackingNumber: o.trackingNumber, trackingCompany: o.trackingCompany, trackingUrl: o.trackingUrl,
                }
                : null,
            actions: {
                canConfirmPayment: this.canConfirm(o),
                canFulfill: this.canFulfill(o),
            },
            lines: ls.map((l) => ({
                title: l.title, variantTitle: l.variantTitle, sku: l.sku,
                quantity: l.quantity, price: l.price,
                lineTotal: (Number(l.price) * l.quantity).toFixed(2),
                productId: l.productId,
                erpName: l.productId ? erpName.get(l.productId) ?? null : null,
            })),
        };
    }

    // ───────── Confirmar pago manual ─────────
    async confirmPayment(companyId: string, env: ShopifyEnvironment, id: string, userId: string) {
        return this.exclusive(id, async () => {
            const o = await this.find(companyId, env, id);
            if (!this.canConfirm(o)) {
                throw new RpcException(
                    new ConflictException('Solo se puede confirmar el pago de una orden pendiente y no cancelada'),
                );
            }

            const r = await this.gql.request<any>(companyId, env, MARK_PAID, { input: { id: o.shopifyOrderId } });
            this.throwUserErrors(r.orderMarkAsPaid.userErrors);

            // Se guarda quién y cuándo antes de releer: si la relectura falla, el registro no se pierde
            o.paymentConfirmedAt = new Date();
            o.paymentConfirmedBy = userId;
            await this.orders.save(o);

            await this.refresh(companyId, env, o.shopifyOrderId);
            return this.detail(companyId, env, id);
        });
    }

    // ───────── Despacho ─────────
    async fulfill(companyId: string, env: ShopifyEnvironment, id: string, userId: string, input: FulfillInput) {
        return this.exclusive(id, async () => {
            const o = await this.find(companyId, env, id);
            if (!this.canFulfill(o)) {
                throw new RpcException(
                    new ConflictException('Solo se puede despachar una orden pagada, no cancelada y sin despachar'),
                );
            }

            const fo = await this.gql.request<any>(companyId, env, FULFILLMENT_ORDERS, { id: o.shopifyOrderId });
            const open: string[] = (fo.order?.fulfillmentOrders?.nodes ?? [])
                .filter((n: any) => n.status === 'OPEN' || n.status === 'IN_PROGRESS')
                .map((n: any) => n.id);
            if (!open.length) {
                throw new RpcException(new ConflictException('Shopify no tiene nada pendiente de despachar en esta orden'));
            }

            const number = input.trackingNumber?.trim();
            const company = input.trackingCompany?.trim();
            const url = input.trackingUrl?.trim();

            const r = await this.gql.request<any>(companyId, env, FULFILL, {
                fulfillment: {
                    notifyCustomer: input.notifyCustomer ?? true,
                    lineItemsByFulfillmentOrder: open.map((fulfillmentOrderId) => ({ fulfillmentOrderId })),
                    ...(number || company || url
                        ? {
                            trackingInfo: {
                                ...(number ? { number } : {}),
                                ...(company ? { company } : {}),
                                ...(url ? { url } : {}),
                            },
                        }
                        : {}),
                },
            });
            this.throwUserErrors(r.fulfillmentCreate.userErrors);

            o.fulfilledAt = new Date();
            o.fulfilledBy = userId;
            o.trackingNumber = number ?? null;
            o.trackingCompany = company ?? null;
            o.trackingUrl = url ?? null;
            await this.orders.save(o);

            await this.refresh(companyId, env, o.shopifyOrderId);
            return this.detail(companyId, env, id);
        });
    }

    // ───────── Privados ─────────
    private canConfirm(o: ShopifyOrder) {
        return !o.cancelledAt && o.financialStatus === 'pending';
    }

    private canFulfill(o: ShopifyOrder) {
        return (
            !o.cancelledAt &&
            (o.financialStatus === 'paid' || o.financialStatus === 'partially_refunded') &&
            (o.fulfillmentStatus === null || o.fulfillmentStatus === 'partial')
        );
    }

    private paymentState(o: ShopifyOrder) {
        if (o.cancelledAt) return 'CANCELLED';
        if (o.financialStatus === 'refunded') return 'REFUNDED';
        if (o.financialStatus === 'pending') return 'AWAITING_PAYMENT';
        if (o.financialStatus === 'paid' || o.financialStatus === 'partially_refunded') return 'PAID';
        return 'OTHER';
    }

    private async find(companyId: string, environment: ShopifyEnvironment, id: string) {
        const o = await this.orders.findOne({ where: { id, companyId, environment } });
        if (!o) throw new RpcException(new NotFoundException('Orden no encontrada'));
        return o;
    }

    /** La acción en Shopify ya se hizo; si solo falla la relectura, no se reporta como fallo de la acción. */
    private async refresh(companyId: string, env: ShopifyEnvironment, gid: string) {
        try {
            await this.sync.refreshOne(companyId, env, gid);
        } catch {
            // el próximo polling lo corrige
        }
    }

    /** Evita doble clic: dos acciones simultáneas sobre la misma orden. */
    private async exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
        if (this.busy.has(id)) {
            throw new RpcException(new ConflictException('Ya hay una acción en curso para esta orden'));
        }
        this.busy.add(id);
        try {
            return await fn();
        } finally {
            this.busy.delete(id);
        }
    }

    private throwUserErrors(errors?: Array<{ message: string }>) {
        if (errors?.length) {
            throw new RpcException(new BadRequestException(`Shopify: ${errors.map((e) => e.message).join('; ')}`));
        }
    }
}