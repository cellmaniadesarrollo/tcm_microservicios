import { Injectable } from '@nestjs/common';
import { ShopifyGraphqlService } from '../../shopify-client/services/shopify-graphql.service';
import type { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';

export interface ShopifyMeta {
    locations: { id: string; name: string; fulfillsOnlineOrders: boolean }[];
    publications: { id: string; name: string }[];
    collections: { id: string; title: string }[];
}

const TTL_MS = 5 * 60 * 1000;

// Scopes: read_locations, read_publications, read_products
// Si tu apiVersion rechaza `Publication.name`, usa `catalog { title }`.
const META_QUERY = `
query Meta {
  locations(first: 50) { nodes { id name isActive fulfillsOnlineOrders } }
  publications(first: 50) { nodes { id name } }
  collections(first: 100, query: "collection_type:custom") { nodes { id title } }
}`;

@Injectable()
export class ShopifyMetaService {
    private readonly cache = new Map<string, { at: number; data: ShopifyMeta }>();

    constructor(private readonly gql: ShopifyGraphqlService) { }

    async get(companyId: string, env: ShopifyEnvironment, force = false): Promise<ShopifyMeta> {
        const key = `${companyId}:${env}`;
        const hit = this.cache.get(key);
        if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.data;

        const d = await this.gql.request<any>(companyId, env, META_QUERY);
        const data: ShopifyMeta = {
            locations: d.locations.nodes
                .filter((l: any) => l.isActive)
                .map((l: any) => ({ id: l.id, name: l.name, fulfillsOnlineOrders: !!l.fulfillsOnlineOrders })),
            publications: d.publications.nodes.map((p: any) => ({ id: p.id, name: p.name })),
            collections: d.collections.nodes.map((c: any) => ({ id: c.id, title: c.title })),
        };
        this.cache.set(key, { at: Date.now(), data });
        return data;
    }
}