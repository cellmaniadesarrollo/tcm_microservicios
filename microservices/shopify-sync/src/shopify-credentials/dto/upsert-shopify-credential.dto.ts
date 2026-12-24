import {
    IsArray,
    IsBoolean,
    IsIn,
    IsOptional,
    IsString,
    Matches,
} from 'class-validator';
import type { ShopifyEnvironment } from '../entities/shopify-credential.entity';

export class UpsertShopifyCredentialDto {
    @IsIn(['development', 'production'])
    environment!: ShopifyEnvironment;

    @Matches(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/, {
        message: 'shopDomain debe ser tipo mi-tienda.myshopify.com',
    })
    shopDomain!: string;

    @Matches(/^\d{4}-\d{2}$/, { message: 'apiVersion debe ser tipo 2026-10' })
    apiVersion!: string;

    /** Obligatorio al crear; opcional al actualizar (si no viene, se conserva) */
    @IsOptional()
    @IsString()
    adminAccessToken?: string;

    @IsOptional()
    @IsString()
    webhookSecret?: string;

    @IsOptional()
    @IsString()
    storefrontToken?: string;

    /** Nombres de pasarelas manuales tratadas como pago manual (ej. ['Bank Deposit']) */
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    manualGatewayNames?: string[];

    @IsOptional()
    @IsBoolean()
    isActive?: boolean;
}