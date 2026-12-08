// notification-dispatcher/src/mail/mail-types/billing-document/garantia.pdf.ts
import PDFDocument = require('pdfkit');
import * as fs from 'fs';
import * as path from 'path';
import { findDocument } from './ride.pdf';

const BLUE = '#2271b3';
const ASSETS = path.join(__dirname, 'assets');
const LOGO = path.join(ASSETS, 'logo.png');
const ICON = path.join(ASSETS, 'icono.png');
const BANNER = path.join(ASSETS, 'compraInteligente.png');

const WARRANTY_QUALITIES = ['ORIGINAL', 'ORIGINAL CELL'];
const money = (v: any) => Number(v ?? 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const list = (v: any): any[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

export interface GarantiaExtra {
    /** codigoPrincipal del producto -> calidad (ej. "ORIGINAL CELL") */
    qualityByCode: Record<string, string>;
    sellerName?: string;
    sellerIdentification?: string;
}

/** true si alguna línea es ORIGINAL CELL */
export function requiresGarantia(qualityByCode: Record<string, string>, xmlCodes: string[]): boolean {
    return xmlCodes.some((c) => qualityByCode[c] === 'ORIGINAL CELL');
}

/** Códigos de producto de las líneas de la factura (para decidir antes de generar) */
export function getInvoiceCodes(xml: string): string[] {
    const parsed = findDocument(xml);
    const root = parsed?.factura;
    if (!root) return [];
    return list(root.detalles?.detalle).map((d: any) => String(d.codigoPrincipal ?? d.codigoInterno ?? ''));
}

export async function buildGarantiaPdf(xml: string, extra: GarantiaExtra): Promise<Buffer> {
    const parsed = findDocument(xml);
    if (!parsed?.factura) throw new Error('Garantía: el XML no es una factura');

    const root = parsed.factura;
    const t = root.infoTributaria;
    const info = root.infoFactura;
    const number = `${t.estab}-${t.ptoEmi}-${t.secuencial}`;
    const brand = String(t.nombreComercial ?? t.razonSocial).toUpperCase();

    const lines = list(root.detalles?.detalle).map((d: any) => ({
        code: String(d.codigoPrincipal ?? d.codigoInterno ?? ''),
        description: String(d.descripcion ?? 'Producto Original'),
        total: Number(d.precioTotalSinImpuesto ?? 0),
    }));

    const productos = lines
        .map((l) => ({ ...l, quality: extra.qualityByCode[l.code] }))
        .filter((l) => l.quality && WARRANTY_QUALITIES.includes(l.quality));

    const tieneOriginalCell = productos.some((p) => p.quality === 'ORIGINAL CELL');

    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (c: Buffer) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    const L = 40;
    const W = 515;
    const TOP = 55;   // debajo de la barra azul
    const LIMIT = 760;

    // Cada página nueva arranca debajo de la barra azul
    doc.on('pageAdded', () => { doc.y = TOP; });
    doc.y = TOP;

    const ensure = (h: number) => {
        if (doc.y + h > LIMIT) doc.addPage();
    };

    const subheader = (s: string) => {
        ensure(40);
        doc.moveDown(0.6);
        doc.font('Helvetica-Bold').fontSize(12).fillColor(BLUE).text(s, L, doc.y, { width: W, underline: true });
        doc.moveDown(0.3);
        doc.fillColor('#000000');
    };

    const paragraph = (s: string) => {
        ensure(30);
        doc.font('Helvetica').fontSize(10).fillColor('#000000').text(s, L, doc.y, { width: W, align: 'left' });
        doc.moveDown(0.3);
    };

    const bullets = (items: (string | [string, string])[], ordered = false) => {
        items.forEach((it, i) => {
            ensure(28);
            const marker = ordered ? `${i + 1}. ` : '•  ';
            doc.font('Helvetica').fontSize(10).fillColor('#000000');
            const y = doc.y;
            doc.text(marker, L + 8, y, { width: 20, lineBreak: false });
            if (Array.isArray(it)) {
                doc.font('Helvetica-Bold').text(it[0], L + 28, y, { width: W - 28, continued: true });
                doc.font('Helvetica').text(it[1]);
            } else {
                doc.text(it, L + 28, y, { width: W - 28 });
            }
            doc.moveDown(0.2);
        });
        doc.moveDown(0.3);
    };

    const kvLine = (label: string, value: string) => {
        doc.font('Helvetica-Bold').fontSize(10).text(label, { continued: true });
        doc.font('Helvetica').text(value);
    };

    // ===== Logo y título =====
    if (fs.existsSync(LOGO)) {
        doc.image(LOGO, (595 - 220) / 2, doc.y, { fit: [220, 70] });
        doc.y += 80;
    }
    doc.font('Helvetica-Bold').fontSize(16).fillColor(BLUE)
        .text(`CERTIFICADO DE GARANTÍA - ${brand}`, L, doc.y, { width: W, align: 'center' });
    doc.moveDown(1);

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000').text('Estimado/a cliente,', L, doc.y, { width: W });
    doc.moveDown(0.4);
    paragraph(
        'Gracias por confiar en TeamCellMania. Te confirmamos que tu producto cuenta con garantía oficial, ' +
        'y aquí te detallamos las condiciones de cobertura:',
    );

    subheader('GARANTÍA ESTÁNDAR');
    bullets([
        tieneOriginalCell
            ? ['Celulares Nuevos: ', 'Cobertura por 12 meses a partir de la fecha de compra.']
            : ['Productos Originales (accesorios): ', 'Cobertura por 6 meses a partir de la fecha de compra.'],
    ]);

    subheader('COBERTURA DE LA GARANTÍA');
    paragraph(
        'La garantía cubre defectos de fábrica o fallas técnicas que afecten el funcionamiento normal del ' +
        'producto bajo condiciones de uso adecuado. Esto incluye:',
    );
    bullets([
        'Falla de componentes internos o del sistema.',
        'Problemas de pantalla o táctil sin impacto externo.',
        'Batería defectuosa desde origen (solo en celulares nuevos).',
        'Fallas en cargadores, cables o accesorios originales sin daños físicos.',
    ]);

    subheader('EXCLUSIONES (LO QUE NO CUBRE LA GARANTÍA)');
    bullets([
        'Daños físicos: golpes, pantallas rotas, carcasa rajada, etc.',
        'Humedad o líquidos.',
        'Manipulación por terceros o técnicos no autorizados.',
        'Uso de accesorios genéricos o no compatibles.',
        'Alteración del software o desbloqueo no autorizado.',
        'Productos con el IMEI o número de serie alterado o ilegible.',
    ]);

    subheader('¿CÓMO SOLICITAR SOPORTE POR GARANTÍA?');
    bullets([
        'Escríbenos a 0983775790.',
        'Incluye el número de factura, fecha de compra y descripción del problema.',
        'Adjunta fotos o video si es posible.',
        'Nuestro equipo evaluará el caso y te indicará si aplica la garantía, junto con los pasos a seguir.',
    ], true);

    subheader('IMPORTANTE');
    bullets([
        'Guarda tu factura o comprobante de compra. Es necesario para validar la garantía.',
        'Todos los productos vendidos por TeamCellMania son nuevos y 100% originales.',
        'Contamos con un equipo de soporte para brindarte solución rápida y efectiva.',
    ]);

    // ===== Información del producto =====
    subheader('INFORMACIÓN DEL PRODUCTO');
    productos.forEach((p, i) => {
        ensure(30);
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000')
            .text(`Producto ${productos.length > 1 ? i + 1 : ''}: `, L, doc.y, { continued: true, width: W });
        doc.font('Helvetica').text(`${p.description} (${p.quality}) - `, { continued: true });
        doc.font('Helvetica-Bold').text(`$${money(p.total)}`);
        doc.moveDown(0.2);
    });
    doc.moveDown(0.5);

    ensure(120);
    kvLine('Factura No: ', number);
    kvLine('Fecha de compra: ', String(info.fechaEmision ?? 'N/A'));
    kvLine('Cliente: ', String(info.razonSocialComprador ?? 'N/A'));
    kvLine('Cédula: ', String(info.identificacionComprador ?? 'N/A'));
    doc.moveDown(0.8);

    paragraph('Gracias nuevamente por tu compra. Estamos a tu disposición para cualquier consulta o acompañamiento postventa.');

    // ===== Firmas =====
    ensure(150);
    doc.moveDown(1);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#000000')
        .text('FIRMA ACEPTANDO LAS CONDICIONES DE GARANTÍA', L, doc.y, { width: W, align: 'center' });
    doc.moveDown(1.2);

    const sigY = doc.y;
    const half = W / 2;
    const clientId = String(info.identificacionComprador ?? '___________________');
    const sellerId = extra.sellerIdentification || '___________________';

    doc.font('Helvetica-Bold').fontSize(10).text('Identificación Cliente:', L, sigY, { width: half, align: 'center' });
    doc.font('Helvetica').text(clientId, L, sigY + 14, { width: half, align: 'center' });
    doc.font('Helvetica-Bold').text('Identificación Vendedor:', L + half, sigY, { width: half, align: 'center' });
    doc.font('Helvetica').text(sellerId, L + half, sigY + 14, { width: half, align: 'center' });

    const lineY = sigY + 60;
    doc.moveTo(L + 40, lineY).lineTo(L + half - 40, lineY).lineWidth(0.8).strokeColor('#000000').stroke();
    doc.moveTo(L + half + 40, lineY).lineTo(L + W - 40, lineY).stroke();
    doc.font('Helvetica').fontSize(10).fillColor('#000000');
    doc.text('Firma Cliente', L, lineY + 5, { width: half, align: 'center' });
    doc.text(`Firma Vendedor: ${extra.sellerName || 'N/A'}`, L + half, lineY + 5, { width: half, align: 'center' });
    doc.y = lineY + 30;

    // ===== Banner "compra inteligente" =====
    if (fs.existsSync(BANNER)) {
        ensure(160);
        doc.image(BANNER, L, doc.y + 10, { fit: [W, 150], align: 'center' });
    }

    // ===== Barra azul, marca de agua y pie en cada página =====
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const margins = doc.page.margins;
        const oldBottom = margins.bottom;
        margins.bottom = 0;

        doc.rect(0, 0, 595, 35).fill(BLUE);
        if (fs.existsSync(ICON)) doc.image(ICON, 20, 7, { width: 20 });
        doc.font('Helvetica-Bold').fontSize(16).fillColor('#ffffff')
            .text(brand, fs.existsSync(ICON) ? 48 : 20, 10, { lineBreak: false });
        doc.font('Helvetica').fontSize(9);
        const right = (s: string, yy: number) =>
            doc.text(s, 575 - doc.widthOfString(s), yy, { lineBreak: false });
        right(`Garantía - Factura Nº: ${number}`, 13);

        doc.save();
        doc.opacity(0.1).fillColor(BLUE).font('Helvetica-Bold').fontSize(56);
        doc.rotate(-45, { origin: [297, 421] });
        doc.text(brand, (595 - doc.widthOfString(brand)) / 2, 395, { lineBreak: false });
        doc.restore();

        doc.moveTo(L, 774).lineTo(555, 774).lineWidth(3).strokeColor(BLUE).stroke();
        const center = (s: string, yy: number) =>
            doc.text(s, (595 - doc.widthOfString(s)) / 2, yy, { lineBreak: false });
        doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(10);
        center(brand, 781);
        doc.font('Helvetica').fontSize(8);
        center('Tel: 07-2243506 | Azogues, Luis Cordero 4-17 y Sucre', 794);
        center(`Página ${i + 1} de ${range.count}`, 806);

        margins.bottom = oldBottom;
    }

    doc.end();
    return done;
}