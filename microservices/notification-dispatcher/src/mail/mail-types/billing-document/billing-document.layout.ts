import { CompanyBrand } from '../../types/mail.types';

export const esc = (s: unknown) =>
    String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

export const money = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? `$${n.toFixed(2)}` : String(v ?? '-');
};

export interface BillingLayoutParams {
    brand: CompanyBrand;
    badge: string;          // "Factura electrónica" / "Nota de crédito electrónica"
    heading: string;        // Título dentro de la tarjeta
    buyerName: string;
    intro: string;          // Texto ya escapado
    rows: Array<[label: string, value: string]>;  // valores sin escapar
    note?: string;          // Texto ya escapado
}

export function renderBillingDocument(p: BillingLayoutParams): string {
    const company = esc(p.brand.name);
    const rows = p.rows
        .map(([label, value]) => `
                <tr>
                  <td style="padding:8px 0;font-size:13px;color:#6b7280;width:42%;vertical-align:top;">${esc(label)}</td>
                  <td style="padding:8px 0;font-size:13px;color:#111827;font-weight:600;word-break:break-all;">${esc(value)}</td>
                </tr>`)
        .join('');

    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(p.badge)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f4f6;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,0.08);">

          <tr>
            <td align="center" bgcolor="#111827" style="background-color:#111827;padding:26px 24px;">
              <div style="font-size:14px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#93c5fd;margin-bottom:8px;">${company}</div>
              <div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#fbbf24;">${esc(p.badge)}</div>
            </td>
          </tr>

          <tr>
            <td style="padding:28px 28px 8px;background-color:#ffffff;">
              <p style="margin:0 0 14px;font-size:16px;line-height:1.6;color:#374151;">
                Hola, <strong>${esc(p.buyerName)}</strong>
              </p>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">${p.intro}</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f9fafb" style="background-color:#f9fafb;border-radius:10px;margin-bottom:18px;">
                <tr>
                  <td style="padding:16px 18px;">
                    <div style="font-size:15px;font-weight:800;color:#111827;margin-bottom:6px;">${esc(p.heading)}</div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${rows}
                    </table>
                  </td>
                </tr>
              </table>
              ${p.note ? `<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#4b5563;">${p.note}</p>` : ''}
            </td>
          </tr>

          <tr>
            <td align="center" bgcolor="#fafafa" style="padding:16px 28px 24px;border-top:1px solid #e5e7eb;background-color:#fafafa;">
              <p style="margin:0;font-size:12px;color:#6b7280;">Enviado por ${company}. Gracias por tu preferencia.</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}