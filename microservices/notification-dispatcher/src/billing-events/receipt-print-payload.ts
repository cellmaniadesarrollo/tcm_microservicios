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

/** Evento billing.receipt.created -> cuerpo de POST /api/print (tipo RECIBO). */
export function buildReceiptPrintPayload(d: any) {
    const openBox: Array<{ description: string; total: number }> = Array.isArray(d.openBoxItems)
        ? d.openBoxItems
        : [];

    return {
        tipo_documento: 'RECIBO',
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

        // NUEVO: garantía OPEN BOX (null si no hay productos OPEN BOX)
        garantia: openBox.length
            ? {
                tipo: 'OPEN_BOX',
                items: openBox.map((i) => ({
                    descripcion: String(i.description ?? ''),
                    total: Number(i.total),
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