import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsIn,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    MaxLength,
    Min,
    MinLength,
    ValidateIf,
    ValidateNested,
} from 'class-validator';

const MONEY = /^\d{1,9}(\.\d{1,2})?$/;

export class ImageRefDto {
    @IsIn(['erp', 'shopify', 'upload'])
    kind!: 'erp' | 'shopify' | 'upload';

    @ValidateIf((o) => o.kind === 'erp')
    @IsUUID()
    erpImageId?: string;

    @ValidateIf((o) => o.kind === 'shopify')
    @Matches(/^gid:\/\/shopify\/MediaImage\/\d+$/, { message: 'mediaId inválido' })
    mediaId?: string;

    @ValidateIf((o) => o.kind === 'upload')
    @IsInt()
    @Min(0)
    fileIndex?: number;
}

class WeightDto {
    @IsNumber() @Min(0) value!: number;
    @IsIn(['GRAMS', 'KILOGRAMS']) unit!: 'GRAMS' | 'KILOGRAMS';
}

export class PublishShopifyProductDto {
    @IsIn(['development', 'production']) environment!: 'development' | 'production';

    @IsString() @MinLength(1) @MaxLength(255) title!: string;
    @IsOptional() @IsString() @MaxLength(50000) descriptionHtml?: string;
    @IsOptional() @IsString() @MaxLength(255) vendor?: string;
    @IsOptional() @IsString() @MaxLength(255) productType?: string;

    @IsOptional() @IsArray() @ArrayMaxSize(250)
    @IsString({ each: true }) @MaxLength(255, { each: true })
    tags?: string[];

    @IsOptional()
    @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'handle inválido (minúsculas, números y guiones)' })
    @MaxLength(255)
    handle?: string;

    @IsIn(['ACTIVE', 'DRAFT', 'ARCHIVED']) status!: 'ACTIVE' | 'DRAFT' | 'ARCHIVED';

    @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) publicationIds!: string[];
    @IsString() @MaxLength(100) locationId!: string;

    @Matches(MONEY) price!: string;
    @ValidateIf((o) => o.compareAtPrice != null) @Matches(MONEY) compareAtPrice?: string | null;
    @ValidateIf((o) => o.cost != null) @Matches(MONEY) cost?: string | null;
    @IsBoolean() taxable!: boolean;

    @IsOptional() @IsString() @MaxLength(100) barcode?: string | null;
    @IsBoolean() tracked!: boolean;
    @IsIn(['DENY', 'CONTINUE']) inventoryPolicy!: 'DENY' | 'CONTINUE';
    @IsInt() @Min(0) quantity!: number;

    @IsOptional() @ValidateNested() @Type(() => WeightDto) weight?: WeightDto | null;
    @IsBoolean() requiresShipping!: boolean;

    @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) collectionIds?: string[];

    @IsOptional()
    @IsArray()
    @ArrayMaxSize(10)
    @ValidateNested({ each: true })
    @Type(() => ImageRefDto)
    images?: ImageRefDto[];
}