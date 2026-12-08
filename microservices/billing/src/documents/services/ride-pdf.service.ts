import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SriDocument } from '../../sri-documents/entities/sri-document.entity';
import { buildRidePdf } from '../pdf/ride.pdf';

@Injectable()
export class RidePdfService {
  constructor(private readonly ds: DataSource) {}

  async generate(companyId: string, id: string) {
    const d = await this.ds.getRepository(SriDocument).findOne({ where: { id, companyId } });
    if (!d) throw new NotFoundException('Factura no encontrada.');
    if (d.documentTypeCode !== '01' || d.statusCode !== 'AUT' || !d.xmlAuthorized)
      throw new BadRequestException('Solo hay PDF de facturas autorizadas.');

    let xml = d.xmlAuthorized.trim();
    if (xml.startsWith('&lt;')) {
      xml = xml
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&#xD;/gi, '\r').replace(/&amp;/g, '&');
    }

    // En el esquema offline del SRI, el número de autorización es la clave de acceso
    const key = xml.match(/(?:<|&lt;)claveAcceso(?:>|&gt;)(\d{49})/)?.[1];

    const pdf = await buildRidePdf(xml, {
      authorizationNumber: key,
      authorizedAt: d.authorizedAt ?? undefined,
    });
    return { base64: pdf.toString('base64') };
  }
}