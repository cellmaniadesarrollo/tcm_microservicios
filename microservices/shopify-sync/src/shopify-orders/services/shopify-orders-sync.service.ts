import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';
import { ShopifyCredentialsService } from '../../shopify-credentials/services/shopify-credentials.service';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifySyncState } from '../entities/shopify-sync-state.entity';
import { ShopifyOrdersService } from './shopify-orders.service';

const PAGE_SIZE = 50;
const MAX_PAGES = 10;                       // 500 órdenes por corrida; si hay más, la siguiente continúa
const OVERLAP_MS = 5 * 60 * 1000;
const FIRST_RUN_DAYS = 14;
const BLOCKED_RETRY_MS = 60 * 60 * 1000;    // cada hora se vuelve a probar la consulta completa

const ORDER_BASE = `
  id name number createdAt updatedAt cancelledAt cancelReason note
  displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
  totalPriceSet { shopMoney { amount currencyCode } }
  subtotalPriceSet { shopMoney { amount } }
  totalTaxSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  lineItems(first: 100) {
    nodes {
      id sku title variantTitle quantity
      originalUnitPriceSet { shopMoney { amount } }
      product { id }
    }
  }`;

// Campos que Shopify protege (datos personales del cliente)
const ORDER_CUSTOMER = `
  email phone
  customer { firstName lastName email }
  shippingAddress { name phone address1 address2 city province country zip }`;

const query = (withCustomer: boolean) => `
query Orders($first: Int!, $after: String, $q: String) {
  orders(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ORDER_BASE} ${withCustomer ? ORDER_CUSTOMER : ''} }
  }
}`;

const queryOne = (withCustomer: boolean) => `
query One($id: ID!) {
  order(id: $id) { ${ORDER_BASE} ${withCustomer ? ORDER_CUSTOMER : ''} }
}`;

const lastId = (gid?: string | null) => (gid ? gid.split('/').pop()! : null);
const amount = (s: any) => s?.shopMoney?.amount ?? null;
const FULFILLMENT: Record<string, string | null> = {
    UNFULFILLED: null, PARTIALLY_FULFILLED: 'partial', FULFILLED: 'fulfilled',
};

/** Convierte un nodo GraphQL a la forma del payload de webhook que ya entiende upsertFromWebhook. */
function toWebhookShape(n: any) {
    const fs = n.displayFulfillmentStatus as string | undefined;
    return {
        admin_graphql_api_id: n.id,
        name: n.name,
        order_number: n.number,
        email: n.email ?? n.customer?.email ?? null,
        phone: n.phone ?? null,
        customer: n.customer
            ? { first_name: n.customer.firstName, last_name: n.customer.lastName, email: n.customer.email }
            : null,
        shipping_address: n.shippingAddress
            ? {
                name: n.shippingAddress.name, phone: n.shippingAddress.phone,
                address1: n.shippingAddress.address1, address2: n.shippingAddress.address2,
                city: n.shippingAddress.city, province: n.shippingAddress.province,
                country: n.shippingAddress.country, zip: n.shippingAddress.zip,
            }
            : null,
        currency: n.totalPriceSet?.shopMoney?.currencyCode,
        total_price: amount(n.totalPriceSet),
        subtotal_price: amount(n.subtotalPriceSet),
        total_tax: amount(n.totalTaxSet),
        total_shipping_price_set: { shop_money: { amount: amount(n.totalShippingPriceSet) } },
        financial_status: String(n.displayFinancialStatus ?? 'PENDING').toLowerCase(),
        fulfillment_status: fs && fs in FULFILLMENT ? FULFILLMENT[fs] : fs ? fs.toLowerCase() : null,
        payment_gateway_names: n.paymentGatewayNames ?? [],
        cancelled_at: n.cancelledAt ?? null,
        cancel_reason: n.cancelReason ? String(n.cancelReason).toLowerCase() : null,
        note: n.note ?? null,
        created_at: n.createdAt,
        updated_at: n.updatedAt,
        line_items: (n.lineItems?.nodes ?? []).map((l: any) => ({
            id: lastId(l.id),
            sku: l.sku,
            title: l.title,
            variant_title: l.variantTitle,
            quantity: l.quantity,
            price: amount(l.originalUnitPriceSet),
            product_id: lastId(l.product?.id),
        })),
    };
}

@Injectable()
export class ShopifyOrdersSyncService {
    private readonly logger = new Logger(ShopifyOrdersSyncService.name);
    private readonly running = new Set<string>();
    private readonly blockedUntil = new Map<string, number>();

    constructor(
        @InjectRepository(ShopifySyncState) private readonly state: Repository<ShopifySyncState>,
        private readonly creds: ShopifyCredentialsService,
        private readonly gql: ShopifyGraphqlService,
        private readonly orders: ShopifyOrdersService,
    ) { }

    // ───────── Programado: 8:00 a 22:00 (Ecuador), cada 30 min ─────────
    @Cron('0 7 * * *', { timeZone: 'America/Guayaquil' })
    async scheduled() {
        const all = await this.creds.listAll();
        for (const c of all) {
            try {
                await this.sync(c.companyId, c.environment);
            } catch (e: any) {
                this.logger.warn(`Sync ${c.companyId}/${c.environment} omitido: ${e?.message ?? e}`);
            }
        }
    }

