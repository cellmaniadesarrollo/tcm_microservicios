import { createHash } from 'crypto';

export interface IdentityInput {
    productNameId: string;
    productTypeId: string;
    colorId?: string | null;
    qualityId?: string | null;
    conditionId: string;
    modelIds: number[];
    specs: { specDefinitionId: string; value: string | null }[];
}

const norm = (v: string | null | undefined) =>
    (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Misma entrada => misma clave. El orden de modelos y specs no importa. */
export function buildIdentityKey(i: IdentityInput): string {
    const models = [...new Set(i.modelIds)].sort((a, b) => a - b).join(',');
    const specs = i.specs
        .map((s) => `${s.specDefinitionId}=${norm(s.value)}`)
        .sort()
        .join('|');

    const raw = [
        i.productNameId, i.productTypeId,
        i.colorId ?? '-', i.qualityId ?? '-', i.conditionId,
        `m:${models}`, `s:${specs}`,
    ].join(';');

    return createHash('sha256').update(raw).digest('hex');
}