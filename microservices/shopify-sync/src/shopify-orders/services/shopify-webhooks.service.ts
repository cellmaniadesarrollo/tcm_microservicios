import { BadRequestException, HttpException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, timingSafeEqual } from 'crypto';
import { Repository } from 'typeorm';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';
import { ShopifyCredentialsService } from '../../shopify-credentials/services/shopify-credentials.service';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';
import { ShopifyWebhookEvent } from '../entities/shopify-webhook-event.entity';
import { ShopifyOrdersService } from './shopify-orders.service';

const TOPICS = ['ORDERS_CREATE', 'ORDERS_PAID', 'ORDERS_UPDATED', 'ORDERS_CANCELLED'] as const;

const LIST_SUBS = `
query Subs {
  webhookSubscriptions(first: 50) {
    nodes {
      id
      topic
      endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } }
    }
  }
}`;

const CREATE_SUB = `
mutation Create($topic: WebhookSubscriptionTopic!, $url: URL!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: { callbackUrl: $url, format: JSON }) {
    webhookSubscription { id }
    userErrors { field message }
  }
}`;

const UPDATE_SUB = `
mutation Update($id: ID!, $url: URL!) {
  webhookSubscriptionUpdate(id: $id, webhookSubscription: { callbackUrl: $url }) {
    webhookSubscription { id }
    userErrors { field message }
  }
}`;

export interface IncomingWebhook {
    credentialId: string;
    topic: string;        // "orders/create"
    shopDomain: string;
    eventId: string;
    hmac: string;
    rawBody: string;      // base64 del cuerpo EXACTO recibido
}

@Injectable()
export class ShopifyWebhooksService {
    private readonly logger = new Logger(ShopifyWebhooksService.name);

    constructor(
        @InjectRepository(ShopifyWebhookEvent) private readonly events: Repository<ShopifyWebhookEvent>,
        private readonly creds: ShopifyCredentialsService,
        private readonly gql: ShopifyGraphqlService,
        private readonly orders: ShopifyOrdersService,
    ) { }

    // ───────── Registro (idempotente) ─────────
    async register(companyId: string, env: ShopifyEnvironment) {
        const url = await this.callbackUrl(companyId, env);
        const existing = await this.currentSubs(companyId, env);

        const results: { topic: string; action: 'CREATED' | 'UPDATED' | 'UNCHANGED'; }[] = [];
        for (const topic of TOPICS) {
            const sub = existing.get(topic);
            if (sub?.callbackUrl === url) {
                results.push({ topic, action: 'UNCHANGED' });
            } else if (sub) {
                const r = await this.gql.request<any>(companyId, env, UPDATE_SUB, { id: sub.id, url });
                this.throwUserErrors(r.webhookSubscriptionUpdate.userErrors);
                results.push({ topic, action: 'UPDATED' });
            } else {
                const r = await this.gql.request<any>(companyId, env, CREATE_SUB, { topic, url });
                this.throwUserErrors(r.webhookSubscriptionCreate.userErrors);
                results.push({ topic, action: 'CREATED' });
            }
        }
        return { callbackUrl: url, results };
    }

    async status(companyId: string, env: ShopifyEnvironment) {
        const url = await this.callbackUrl(companyId, env);
        const existing = await this.currentSubs(companyId, env);
        const topics = TOPICS.map((topic) => {
            const sub = existing.get(topic);
            return { topic, registered: !!sub, callbackUrl: sub?.callbackUrl ?? null, upToDate: sub?.callbackUrl === url };
        });
        const ok = topics.filter((t) => t.upToDate).length;
        return {
            expectedUrl: url,
            state: ok === TOPICS.length ? 'ACTIVE' : topics.some((t) => t.registered) ? 'INCOMPLETE' : 'INACTIVE',
            topics,
        };
    }

    // ───────── Recepción ─────────
    /** Verifica firma, deduplica y guarda. El procesamiento corre aparte para responder rápido a Shopify. */
    async receive(d: IncomingWebhook) {
        let cred;
        try {
            cred = await this.creds.getDecryptedById(d.credentialId);
        } catch (e) {
            if (e instanceof HttpException) throw new RpcException(e);
            throw e;
        }

        const body = Buffer.from(d.rawBody ?? '', 'base64');
        const expected = createHmac('sha256', cred.webhookSecret).update(body).digest();
        const given = Buffer.from(d.hmac ?? '', 'base64');
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
            throw new RpcException(new UnauthorizedException('Firma inválida'));
        }
        if (d.shopDomain?.toLowerCase() !== cred.shopDomain.toLowerCase()) {
            throw new RpcException(new UnauthorizedException('Tienda no coincide'));
        }
        if (!d.eventId) throw new RpcException(new BadRequestException('Falta el id del evento'));

        let payload: any;
        try {
            payload = JSON.parse(body.toString('utf8'));
        } catch {
            throw new RpcException(new BadRequestException('Cuerpo no es JSON'));
        }

        try {
            const ev = await this.events.save(
                this.events.create({
                    companyId: cred.companyId, environment: cred.environment,
                    eventId: d.eventId, topic: d.topic, payload,
                }),
            );
            void this.process(ev.id);
            return { ok: true };
        } catch (e: any) {
            if (e?.code !== '23505') throw e;
            // Duplicado: solo se reprocesa si el intento anterior falló
            const prev = await this.events.findOne({
                where: { companyId: cred.companyId, environment: cred.environment, eventId: d.eventId },
            });
            if (prev?.status === 'FAILED') void this.process(prev.id);
            return { ok: true, duplicate: true };
        }
    }

    private async process(eventId: string) {
        const ev = await this.events.findOneBy({ id: eventId });
        if (!ev) return;
        try {
            if (ev.topic.startsWith('orders/')) {
                const cred = await this.creds.getDecrypted(ev.companyId, ev.environment);
                await this.orders.upsertFromWebhook(ev.companyId, ev.environment, ev.payload, cred.manualGatewayNames);
            }
            ev.status = 'PROCESSED';
            ev.error = null;
        } catch (e: any) {
            ev.status = 'FAILED';
            ev.error = String(e?.message ?? e).slice(0, 1000);
            this.logger.error(`Webhook ${ev.topic} (${ev.eventId}) falló: ${ev.error}`);
        }
        ev.processedAt = new Date();
        await this.events.save(ev);
    }

    // ───────── Privados ─────────
    private async callbackUrl(companyId: string, env: ShopifyEnvironment) {
        const base = process.env.PUBLIC_WEBHOOK_BASE_URL?.replace(/\/+$/, '');
        if (!base) throw new RpcException(new BadRequestException('Falta PUBLIC_WEBHOOK_BASE_URL en el servidor'));
        try {
            const c = await this.creds.getDecrypted(companyId, env);
            return `${base}/shopify/webhooks/incoming/${c.id}`;
        } catch (e) {
            if (e instanceof HttpException) throw new RpcException(e);
            throw e;
        }
    }

    private async currentSubs(companyId: string, env: ShopifyEnvironment) {
        const d = await this.gql.request<any>(companyId, env, LIST_SUBS);
        const map = new Map<string, { id: string; callbackUrl: string | null }>();
        for (const n of d.webhookSubscriptions.nodes) {
            map.set(n.topic, { id: n.id, callbackUrl: n.endpoint?.callbackUrl ?? null });
        }
        return map;
    }

    private throwUserErrors(errors?: Array<{ message: string }>) {
        if (errors?.length) {
            throw new RpcException(new BadRequestException(`Shopify: ${errors.map((e) => e.message).join('; ')}`));
        }
    }
}