    // ───────── Estado para mostrar "última sincronización" ─────────
    async status(companyId: string, environment: ShopifyEnvironment) {
        const s = await this.state.findOne({ where: { companyId, environment } });
        return {
            lastRunAt: s?.lastRunAt ?? null,
            lastRunStatus: s?.lastRunStatus ?? null,
            lastError: s?.lastError ?? null,
            cursor: s?.ordersCursor ?? null,
            protectedFields: s?.protectedFields ?? null,
            running: this.running.has(`${companyId}:${environment}`),
        };
    }

    // ───────── Sincronización (manual y programada) ─────────
    async sync(companyId: string, env: ShopifyEnvironment) {
        const key = `${companyId}:${env}`;
        if (this.running.has(key)) return { alreadyRunning: true };
        this.running.add(key);

        let st = await this.state.findOne({ where: { companyId, environment: env } });
        st ??= this.state.create({ companyId, environment: env, ordersCursor: null });

        try {
            const cred = await this.creds.getDecrypted(companyId, env); // falla si está desactivada
            const from = st.ordersCursor
                ? new Date(st.ordersCursor.getTime() - OVERLAP_MS)
                : new Date(Date.now() - FIRST_RUN_DAYS * 86_400_000);
            const q = `updated_at:>='${from.toISOString()}'`;

            let after: string | null = null;
            let fetched = 0, upserted = 0, skipped = 0, failed = 0;
            let maxUpdated: Date | null = null;
            let blocked = false;
            let truncated = false;

            for (let page = 0; page < MAX_PAGES; page++) {
                const res = await this.fetchPage(companyId, env, q, after);
                blocked = blocked || res.blocked;

                for (const n of res.nodes) {
                    fetched++;
                    try {
                        const r: any = await this.orders.upsertFromWebhook(
                            companyId, env, toWebhookShape(n), cred.manualGatewayNames,
                        );
                        r.skipped ? skipped++ : upserted++;
                    } catch (e: any) {
                        failed++;
                        this.logger.error(`Orden ${n.name} no se pudo guardar: ${e?.message ?? e}`);
                    }
                    const u = new Date(n.updatedAt);
                    if (!maxUpdated || u > maxUpdated) maxUpdated = u;
                }

                if (!res.hasNext) break;
                after = res.endCursor;
                if (page === MAX_PAGES - 1) truncated = true;
            }

            // Con fallos no se avanza el cursor: la siguiente corrida los reintenta
            if (failed === 0 && maxUpdated && (!st.ordersCursor || maxUpdated > st.ordersCursor)) {
                st.ordersCursor = maxUpdated;
            }
            st.lastRunAt = new Date();
            st.lastRunStatus = failed ? 'FAILED' : 'OK';
            st.lastError = failed ? `${failed} órdenes no se pudieron guardar` : null;
            st.protectedFields = blocked ? 'BLOCKED' : 'OK';
            await this.state.save(st);

            return {
                alreadyRunning: false, from: from.toISOString(),
                fetched, upserted, skipped, failed, truncated,
                protectedFields: st.protectedFields,
            };
        } catch (e: any) {
            st.lastRunAt = new Date();
            st.lastRunStatus = 'FAILED';
            st.lastError = String(e?.message ?? e).slice(0, 500);
            await this.state.save(st);
            throw e;
        } finally {
            this.running.delete(key);
        }
    }

    /** Lee UNA orden de Shopify y la guarda. Lo usan confirmar pago y despacho. */
    async refreshOne(companyId: string, env: ShopifyEnvironment, shopifyOrderId: string) {
        const cred = await this.creds.getDecrypted(companyId, env);
        const key = `${companyId}:${env}`;
        let blocked = (this.blockedUntil.get(key) ?? 0) > Date.now();

        let data: any;
        if (!blocked) {
            try {
                data = await this.gql.request<any>(companyId, env, queryOne(true), { id: shopifyOrderId });
            } catch (e: any) {
                this.logger.warn(`Orden con datos del cliente rechazada, uso la básica: ${e?.message ?? e}`);
                blocked = true;
                this.blockedUntil.set(key, Date.now() + BLOCKED_RETRY_MS);
            }
        }
        if (blocked) data = await this.gql.request<any>(companyId, env, queryOne(false), { id: shopifyOrderId });

        if (!data?.order) throw new Error('La orden ya no existe en Shopify');
        return this.orders.upsertFromWebhook(companyId, env, toWebhookShape(data.order), cred.manualGatewayNames);
    }

    // ───────── Privados ─────────
    private async fetchPage(companyId: string, env: ShopifyEnvironment, q: string, after: string | null) {
        const key = `${companyId}:${env}`;
        const vars = { first: PAGE_SIZE, after, q };
        let blocked = (this.blockedUntil.get(key) ?? 0) > Date.now();

        let data: any;
        if (!blocked) {
            try {
                data = await this.gql.request<any>(companyId, env, query(true), vars);
            } catch (e: any) {
                this.logger.warn(`Consulta con datos del cliente rechazada, uso la básica: ${e?.message ?? e}`);
                blocked = true;
                this.blockedUntil.set(key, Date.now() + BLOCKED_RETRY_MS);
            }
        }
        if (blocked) data = await this.gql.request<any>(companyId, env, query(false), vars);

        const conn = data.orders;
        return {
            nodes: conn.nodes as any[],
            hasNext: !!conn.pageInfo?.hasNextPage,
            endCursor: conn.pageInfo?.endCursor ?? null,
            blocked,
        };
    }

    clearCustomerBlock(companyId: string, env: ShopifyEnvironment) {
        this.blockedUntil.delete(`${companyId}:${env}`);
    }
}