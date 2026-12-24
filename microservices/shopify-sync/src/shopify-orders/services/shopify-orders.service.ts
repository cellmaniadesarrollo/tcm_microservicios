import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ProductReplica } from '../../products-replica/entities/product-replica.entity';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifyOrder } from '../entities/shopify-order.entity';
import { ShopifyOrderLine } from '../entities/shopify-order-line.entity';

export type OrderFilter = 'AWAITING_PAYMENT' | 'PAID' | 'TO_FULFILL' | 'CANCELLED' | 'REFUNDED';

export interface OrderListQuery {
    filter?: OrderFilter;
    search?: string;
    limit?: number;
    offset?: number;
}

const PAID_SQL = `o.financialStatus IN ('paid','partially_refunded')`;
const COND: Record<OrderFilter, string> = {
    AWAITING_PAYMENT: `o.cancelledAt IS NULL AND o.financialStatus = 'pending'`,
    PAID: `o.cancelledAt IS NULL AND ${PAID_SQL}`,
    TO_FULFILL: `o.cancelledAt IS NULL AND ${PAID_SQL} AND (o.fulfillmentStatus IS NULL OR o.fulfillmentStatus = 'partial')`,
    CANCELLED: `o.cancelledAt IS NOT NULL`,
    REFUNDED: `o.financialStatus IN ('refunded','partially_refunded')`,
};

const money = (v: unknown) => Number(v ?? 0).toFixed(2);
const escLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

@Injectable()
export class ShopifyOrdersService {
    constructor(
        @InjectRepository(ShopifyOrder) private readonly orders: Repository<ShopifyOrder>,
        @InjectRepository(ShopifyOrderLine) private readonly lines: Repository<ShopifyOrderLine>,
        @InjectRepository(ProductReplica) private readonly replica: Repository<ProductReplica>,
    ) { }

