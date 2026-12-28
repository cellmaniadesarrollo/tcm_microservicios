import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
    ShopifyCredential } from '../entities/shopify-credential.entity';
import { CredentialsCryptoService } from './credentials-crypto.service';
import { UpsertShopifyCredentialDto } from '../dto/upsert-shopify-credential.dto';

export interface ShopifyCredentialsDecrypted {
    id: string;
    companyId: string;
    shopDomain: string;
    apiVersion: string;
    adminAccessToken: string;
    webhookSecret: string;
    storefrontToken: string | null;
    manualGatewayNames: string[];
}

@Injectable()
export class ShopifyCredentialsService {
    constructor(
        @InjectRepository(ShopifyCredential)
        private readonly repo: Repository<ShopifyCredential>,
        private readonly crypto: CredentialsCryptoService,
    ) { }

    // ───────── Métodos expuestos por RPC (lanzan RpcException) ─────────

    async upsert(companyId: string, dto: UpsertShopifyCredentialDto) {
        let entity = await this.findOrNull(companyId);

        if (!entity) {
            if (!dto.adminAccessToken || !dto.webhookSecret) {
                throw new RpcException(
                    new BadRequestException(
                        'adminAccessToken y webhookSecret son obligatorios al crear',
                    ),
                );
            }
            entity = this.repo.create({ companyId });
        }

        entity.shopDomain = dto.shopDomain;
        entity.apiVersion = dto.apiVersion;
        if (dto.adminAccessToken) {
            entity.adminAccessTokenEnc = this.crypto.encrypt(dto.adminAccessToken);
        }
        if (dto.webhookSecret) {
            entity.webhookSecretEnc = this.crypto.encrypt(dto.webhookSecret);
        }
        if (dto.storefrontToken) {
            entity.storefrontTokenEnc = this.crypto.encrypt(dto.storefrontToken);
        }
        if (dto.manualGatewayNames !== undefined) {
            entity.manualGatewayNames = dto.manualGatewayNames;
        }
        if (dto.isActive !== undefined) entity.isActive = dto.isActive;

        const saved = await this.repo.save(entity);
        return this.toPublic(saved);
    }

    /** Vista segura: NUNCA devuelve secretos */
    async getPublic(companyId: string) {
        const entity = await this.findOrNull(companyId);

        if (!entity) {
            return {
                configured: false,
                companyId,
                isActive: false,
                hasAdminAccessToken: false,
                hasWebhookSecret: false,
                hasStorefrontToken: false,
                manualGatewayNames: [] as string[],
            };
        }

        return { configured: true, ...this.toPublic(entity) };
    }

    async setActive(companyId: string, isActive: boolean) {
        const entity = await this.findOrFailRpc(companyId);
        entity.isActive = isActive;
        return this.toPublic(await this.repo.save(entity));
    }

    // ───────── Uso interno entre módulos (excepciones normales) ─────────

    /** Lista las compañías con credenciales. */
    async listAll() {
        return this.repo.find({
            select: { companyId: true },
        });
    }

    /**
     * Solo para otros módulos (cliente GraphQL, webhooks HTTP).
     * Lanza excepciones HTTP normales, NO RpcException.
     */
    async getDecrypted(companyId: string): Promise<ShopifyCredentialsDecrypted> {
        const e = await this.findOrNull(companyId);
        if (!e) {
            throw new NotFoundException(
                `Sin credenciales Shopify para la compañía ${companyId}`,
            );
        }
        return this.decrypt(e);
    }

    /** Para el receptor de webhooks: la URL trae el id de la credencial. */
    async getDecryptedById(id: string): Promise<ShopifyCredentialsDecrypted> {
        const e = await this.repo.findOne({ where: { id } });
        if (!e) {
            throw new NotFoundException('Credencial no encontrada');
        }
        return this.decrypt(e);
    }

    // ───────── Privados ─────────

    private decrypt(e: ShopifyCredential): ShopifyCredentialsDecrypted {
        if (!e.isActive) {
            throw new BadRequestException('Credenciales de Shopify desactivadas');
        }
        return {
            id: e.id,
            companyId: e.companyId,
            shopDomain: e.shopDomain,
            apiVersion: e.apiVersion,
            adminAccessToken: this.crypto.decrypt(e.adminAccessTokenEnc),
            webhookSecret: this.crypto.decrypt(e.webhookSecretEnc),
            storefrontToken: e.storefrontTokenEnc
                ? this.crypto.decrypt(e.storefrontTokenEnc)
                : null,
            manualGatewayNames: e.manualGatewayNames ?? [],
        };
    }

    private findOrNull(companyId: string) {
        return this.repo.findOne({ where: { companyId } });
    }

    private async findOrFailRpc(companyId: string) {
        const entity = await this.findOrNull(companyId);
        if (!entity) {
            throw new RpcException(
                new NotFoundException(
                    `Sin credenciales Shopify para la compañía ${companyId}`,
                ),
            );
        }
        return entity;
    }

    private toPublic(e: ShopifyCredential) {
        return {
            id: e.id,
            companyId: e.companyId,
            shopDomain: e.shopDomain,
            apiVersion: e.apiVersion,
            hasAdminAccessToken: !!e.adminAccessTokenEnc,
            hasWebhookSecret: !!e.webhookSecretEnc,
            hasStorefrontToken: !!e.storefrontTokenEnc,
            manualGatewayNames: e.manualGatewayNames ?? [],
            isActive: e.isActive,
            createdAt: e.createdAt,
            updatedAt: e.updatedAt,
        };
    }
}