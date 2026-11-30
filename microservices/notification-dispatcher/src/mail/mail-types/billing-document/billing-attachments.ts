import { Logger } from '@nestjs/common';
import { MailAttachment } from '../../types/mail.types';
import { buildRidePdf } from './ride.pdf';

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

    return files;
}