import {
    IsArray,
    IsBoolean,
    IsIn,
    IsOptional,
    IsString,
    Matches,
    MinLength,
} from 'class-validator';

export class UpsertShopifyCredentialGatewayDto {
    @IsIn(['development', 'production'])
    environment!: 'development' | 'production';

    @Matches(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/, {
        message: 'shopDomain debe ser tipo mi-tienda.myshopify.com',
    })
    shopDomain!: string;

    @Matches(/^\d{4}-\d{2}$/, { message: 'apiVersion debe ser tipo 2026-10' })
    apiVersion!: string;

    @IsOptional() @IsString() @MinLength(10) adminAccessToken?: string;
    @IsOptional() @IsString() @MinLength(10) webhookSecret?: string;
    @IsOptional() @IsString() @MinLength(10) storefrontToken?: string;

    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    manualGatewayNames?: string[];

    @IsOptional() @IsBoolean() isActive?: boolean;
}