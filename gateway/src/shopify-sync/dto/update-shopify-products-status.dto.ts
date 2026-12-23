import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsEnum, IsUUID } from 'class-validator';

export enum ShopifyEnvironment {
    DEVELOPMENT = 'development',
    PRODUCTION = 'production',
}

export class UpdateShopifyProductsStatusDto {
    @IsArray()
    @ArrayNotEmpty()
    @ArrayMaxSize(200)
    @IsUUID('all', { each: true })
    productIds!: string[];

    @IsEnum(ShopifyEnvironment, {
        message: 'environment debe ser development o production',
    })
    environment!: 'development' | 'production';
}