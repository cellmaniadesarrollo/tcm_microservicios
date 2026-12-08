import { Logger } from '@nestjs/common';
import { MailAttachment } from '../../types/mail.types';
import { buildRidePdf } from './ride.pdf';
import {
    buildGarantiaPdf,
    getInvoiceCodes,
    requiresGarantia,
    GarantiaExtra,
} from './garantia.pdf';

const logger = new Logger('BillingAttachments');

// El XML puede llegar escapado, tal como viene dentro de <comprobante> en la respuesta del SRI
function unescapeXml(xml: string): string {
    const text = xml.trim();
    if (!text.startsWith('&lt;')) return text;

    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#xD;/gi, '\r')
        .replace(/&amp;/g, '&'); // siempre al final
}

export async function billingAttachments(
    baseName: string,
    xml?: string,
    authorizationNumber?: string,
    warranty?: GarantiaExtra, // NUEVO: solo para facturas
): Promise<MailAttachment[]> {
    if (!xml) return [];

    const cleanXml = unescapeXml(xml);

    const files: MailAttachment[] = [
        { filename: `${baseName}.xml`, content: cleanXml, contentType: 'application/xml' },
    ];

    try {
        const pdf = await buildRidePdf(cleanXml, { authorizationNumber });
        files.push({ filename: `${baseName}.pdf`, content: pdf, contentType: 'application/pdf' });
    } catch (e: any) {
        // El correo sale igual con el XML
        logger.error(`No se pudo generar el PDF de ${baseName}: ${e.message}`);
    }

    // Garantía: solo si alguna línea es "ORIGINAL CELL"
    if (warranty) {
        try {
            const codes = getInvoiceCodes(cleanXml); // vacío si es nota de crédito
            if (requiresGarantia(warranty.qualityByCode, codes)) {
                const garantia = await buildGarantiaPdf(cleanXml, warranty);
                files.push({
                    filename: `Garantia-${baseName}.pdf`,
                    content: garantia,
                    contentType: 'application/pdf',
                });
            }
        } catch (e: any) {
            // El correo sale igual sin la garantía
            logger.error(`No se pudo generar la garantía de ${baseName}: ${e.message}`);
        }
    }

    return files;
}