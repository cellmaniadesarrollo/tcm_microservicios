import { CompanyBrand, MailType } from '../../types/mail.types';
import { esc, money, renderBillingDocument } from '../billing-document/billing-document.layout';
import { billingAttachments } from '../billing-document/billing-attachments';

export interface CreditNoteAuthorizedPayload {
    number: string;
    accessKey: string;
    authorizationNumber?: string;
    issueDate?: string;
    buyerName?: string;
    total?: number | string;
    xml?: string;
    reason?: string;
    modified?: {
        number?: string;
        issueDate?: string;
        [k: string]: any;
    };
}

export const creditNoteAuthorizedMail: MailType<CreditNoteAuthorizedPayload> = {
    key: 'CREDIT_NOTE_AUTHORIZED',
    label: 'Nota de crédito electrónica autorizada',
    purpose: 'BILLING',

    async build(p: CreditNoteAuthorizedPayload, brand: CompanyBrand) {
        const buyer = p.buyerName?.trim() || 'cliente';
        const company = brand.name;

        const rows: Array<[string, string]> = [
            ['Nota de crédito N.º', p.number],
            ...(p.modified?.number ? [['Factura modificada', p.modified.number] as [string, string]] : []),
            ...(p.reason ? [['Motivo', p.reason] as [string, string]] : []),
            ...(p.issueDate ? [['Fecha de emisión', p.issueDate] as [string, string]] : []),
            ...(p.total != null ? [['Valor', money(p.total)] as [string, string]] : []),
            ['Clave de acceso', p.accessKey],
            ...(p.authorizationNumber ? [['N.º de autorización', p.authorizationNumber] as [string, string]] : []),
        ];

        const attachments = await billingAttachments(
            `nota-credito-${p.accessKey}`,
            p.xml,
            p.authorizationNumber,
        );

        const hasPdf = attachments.some((a) => a.contentType === 'application/pdf');
        const note = hasPdf
            ? 'Adjuntamos el PDF y el XML de tu comprobante.'
            : p.xml ? 'Adjuntamos el archivo XML de tu comprobante.' : undefined;

        return {
            subject: `Nota de crédito ${p.number} - ${company}`,
            text: [
                `Hola, ${buyer}.`,
                `${company} te envía su nota de crédito electrónica ${p.number}, ya autorizada por el SRI.`,
                ...rows.map(([l, v]) => `${l}: ${v}`),
                note ?? '',
            ].filter(Boolean).join('\n'),
            html: renderBillingDocument({
                brand,
                badge: 'Nota de crédito electrónica',
                heading: `Nota de crédito ${p.number}`,
                buyerName: buyer,
                intro: `<strong>${esc(company)}</strong> te envía su nota de crédito electrónica, ya autorizada por el SRI.`,
                rows,
                note,
            }),
            attachments,
        };
    },
};