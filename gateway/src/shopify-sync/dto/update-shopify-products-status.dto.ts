import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsUUID } from 'class-validator';

export class UpdateShopifyProductsStatusDto {
    @IsArray()
    @ArrayNotEmpty()
    @ArrayMaxSize(200)
    @IsUUID('all', { each: true })
    productIds!: string[];
}