    /** Crea o actualiza la orden desde un payload de webhook. Idempotente y tolerante al desorden. */
    async upsertFromWebhook(companyId: string, env: ShopifyEnvironment, p: any, manualNames: string[]) {
        const gid: string | undefined = p?.admin_graphql_api_id;
        if (!gid) throw new Error('Payload sin admin_graphql_api_id');

        const updatedAt = new Date(p.updated_at ?? Date.now());
        const gateways: string[] = p.payment_gateway_names ?? [];
        const manual = new Set(manualNames.map((n) => n.trim().toLowerCase()));
        const items: any[] = p.line_items ?? [];

        // Enlace con el ERP por SKU; lo que no coincide se guarda igual, sin productId
        const skus = [...new Set(items.map((l) => l.sku).filter(Boolean))] as string[];
        const erp = skus.length
            ? await this.replica.find({ where: { companyId, sku: In(skus) }, select: { id: true, sku: true } })
            : [];
        const bySku = new Map(erp.map((e) => [e.sku, e.id]));

        const customerName =
            [p.customer?.first_name, p.customer?.last_name].filter(Boolean).join(' ').trim() ||
            p.shipping_address?.name || p.billing_address?.name || null;

        return this.orders.manager.transaction(async (em) => {
            // Serializa eventos de la misma orden (create + paid llegan casi juntos)
            await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${companyId}:${env}:${gid}`]);

            let o = await em.findOne(ShopifyOrder, { where: { companyId, environment: env, shopifyOrderId: gid } });

            // Datos del cliente que trae este payload (null si el origen no tiene permiso para verlos)
            const incoming = {
                email: p.email ?? p.customer?.email ?? null,
                customerName,
                phone: p.phone ?? p.shipping_address?.phone ?? null,
                shippingAddress: p.shipping_address ?? null,
            } as const;

            if (o && o.shopifyUpdatedAt > updatedAt) {
                // Evento más viejo: no toca el estado, pero completa datos del cliente que falten.
                // Caso típico: el polling guardó una versión más nueva SIN cliente y luego llega el webhook con todo.
                let changed = false;
                for (const k of Object.keys(incoming) as (keyof typeof incoming)[]) {
                    if (o[k] == null && incoming[k] != null) {
                        (o as any)[k] = incoming[k];
                        changed = true;
                    }
                }
                if (changed) await em.save(o);
                return { skipped: true, orderId: o.id };
            }

            o ??= em.create(ShopifyOrder, { companyId, environment: env, shopifyOrderId: gid });
            Object.assign(o, {
                name: p.name ?? `#${p.order_number}`,
                orderNumber: p.order_number ?? null,
                // El dato nuevo gana; si viene vacío se conserva el que ya había
                email: incoming.email ?? o.email ?? null,
                customerName: incoming.customerName ?? o.customerName ?? null,
                phone: incoming.phone ?? o.phone ?? null,
                shippingAddress: incoming.shippingAddress ?? o.shippingAddress ?? null,
                currency: p.currency ?? 'USD',
                totalPrice: money(p.total_price),
                subtotalPrice: money(p.subtotal_price),
                totalTax: money(p.total_tax),
                totalShipping: money(p.total_shipping_price_set?.shop_money?.amount),
                financialStatus: p.financial_status ?? 'pending',
                fulfillmentStatus: p.fulfillment_status ?? null,
                paymentGateways: gateways,
                isManualPayment: gateways.some((g) => manual.has(g.trim().toLowerCase())),
                cancelledAt: p.cancelled_at ? new Date(p.cancelled_at) : null,
                cancelReason: p.cancel_reason ?? null,
                note: p.note ?? null,
                shopifyCreatedAt: new Date(p.created_at ?? Date.now()),
                shopifyUpdatedAt: updatedAt,
            });
            o = await em.save(o);

            await em.delete(ShopifyOrderLine, { orderId: o.id });
            if (items.length) {
                await em.insert(
                    ShopifyOrderLine,
                    items.map((l) => ({
                        orderId: o!.id,
                        shopifyLineId: String(l.id),
                        sku: l.sku || null,
                        title: String(l.title ?? l.name ?? '').slice(0, 500),
                        variantTitle: l.variant_title ?? null,
                        quantity: Number(l.quantity) || 0,
                        price: money(l.price),
                        shopifyProductId: l.product_id ? String(l.product_id) : null,
                        productId: l.sku ? bySku.get(l.sku) ?? null : null,
                    })),
                );
            }
            return { skipped: false, orderId: o.id };
        });
    }

    async list(companyId: string, environment: ShopifyEnvironment, q: OrderListQuery = {}) {
        const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
        const offset = Math.max(Number(q.offset) || 0, 0);
        const search = q.search?.trim();

        const base = () =>
            this.orders
                .createQueryBuilder('o')
                .where('o.companyId = :companyId AND o.environment = :environment', { companyId, environment });

        const filtered = base();
        if (q.filter && COND[q.filter]) filtered.andWhere(COND[q.filter]);
        if (search) {
            filtered.andWhere(`(o.name ILIKE :s OR o.email ILIKE :s OR o.customerName ILIKE :s)`, {
                s: `%${escLike(search)}%`,
            });
        }

        const [total, rows, counts] = await Promise.all([
            filtered.clone().getCount(),
            filtered.clone().orderBy('o.shopifyCreatedAt', 'DESC').offset(offset).limit(limit).getMany(),
            base()
                .select(`COUNT(*) FILTER (WHERE ${COND.AWAITING_PAYMENT})`, 'awaitingPayment')
                .addSelect(`COUNT(*) FILTER (WHERE ${COND.PAID})`, 'paid')
                .addSelect(`COUNT(*) FILTER (WHERE ${COND.TO_FULFILL})`, 'toFulfill')
                .addSelect(`COUNT(*) FILTER (WHERE ${COND.CANCELLED})`, 'cancelled')
                .addSelect(`COUNT(*) FILTER (WHERE ${COND.REFUNDED})`, 'refunded')
                .addSelect('COUNT(*)', 'all')
                .getRawOne(),
        ]);

        const lines = rows.length ? await this.lines.find({ where: { orderId: In(rows.map((r) => r.id)) } }) : [];
        const byOrder = new Map<string, ShopifyOrderLine[]>();
        for (const l of lines) byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l]);

        return {
            total,
            items: rows.map((o) => {
                const ls = byOrder.get(o.id) ?? [];
                return {
                    id: o.id,
                    shopifyOrderId: o.shopifyOrderId,
                    name: o.name,
                    customerName: o.customerName,
                    email: o.email,
                    phone: o.phone,
                    currency: o.currency,
                    totalPrice: o.totalPrice,
                    financialStatus: o.financialStatus,
                    fulfillmentStatus: o.fulfillmentStatus,
                    paymentState: this.paymentState(o),
                    paymentGateways: o.paymentGateways,
                    isManualPayment: o.isManualPayment,
                    cancelledAt: o.cancelledAt,
                    createdAt: o.shopifyCreatedAt,
                    itemsCount: ls.reduce((n, l) => n + l.quantity, 0),
                    hasUnlinkedLines: ls.some((l) => !l.productId),
                    lines: ls.map((l) => ({
                        title: l.title, variantTitle: l.variantTitle, sku: l.sku,
                        quantity: l.quantity, price: l.price, productId: l.productId,
                    })),
                };
            }),
            counts: Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, Number(v)])),
        };
    }

    private paymentState(o: ShopifyOrder): 'CANCELLED' | 'REFUNDED' | 'AWAITING_PAYMENT' | 'PAID' | 'OTHER' {
        if (o.cancelledAt) return 'CANCELLED';
        if (o.financialStatus === 'refunded') return 'REFUNDED';
        if (o.financialStatus === 'pending') return 'AWAITING_PAYMENT';
        if (o.financialStatus === 'paid' || o.financialStatus === 'partially_refunded') return 'PAID';
        return 'OTHER';
    }
}