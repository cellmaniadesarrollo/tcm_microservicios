import { CompanyBrand, MailType } from '../../types/mail.types';

export interface ReferralWelcomePayload {
  firstName: string;
  code: string;
  shareLink?: string | null;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const referralWelcomeMail: MailType<ReferralWelcomePayload> = {
  key: 'REFERRAL_WELCOME',
  label: 'Bienvenida al programa de referidos',
  purpose: 'NOTIFICATIONS',

  build({ firstName, code, shareLink }: ReferralWelcomePayload, brand: CompanyBrand) {
    const name = esc(firstName);
    const company = esc(brand.name);
    const safeCode = esc(code);
    const link = shareLink ? esc(shareLink) : '';
    const logo = 'https://teamcellmania-public.s3.us-east-1.amazonaws.com/eventologos/logo-teamcellmania.png';

    return {
      subject: `¡${firstName}, tu código de referido de ${brand.name} 🎁`,
      text: [
        `¡Hola, ${firstName}!`,
        `Gracias por tu compra en ${brand.name}. Ya eres parte de nuestro programa de referidos.`,
        `Tu código: ${code}`,
        shareLink ? `Compártelo con este enlace: ${shareLink}` : '',
      ].filter(Boolean).join('\n\n'),
      html: `
<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f4f6;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#ffffff;border-radius:16px;overflow:hidden;">
        <tr>
          <td align="center" bgcolor="#111827" style="background-color:#111827;padding:28px 24px;">
            <img src="${logo}" alt="${company}" width="140" style="display:block;max-height:52px;width:auto;margin:0 auto 12px;" />
            <div style="font-size:34px;line-height:1;">🎁</div>
          </td>
        </tr>
        <tr>
          <td style="padding:28px;">
            <p style="margin:0 0 14px;font-size:16px;line-height:1.6;">¡Hola, <strong>${name}</strong>!</p>
            <p style="margin:0 0 20px;font-size:16px;line-height:1.6;">
              Gracias por tu compra en <strong>${company}</strong>. Ya eres parte de nuestro
              <strong>programa de referidos</strong>: comparte tu código con amigos y familiares y gana puntos.
            </p>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#eff6ff" style="background-color:#eff6ff;border:2px dashed #2563eb;border-radius:12px;margin:0 0 20px;">
              <tr><td align="center" style="padding:20px;">
                <div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#2563eb;margin-bottom:6px;">Tu código de referido</div>
                <div style="font-size:30px;font-weight:800;letter-spacing:3px;color:#1e3a8a;">${safeCode}</div>
              </td></tr>
            </table>
            ${link ? `
            <p style="text-align:center;margin:0 0 8px;">
              <a href="${link}" style="display:inline-block;background-color:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:8px;">Ver mi tarjeta de referido</a>
            </p>` : ''}
          </td>
        </tr>
        <tr>
          <td align="center" bgcolor="#fafafa" style="padding:16px 28px 22px;border-top:1px solid #e5e7eb;background-color:#fafafa;">
            <p style="margin:0;font-size:12px;color:#6b7280;">Enviado por el equipo de ${company}.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    };
  },
};