import { IsIn } from 'class-validator';

export class ShopifyCredentialQueryDto {
    @IsIn(['development', 'production'])
    environment!: 'development' | 'production';
}
// mismo archivo o aparte
import { IsBoolean } from 'class-validator';

export class SetShopifyCredentialActiveDto {
    @IsBoolean()
    isActive!: boolean;
}