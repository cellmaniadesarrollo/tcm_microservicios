import { CompanyBrand, MailType } from '../../types/mail.types';
import { esc, money, renderBillingDocument } from '../billing-document/billing-document.layout';
import { billingAttachments } from '../billing-document/billing-attachments';

export interface InvoiceAuthorizedPayload {
    number: string;
    accessKey: string;
    authorizationNumber?: string;
    issueDate?: string;
    buyerName?: string;
    total?: number | string;
    xml?: string;
    qualityByCode?: Record<string, string>;
    sellerName?: string;
    sellerIdentification?: string;
}

export const invoiceAuthorizedMail: MailType<InvoiceAuthorizedPayload> = {
    key: 'INVOICE_AUTHORIZED',
    label: 'Factura electrónica autorizada',
    purpose: 'BILLING',

    async build(p: InvoiceAuthorizedPayload, brand: CompanyBrand) {
        const buyer = p.buyerName?.trim() || 'cliente';
        const company = brand.name;

        const rows: Array<[string, string]> = [
            ['Factura N.º', p.number],
            ...(p.issueDate ? [['Fecha de emisión', p.issueDate] as [string, string]] : []),
            ...(p.total != null ? [['Total', money(p.total)] as [string, string]] : []),
            ['Clave de acceso', p.accessKey],
            ...(p.authorizationNumber ? [['N.º de autorización', p.authorizationNumber] as [string, string]] : []),
        ];

        const attachments = await billingAttachments(
            `factura-${p.accessKey}`,
            p.xml,
            p.authorizationNumber,
            p.qualityByCode
                ? {
                    qualityByCode: p.qualityByCode,
                    sellerName: p.sellerName,
                    sellerIdentification: p.sellerIdentification,
                }
                : undefined,
        );

        const hasPdf = attachments.some((a) => a.contentType === 'application/pdf');
        const hasGarantia = attachments.some((a) => a.filename.startsWith('Garantia-'));
        const note = hasPdf
            ? hasGarantia
                ? 'Adjuntamos el PDF, el XML de tu comprobante y tu certificado de garantía.'
                : 'Adjuntamos el PDF y el XML de tu comprobante.'
            : p.xml ? 'Adjuntamos el archivo XML de tu comprobante.' : undefined;

        return {
            subject: `Factura electrónica ${p.number} - ${company}`,
            text: [
                `Hola, ${buyer}.`,
                `${company} te envía su factura electrónica ${p.number}, ya autorizada por el SRI.`,
                ...rows.map(([l, v]) => `${l}: ${v}`),
                note ?? '',
            ].filter(Boolean).join('\n'),
            html: renderBillingDocument({
                brand,
                badge: 'Factura electrónica',
                heading: `Factura ${p.number}`,
                buyerName: buyer,
                intro: `<strong>${esc(company)}</strong> te envía su factura electrónica, ya autorizada por el SRI.`,
                rows,
                note,
            }),
            attachments,
        };
    },
};