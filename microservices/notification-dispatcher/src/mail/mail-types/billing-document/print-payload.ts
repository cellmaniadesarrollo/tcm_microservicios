import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
const list = (v: any): any[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const num = (v: any) => Number(v ?? 0);

const norm = (s?: string | null) => (s ?? '').trim().toUpperCase().replace(/[\s_-]+/g, ' ');

// Calidad del producto -> condición de garantía.
// ORIGINAL (accesorios) NO está aquí: no genera garantía.
const WARRANTY: Record<string, string> = {
    'OPEN BOX': 'OPEN_BOX',
    'ORIGINAL OPEN BOX': 'ORIGINAL_OPEN_BOX',
    'ORIGINAL CELL': 'ORIGINAL_CELL',
};

const IVA: Record<string, string> = {
    '0': '0%', '2': '12%', '3': '14%', '4': '15%', '5': '5%',
    '6': 'No objeto', '7': 'Exento', '8': 'diferenciado', '10': '13%',
};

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

// Tolera XML escapado (&lt;factura...), como el de las facturas ya guardadas
function decode(xml: string): string {
    const text = xml.trim();
    if (!text.startsWith('&lt;')) return text;
    return text
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

function fmtDateTime(v?: string | Date): string {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d.getTime()) ? String(v) : d.toLocaleString('sv-SE', { timeZone: 'America/Guayaquil' });
}

export interface PrintExtra {
    qualityByCode?: Record<string, string>;
    sellerName?: string;
    sellerIdentification?: string;
}

/** Convierte la factura autorizada al cuerpo que espera POST /api/print del servidor de impresión. */
export function buildPrintPayload(
    xml: string,
    authorizedAt?: string | Date,
    format: 'FULL' | 'MINIMAL' | 'WARRANTY' = 'FULL',
    extra?: PrintExtra,
) {
    const parsed = parser.parse(decode(xml));
    const root = parsed.factura;
    if (!root) throw new Error('Solo se imprimen facturas (el XML no es <factura>)');

    const t = root.infoTributaria;
    const info = root.infoFactura;

    const impuestosIva = list(info.totalConImpuestos?.totalImpuesto).filter((i: any) => i.codigo === '2');
    const iva = impuestosIva.reduce((s: number, i: any) => s + num(i.valor), 0);
    const ivaRate = impuestosIva.find((i: any) => num(i.valor) > 0) ?? impuestosIva[0];
    const pago = list(info.pagos?.pago)[0];

    const items = list(root.detalles?.detalle).map((d: any) => ({
        cantidad: num(d.cantidad),
        descripcion: String(d.descripcion ?? ''),
        sku: d.codigoPrincipal ? String(d.codigoPrincipal) : null,
        precio_unitario: num(d.precioUnitario),
        total: num(d.precioTotalSinImpuesto),
    }));

    const warrantyItems = items.flatMap((i) => {
        const c = i.sku ? WARRANTY[norm(extra?.qualityByCode?.[i.sku])] : undefined;
        return c ? [{ descripcion: i.descripcion, total: i.total, condicion: c }] : [];
    });
    const hasCell = warrantyItems.some((w) => w.condicion === 'ORIGINAL_CELL');
    const hasBox = warrantyItems.some((w) => w.condicion !== 'ORIGINAL_CELL');
    const numero = `${t.estab}-${t.ptoEmi}-${t.secuencial}`;

    return {
        tipo_documento: 'FACTURA',
        formato: format,
        numero_factura: numero,
        fecha_emision: info.fechaEmision,
        ruc_emisor: t.ruc,
        nombre_comercial: t.nombreComercial ?? t.razonSocial,
        razon_social_emisor: t.razonSocial,
        direccion: t.dirMatriz,
        obligado_contabilidad: info.obligadoContabilidad ?? 'NO',
        regimen: t.contribuyenteRimpe ?? 'Contribuyente Régimen General',
        emision: t.tipoEmision === '1' ? 'NORMAL' : 'POR INDISPONIBILIDAD DEL SISTEMA',
        ambiente: t.ambiente === '2' ? 'PRODUCCION' : 'PRUEBAS',
        estado: 'AUTORIZADO',
        fecha_autorizacion: fmtDateTime(authorizedAt),
        clave_acceso: t.claveAcceso,
        cliente_nombre: info.razonSocialComprador,
        cliente_identificacion: info.identificacionComprador,
        items,
        subtotal: num(info.totalSinImpuestos),
        iva,
        iva_porcentaje: IVA[ivaRate?.codigoPorcentaje] ?? '',
        total: num(info.importeTotal),
        forma_pago: PAYMENTS[pago?.formaPago] ?? 'SIN UTILIZACION DEL SISTEMA FINANCIERO',
        garantia: warrantyItems.length && format !== 'MINIMAL'
            ? {
                tipo: hasCell && hasBox ? 'MIXED' : hasCell ? 'ORIGINAL_CELL' : 'OPEN_BOX',
                items: warrantyItems,
                numero,
                fecha: info.fechaEmision,
                cliente_nombre: info.razonSocialComprador,
                cliente_identificacion: info.identificacionComprador ?? null,
                vendedor_nombre: extra?.sellerName ?? null,
                vendedor_identificacion: extra?.sellerIdentification ?? null,
            }
            : null,
    };
}