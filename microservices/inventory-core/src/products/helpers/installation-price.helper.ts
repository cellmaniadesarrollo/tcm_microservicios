import { BadRequestException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';

const MAX_PRICE = 9_999_999_999.99;

/** null o vacío = sin precio de instalación. */
export function normalizeInstallationPrice(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;

    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE || Math.abs(n * 100 - Math.round(n * 100)) > 1e-4) {
        throw new RpcException(
            new BadRequestException('El precio de instalación debe ser un número positivo con máximo 2 decimales'),
        );
    }
    return n.toFixed(2);
}