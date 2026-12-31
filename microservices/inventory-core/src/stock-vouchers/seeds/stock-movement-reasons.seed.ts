

/** Motivos de sistema por empresa. Nombres según el legacy para que el equipo los reconozca. */
import { ReasonOrderLink, VoucherDirection } from '../enums/stock-voucher.enums';

/** Motivos de sistema por empresa. Se conservan los nombres del legacy. */
export const STOCK_MOVEMENT_REASONS_SEED: ReadonlyArray<{
    code: string;
    name: string;
    direction: VoucherDirection;
    orderLink: ReasonOrderLink;
    isReturnable: boolean;
    sortOrder: number;
}> = [
        // ── Salidas (OUT) — existentes ──
        { code: 'REPARACION_DANO', name: 'REPARACION DAÑO', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.REQUIRED, isReturnable: true, sortOrder: 10 },
        { code: 'USO_LAB', name: 'USO LAB', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.FORBIDDEN, isReturnable: true, sortOrder: 20 },
        { code: 'REMANOFACTURAR', name: 'REMANOFACTURAR', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.FORBIDDEN, isReturnable: false, sortOrder: 30 },
        { code: 'RECICLAJE', name: 'RECICLAJE', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.FORBIDDEN, isReturnable: false, sortOrder: 40 },

        // ── Salidas (OUT) — faltantes del legacy ──
        { code: 'GARANTIA', name: 'GARANTIA', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.REQUIRED, isReturnable: true, sortOrder: 50 },
        { code: 'VENTA', name: 'VENTA', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.FORBIDDEN, isReturnable: false, sortOrder: 60 },
        { code: 'REPARACION', name: 'REPARACION', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.REQUIRED, isReturnable: true, sortOrder: 70 },
        { code: 'TRASPASO_POST_ENTREGA', name: 'TRASPASO POST ENTREGA', direction: VoucherDirection.OUT, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 80 },

        // ── Entradas / Retornos (IN) — existente ──
        { code: 'NO_REQUERIDO', name: 'NO REQUERIDO', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 110 },

        // ── Entradas / Retornos (IN) — faltantes del legacy ──
        { code: 'INCOMPATIVILIDAD', name: 'INCOMPATIVILIDAD', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 120 },
        { code: 'DANO_ACCIDENTE', name: 'DAÑO ACCIDENTE', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 130 },
        { code: 'DANADO', name: 'DAÑADO', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 140 },

        // ── Retorno adicional del nuevo módulo (opcional) ──
        { code: 'DEVOLUCION', name: 'DEVOLUCION', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.FORBIDDEN, isReturnable: false, sortOrder: 150 },
        { code: 'TRASPASO_ORDEN', name: 'TRASPASO ENTRE ORDENES', direction: VoucherDirection.IN, orderLink: ReasonOrderLink.REQUIRED, isReturnable: false, sortOrder: 160 },
    ];