// Se elimina ShopifyCredentialQueryDto y queda solo este
import { IsBoolean } from 'class-validator';

export class SetShopifyCredentialActiveDto {
    @IsBoolean()
    isActive!: boolean;
}