import PDFDocument = require('pdfkit');
import * as bwipjs from 'bwip-js';
import * as fs from 'fs';
import * as path from 'path';
import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
const list = (v: any): any[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const money = (v: any) => Number(v ?? 0).toFixed(2);

// Diseño
const BLUE = '#2271b3';
const LIGHT = '#e0f0ff';
const ASSETS = path.join(__dirname, 'assets');
const LOGO = path.join(ASSETS, 'logo.png');
const ICON = path.join(ASSETS, 'icono.png');
const CONTACT =
    'Teléfono: 0963343567 | Dirección: Luis Cordero 4-17 y Sucre | Email: teamcellmania@gmail.com';

// Códigos de tarifa IVA del SRI
const IVA: Record<string, string> = {
    '0': '0%', '2': '12%', '3': '14%', '4': '15%', '5': '5%',
    '6': 'No objeto', '7': 'Exento', '8': 'diferenciado', '10': '13%',
};

// Formas de pago del SRI
const PAYMENTS: Record<string, string> = {
    '01': 'Sin utilización del sistema financiero',
    '15': 'Compensación de deudas',
    '16': 'Tarjeta de débito',
    '17': 'Dinero electrónico',
    '18': 'Tarjeta prepago',
    '19': 'Tarjeta de crédito',
    '20': 'Otros con utilización del sistema financiero',
    '21': 'Endoso de títulos',
};

export interface RideExtra {
    authorizationNumber?: string;
    authorizedAt?: string | Date;
}

interface Kv {
    label: string;
    value: string;
}

const kv = (label: string, value: any): Kv | null =>
    value == null || value === '' ? null : { label: label ? `${label}: ` : '', value: String(value) };
const compact = (items: (Kv | null)[]): Kv[] => items.filter((i): i is Kv => i !== null);

function fmtDateTime(v?: string | Date): string | null {
    if (!v) return null;
    const d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    return d.toLocaleString('sv-SE', { timeZone: 'America/Guayaquil' });
}

// Busca <factura> o <notaCredito>, aunque venga envuelta en la autorización del SRI
export function findDocument(node: any, depth = 0): any {
    if (node == null || depth > 8) return null;

    if (typeof node === 'string') {
        const text = node.trim();
        if (text.startsWith('<')) return findDocument(parser.parse(text), depth + 1);
        return null;
    }

    if (typeof node !== 'object') return null;
    if (node.factura || node.notaCredito) return node;

    for (const child of Object.values(node)) {
        const found = findDocument(child, depth + 1);
        if (found) return found;
    }
    return null;
}

export async function buildRidePdf(xml: string, extra: RideExtra = {}): Promise<Buffer> {
    const parsed = findDocument(xml);
    if (!parsed) {
        throw new Error(`XML no reconocido, empieza con: ${String(xml).slice(0, 80)}`);
    }

    const root = parsed.factura ?? parsed.notaCredito;
    const isNC = !!parsed.notaCredito;
    const t = root.infoTributaria;
    const info = isNC ? root.infoNotaCredito : root.infoFactura;
    const number = `${t.estab}-${t.ptoEmi}-${t.secuencial}`;
    const brand = String(t.nombreComercial ?? t.razonSocial).toUpperCase();
    const authNumber = extra.authorizationNumber;
    const authorizedAt = fmtDateTime(extra.authorizedAt);

    const barcode = await bwipjs.toBuffer({
        bcid: 'code128', text: t.claveAcceso, scale: 3, height: 10, includetext: false,
    });

    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (c: Buffer) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    const L = 40;
    const R = 555;
    const W = 515;
    const TOP = 55; // debajo de la barra azul
    const LIMIT = 765; // encima del pie de página
    let y = TOP;

    const ensureSpace = (h: number) => {
        if (y + h > LIMIT) {
            doc.addPage();
            y = TOP;
        }
    };

    // Texto alineado a la derecha en una línea
    const textRight = (s: string, right: number, yy: number) => {
        doc.text(s, right - doc.widthOfString(s), yy, { lineBreak: false });
    };

    // "Etiqueta: valor" pegado al borde derecho, valor en negrita
    const kvRight = (label: string, value: string, right: number, yy: number) => {
        doc.fontSize(9).font('Helvetica');
        const lw = doc.widthOfString(label);
        doc.font('Helvetica-Bold');
        const vw = doc.widthOfString(value);
        const x = right - lw - vw;
        doc.fillColor('#000000').font('Helvetica').text(label, x, yy, { lineBreak: false });
        doc.font('Helvetica-Bold').text(value, x + lw, yy, { lineBreak: false });
    };

    // Caja celeste con título y líneas "etiqueta: valor"
    const PAD = 10;
    const measureBox = (w: number, title: string | null, lines: Kv[]) => {
        let h = PAD * 2 + (title ? 22 : 0);
        doc.font('Helvetica-Bold').fontSize(9);
        for (const l of lines) {
            h += doc.heightOfString(l.label + l.value, { width: w - PAD * 2 }) + 2;
        }
        return h;
    };
    const drawBox = (x: number, yy: number, w: number, h: number, title: string | null, lines: Kv[]) => {
        doc.rect(x, yy, w, h).fill(LIGHT);
        let ty = yy + PAD;
        if (title) {
            doc.font('Helvetica-Bold').fontSize(13).fillColor(BLUE)
                .text(title, x + PAD, ty, { width: w - PAD * 2, lineBreak: false });
            ty += 22;
        }
        for (const l of lines) {
            doc.fontSize(9).fillColor('#000000');
            if (l.label) {
                doc.font('Helvetica').text(l.label, x + PAD, ty, { continued: true, width: w - PAD * 2 });
                doc.font('Helvetica-Bold').text(l.value);
            } else {
                doc.font('Helvetica-Bold').text(l.value, x + PAD, ty, { width: w - PAD * 2 });
            }
            ty = doc.y + 2;
        }
    };

    // ===== Cabecera del contenido: logo a la izquierda, datos a la derecha =====
    let logoBottom: number;
    if (fs.existsSync(LOGO)) {
        doc.image(LOGO, L, y, { fit: [250, 70] });
        logoBottom = y + 70;
    } else {
        doc.font('Helvetica-Bold').fontSize(20).fillColor(BLUE).text(brand, L, y, { lineBreak: false });
        logoBottom = y + 26;
    }

    const titleSize = isNC ? 20 : 30;
    doc.font('Helvetica-Bold').fontSize(titleSize).fillColor(BLUE);
    textRight(isNC ? 'NOTA DE CRÉDITO' : 'FACTURA', R, y);
    let ry = y + titleSize + 8;

    const rightRows: [string, string][] = [
        ['Nº: ', number],
        ['Emisión: ', t.tipoEmision === '1' ? 'NORMAL' : 'POR INDISPONIBILIDAD DEL SISTEMA'],
        ['Ambiente: ', t.ambiente === '2' ? 'PRODUCCIÓN' : 'PRUEBAS'],
    ];
    if (authNumber) rightRows.push(['Estado: ', 'AUTORIZADO']);
    if (authorizedAt) rightRows.push(['Fecha de autorización: ', authorizedAt]);
    for (const [label, value] of rightRows) {
        kvRight(label, value, R, ry);
        ry += 14;
    }
    y = Math.max(logoBottom, ry) + 6;

    // Autorización, clave de acceso y código de barras
    if (authNumber) {
        kvRight('Número de autorización: ', authNumber, R, y);
        y += 14;
    }
    kvRight('Clave de acceso: ', t.claveAcceso, R, y);
    y += 16;
    doc.image(barcode, R - 300, y, { width: 300, height: 35 });
    y += 47;

    // ===== Cajas de cliente y vendedor =====
    const clientLines = compact([
        kv('Fecha de Emisión', info.fechaEmision),
        kv('Razón Social', info.razonSocialComprador),
        kv('RUC/CI/Pasaporte', info.identificacionComprador),
        kv('Dirección', info.direccionComprador),
        ...(isNC
            ? [
                kv('Documento modificado', info.numDocModificado),
                kv('Fecha doc. modificado', info.fechaEmisionDocSustento),
                kv('Motivo', info.motivo),
            ]
            : []),
        ...list(root.infoAdicional?.campoAdicional).map((f: any) => kv(f['@_nombre'], f['#text'])),
    ]);

    const sameAddress = t.dirMatriz === info.dirEstablecimiento;
    const sellerLines = compact([
        kv('Nombre Comercial', t.nombreComercial),
        kv('Razón Social', t.razonSocial),
        kv('RUC', t.ruc),
        ...(sameAddress || !info.dirEstablecimiento
            ? [kv('Dirección', t.dirMatriz)]
            : [kv('Matriz', t.dirMatriz), kv('Sucursal', info.dirEstablecimiento)]),
        kv('Obligado a Llevar Contabilidad', info.obligadoContabilidad),
        kv('', t.contribuyenteRimpe ?? 'Contribuyente Régimen General'),
    ]);

    const colW = 252;
    const boxH = Math.max(
        measureBox(colW, 'Información del Cliente', clientLines),
        measureBox(colW, 'Información del Vendedor', sellerLines),
    );
    ensureSpace(boxH);
    drawBox(L, y, colW, boxH, 'Información del Cliente', clientLines);
    drawBox(L + colW + 11, y, colW, boxH, 'Información del Vendedor', sellerLines);
    y += boxH + 14;

    // ===== Detalle =====
    const cols = [
        { title: 'Código', x: 40, w: 70, align: 'left' },
        { title: 'Descripción', x: 110, w: 195, align: 'left' },
        { title: 'Cantidad', x: 305, w: 50, align: 'right' },
        { title: 'P. unitario', x: 355, w: 65, align: 'right' },
        { title: 'Desc.', x: 420, w: 55, align: 'right' },
        { title: 'Total', x: 475, w: 80, align: 'right' },
    ] as const;

    const tableHeader = () => {
        doc.rect(L, y, W, 20).fill(BLUE);
        doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
        for (const c of cols) {
            doc.text(c.title, c.x + 4, y + 5, { width: c.w - 8, align: c.align });
        }
        y += 20;
    };

    const row = (values: string[]) => {
        doc.font('Helvetica').fontSize(8);
        const h = Math.max(...values.map((v, i) => doc.heightOfString(v, { width: cols[i].w - 8 })));
        const rowH = h + 8;
        if (y + rowH > LIMIT) {
            doc.addPage();
            y = TOP;
            tableHeader();
        }
        doc.font('Helvetica').fontSize(8).fillColor('#000000');
        values.forEach((v, i) =>
            doc.text(v, cols[i].x + 4, y + 4, { width: cols[i].w - 8, align: cols[i].align }));
        doc.moveTo(L, y + rowH).lineTo(R, y + rowH).lineWidth(1).strokeColor(BLUE).stroke();
        y += rowH;
    };

    ensureSpace(60);
    tableHeader();
    for (const d of list(root.detalles?.detalle)) {
        row([
            String(d.codigoPrincipal ?? d.codigoInterno ?? ''),
            String(d.descripcion ?? ''),
            String(Number(d.cantidad)),
            `$${money(d.precioUnitario)}`,
            `$${money(d.descuento)}`,
            `$${money(d.precioTotalSinImpuesto)}`,
        ]);
    }
    y += 12;

    // ===== Totales =====
    const total = (label: string, value: any, bold = false) => {
        ensureSpace(16);
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9).fillColor('#000000');
        doc.text(label, 320, y, { width: 160, align: 'right' });
        doc.text(`$${money(value)}`, 485, y, { width: 70, align: 'right' });
        y += bold ? 17 : 14;
    };

    total('Subtotal', info.totalSinImpuestos);
    if (!isNC && Number(info.totalDescuento) > 0) total('Descuento', info.totalDescuento);
    for (const i of list(info.totalConImpuestos?.totalImpuesto)) {
        if (i.codigo !== '2') {
            total('Otro impuesto', i.valor);
            continue;
        }
        const rate = IVA[i.codigoPorcentaje] ?? '';
        total(`Base IVA ${rate}`, i.baseImponible);
        total(`IVA ${rate}`, i.valor);
    }
    if (Number(info.propina) > 0) total('Propina', info.propina);
    total('Total', isNC ? info.valorModificacion : info.importeTotal, true);
    y += 8;

    // ===== Formas de pago =====
    const payLines = compact(
        list(info.pagos?.pago).map((p: any) =>
            kv(PAYMENTS[p.formaPago] ?? String(p.formaPago), `$${money(p.total)}`)),
    );
    if (payLines.length) {
        const h = measureBox(W, 'Formas de pago', payLines);
        ensureSpace(h);
        drawBox(L, y, W, h, 'Formas de pago', payLines);
        y += h + 10;
    }

    // ===== Barra superior, marca de agua y pie en cada página =====
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const margins = doc.page.margins;
        const oldBottom = margins.bottom;
        margins.bottom = 0; // evita que el pie provoque una página nueva

        // Barra azul
        doc.rect(0, 0, 595, 35).fill(BLUE);
        if (fs.existsSync(ICON)) doc.image(ICON, 20, 7, { width: 20 });
        doc.font('Helvetica-Bold').fontSize(16).fillColor('#ffffff')
            .text(brand, fs.existsSync(ICON) ? 48 : 20, 10, { lineBreak: false });
        doc.font('Helvetica').fontSize(9).fillColor('#ffffff');
        textRight(`Fecha: ${info.fechaEmision}`, 575, 7);
        textRight(`Nº: ${number}  RUC: ${t.ruc}`, 575, 19);

        // Marca de agua
        doc.save();
        doc.opacity(0.1).fillColor(BLUE).font('Helvetica-Bold').fontSize(56);
        doc.rotate(-45, { origin: [297, 421] });
        doc.text(brand, (595 - doc.widthOfString(brand)) / 2, 395, { lineBreak: false });
        doc.restore();

        // Pie
        doc.moveTo(L, 774).lineTo(R, 774).lineWidth(3).strokeColor(BLUE).stroke();
        const center = (s: string, yy: number) =>
            doc.text(s, (595 - doc.widthOfString(s)) / 2, yy, { lineBreak: false });
        doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(10);
        center(brand, 781);
        doc.font('Helvetica').fontSize(8);
        center(CONTACT, 794);
        center(`Página ${i + 1} de ${range.count}`, 806);

        margins.bottom = oldBottom;
    }

    doc.end();
    return done;
}