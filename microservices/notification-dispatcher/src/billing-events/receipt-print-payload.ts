const PAYMENTS: Record<string, string> = {
    '01': 'SIN UTILIZACION DEL SISTEMA FINANCIERO',
    '15': 'COMPENSACION DE DEUDAS',
    '16': 'TARJETA DE DEBITO',
    '17': 'DINERO ELECTRONICO',
    '18': 'TARJETA PREPAGO',
    '19': 'TARJETA DE CREDITO',
    '20': 'OTROS CON UTILIZACION DEL SISTEMA FINANCIERO',
    '21': 'ENDOSO DE TITULOS',
};

type OpenBoxItem = { description: string; total: number; condition?: string };

/** Evento billing.receipt.created / billing.document.print -> cuerpo de POST /api/print (tipo RECIBO). */
export function buildReceiptPrintPayload(d: any) {
    const openBox: OpenBoxItem[] = Array.isArray(d.openBoxItems) ? d.openBoxItems : [];
    const format = ['FULL', 'MINIMAL', 'WARRANTY'].includes(d.format) ? d.format : 'FULL';
    const withWarranty = openBox.length > 0 && format !== 'MINIMAL';
    const hasCell = openBox.some((i) => i.condition === 'ORIGINAL_CELL');
    const hasBox = openBox.some((i) => i.condition !== 'ORIGINAL_CELL');

    return {
        tipo_documento: 'RECIBO',
        formato: format,
        numero_factura: String(d.number),
        fecha_emision: String(d.issueDate),
        cliente_nombre: d.buyerName || 'CONSUMIDOR FINAL',
        cliente_identificacion: d.buyerIdNumber || '9999999999999',
        forma_pago: PAYMENTS[d.paymentMethod] ?? 'SIN UTILIZACION DEL SISTEMA FINANCIERO',
        items: (d.lines ?? []).map((l: any) => ({
            cantidad: Number(l.quantity),
            descripcion: String(l.description ?? ''),
            sku: l.mainCode ? String(l.mainCode) : null,
            precio_unitario: Number(l.unitPrice),
            total: Number(l.lineTotal),
        })),
        subtotal: Number(d.subtotal),
        iva: 0,
        total: Number(d.total),
        garantia: withWarranty
            ? {
                tipo: hasCell && hasBox ? 'MIXED' : hasCell ? 'ORIGINAL_CELL' : 'OPEN_BOX',
                items: openBox.map((i) => ({
                    descripcion: String(i.description ?? ''),
                    total: Number(i.total),
                    condicion: i.condition ?? 'OPEN_BOX',
                })),
                numero: String(d.number),
                fecha: String(d.issueDate),
                cliente_nombre: d.buyerName || 'CONSUMIDOR FINAL',
                cliente_identificacion: d.buyerIdNumber || null,
                vendedor_nombre: d.createdByName ?? null,
                vendedor_identificacion: null,
            }
            : null,
    };
}