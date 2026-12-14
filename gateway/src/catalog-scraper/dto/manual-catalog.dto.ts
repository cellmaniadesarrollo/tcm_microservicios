import { Type } from 'class-transformer';
import {
    ArrayMaxSize, IsArray, IsEnum, IsInt, IsNotEmpty, IsObject, IsOptional,
    IsString, IsUrl, MaxLength, Min, ValidateNested
} from 'class-validator';

export enum ModelCategory {
    PHONE = 'phone', TABLET = 'tablet', LAPTOP = 'laptop',
    SMARTWATCH = 'smartwatch', DESKTOP = 'desktop', OTHER = 'other',
}

export class CreateManualBrandDto {
    @IsString() @IsNotEmpty() @MaxLength(120) name: string;
}

class SpecItemDto {
    @IsOptional() @IsString() @MaxLength(60) specId?: string;
    @IsString() @IsNotEmpty() @MaxLength(80) key: string;
    @IsString() @MaxLength(500) value: string;
}

class SpecGroupDto {
    @IsString() @IsNotEmpty() @MaxLength(80) category: string;
    @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => SpecItemDto)
    items: SpecItemDto[];
}

export class CreateManualModelDto {
    @IsInt() @Min(1) brandId: number;
    @IsString() @IsNotEmpty() @MaxLength(120) name: string;
    @IsEnum(ModelCategory) category: ModelCategory;
    @IsOptional() @IsString() @MaxLength(1000) description?: string;
    @IsOptional() @IsUrl({ require_tld: false }) imgUrl?: string;
    @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) technicalModels?: string[];
    @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => SpecGroupDto)
    groups?: SpecGroupDto[];
    @IsOptional() @IsObject() highlights?: Record<string, string>;
}

// Todo opcional; brandId no se puede cambiar.
export class UpdateManualModelDto {
    @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
    @IsOptional() @IsEnum(ModelCategory) category?: ModelCategory;
    @IsOptional() @IsString() @MaxLength(1000) description?: string;
    @IsOptional() @IsUrl({ require_tld: false }) imgUrl?: string;
    @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) technicalModels?: string[];
    @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => SpecGroupDto)
    groups?: SpecGroupDto[];
    @IsOptional() @IsObject() highlights?: Record<string, string>;
}