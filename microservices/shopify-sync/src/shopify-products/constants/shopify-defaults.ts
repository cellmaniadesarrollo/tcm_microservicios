import { BadRequestException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';

function defaultChannels(): string[] {
    const names = (process.env.SHOPIFY_CHANNELS ?? '').split(',').map((n) => n.trim()).filter(Boolean);
    if (!names.length) throw new Error('Falta SHOPIFY_CHANNELS en el .env');
    return names;
}
const DEFAULT_LOCATION = 'Shop location';

const same = (a?: string, b?: string) => a?.trim().toLowerCase() === b?.trim().toLowerCase();
const fail = (message: string) => new RpcException(new BadRequestException(message));

/** IDs de los canales predeterminados que existen en la tienda (para el formulario) */
export function findDefaultPublicationIds(publications: any[]): string[] {
    return publications
        .filter((p) => defaultChannels().some((name) => same(p.name, name)))
        .map((p) => p.id);
}

/** Igual, pero exige que estén todos (para publicar sin formulario) */
export function requireDefaultPublicationIds(publications: any[]): string[] {
    const ids = findDefaultPublicationIds(publications);
    if (ids.length !== defaultChannels().length) {
        throw fail(`Faltan canales en Shopify. Se esperan: ${defaultChannels().join(' y ')}`);
    }
    return ids;
}

/** "Shop location"; si no existe, la única que atiende pedidos online */
export function findDefaultLocationId(locations: any[]): string | null {
    const named = locations.find((l) => same(l.name, DEFAULT_LOCATION));
    if (named) return named.id;
    const online = locations.filter((l) => l.fulfillsOnlineOrders);
    return online.length === 1 ? online[0].id : null;
}

export function requireDefaultLocationId(locations: any[]): string {
    const id = findDefaultLocationId(locations);
    if (!id) throw fail('No se pudo determinar la ubicación de inventario en Shopify');
    return id;
}