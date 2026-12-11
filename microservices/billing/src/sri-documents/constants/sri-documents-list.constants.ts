export const DOC_KINDS = ['FACTURA', 'NOTA_CREDITO', 'NOTA_DEBITO', 'RECIBO', 'RETORNO'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export const DOC_KIND_OPTIONS = [
    { value: 'FACTURA', label: 'Facturas' },
    { value: 'NOTA_CREDITO', label: 'Notas de crédito' },
    { value: 'NOTA_DEBITO', label: 'Notas de débito' },
    { value: 'RECIBO', label: 'Recibos' },
    { value: 'RETORNO', label: 'Retornos' },
] as const;

/** Tipo de documento → código SRI. Recibos y retornos no tienen. */
export const SRI_CODE_BY_KIND: Partial<Record<DocKind, string>> = {
    FACTURA: '01', NOTA_CREDITO: '04', NOTA_DEBITO: '05',
};

export const DOC_STATUSES = [
    // SRI
    { value: 'BORRADOR', label: 'Borrador' },
    { value: 'FIRMADO', label: 'Firmado' },
    { value: 'RECIBIDO', label: 'Recibido' },
    { value: 'PPR', label: 'En procesamiento' },
    { value: 'AUT', label: 'Autorizado' },
    { value: 'NAT', label: 'No autorizado' },
    // Recibos
    { value: 'EMITIDO', label: 'Emitido' },
    { value: 'ANULADO', label: 'Anulado' },
] as const;

export const DOC_SOURCES = [
    { value: 'DIRECT', label: 'Venta normal' },
    { value: 'ORDERS', label: 'Órdenes' },
] as const;

/** Clave del DTO → columna de la unión. Lista blanca: nunca se interpola input del usuario. */
export const DOC_SORT_COLUMNS: Record<string, string> = {
    createdAt: 'created_at',
    issueDate: 'issue_date',
    sequence: 'sequence',
    total: 'total',
    buyerName: 'buyer_name',
    statusCode: 'status_code',
};

export const DOC_SORT_OPTIONS = [
    { value: 'createdAt', label: 'Fecha de creación' },
    { value: 'issueDate', label: 'Fecha de emisión' },
    { value: 'sequence', label: 'Número' },
    { value: 'total', label: 'Total' },
    { value: 'buyerName', label: 'Cliente' },
    { value: 'statusCode', label: 'Estado' },
] as const;

export const DOC_SORT_DIRECTIONS = [
    { value: 'DESC', label: 'Descendente' },
    { value: 'ASC', label: 'Ascendente' },
] as const;