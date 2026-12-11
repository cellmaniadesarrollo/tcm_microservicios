import { BadRequestException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';

export interface SpecInput {
    specDefinitionId: string;
    value: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (m: string) => new RpcException(new BadRequestException(m));

/** Valida y normaliza `specs`. Un valor vacío pasa a null. Falla si hay definiciones repetidas. */
export function normalizeSpecs(raw: unknown): SpecInput[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw bad('Las especificaciones deben ser una lista');

    const seen = new Set<string>();
    return raw.map((s: any) => {
        const id = String(s?.specDefinitionId ?? '');
        if (!UUID_RE.test(id)) throw bad('Alguna especificación no es válida');
        if (seen.has(id)) throw bad('Una especificación está repetida');
        seen.add(id);

        const value = s?.value === undefined || s?.value === null ? null : String(s.value).trim();
        if (value !== null && value.length > 100) throw bad('El valor de una especificación es demasiado largo (máx. 100)');
        return { specDefinitionId: id, value: value || null };
    });
}