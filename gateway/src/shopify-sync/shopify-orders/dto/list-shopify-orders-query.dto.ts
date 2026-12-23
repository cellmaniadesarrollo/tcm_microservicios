// shopify-orders/dto/list-shopify-orders-query.dto.ts
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ListShopifyOrdersQueryDto {
    @IsIn(['development', 'production']) environment!: 'development' | 'production';

    @IsOptional()
    @IsIn(['AWAITING_PAYMENT', 'PAID', 'TO_FULFILL', 'CANCELLED', 'REFUNDED'])
    filter?: 'AWAITING_PAYMENT' | 'PAID' | 'TO_FULFILL' | 'CANCELLED' | 'REFUNDED';

    @IsOptional()
    @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
    @IsString() @MaxLength(100)
    search?: string;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
    @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}