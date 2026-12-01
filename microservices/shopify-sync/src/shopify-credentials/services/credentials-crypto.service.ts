import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

@Injectable()
export class CredentialsCryptoService {
    private readonly key: Buffer;

    constructor(config: ConfigService) {
        const raw = config.get<string>('SHOPIFY_CREDENTIALS_ENCRYPTION_KEY');
        if (!raw) {
            throw new Error('Falta SHOPIFY_CREDENTIALS_ENCRYPTION_KEY en el .env');
        }
        const key = Buffer.from(raw, 'hex');
        if (key.length !== 32) {
            throw new Error(
                'SHOPIFY_CREDENTIALS_ENCRYPTION_KEY debe ser de 32 bytes (64 caracteres hex)',
            );
        }
        this.key = key;
    }

    encrypt(plain: string): string {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key, iv);
        const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        return [iv, tag, enc].map((b) => b.toString('base64')).join('.');
    }

    decrypt(payload: string): string {
        const [iv, tag, enc] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
        const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    }
}