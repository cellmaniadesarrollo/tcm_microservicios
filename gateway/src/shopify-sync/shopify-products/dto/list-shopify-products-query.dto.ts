import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';

export class ListShopifyProductsQueryDto {
    @IsIn(['development', 'production'])
    environment!: 'development' | 'production';

    @IsOptional() @IsString() search?: string;
    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
    @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;

    @IsOptional()
    @IsIn(['PUBLISHED', 'DRAFT', 'UNPUBLISHED'])
    status?: 'PUBLISHED' | 'DRAFT' | 'UNPUBLISHED';

    @IsOptional()
    @IsUUID()
    productTypeId?: string;
}