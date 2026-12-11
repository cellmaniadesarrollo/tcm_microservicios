import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export enum ProductKind {
    DEVICE = 'DEVICE',       // equipo completo o equipo para repuestos
    PART = 'PART',           // repuesto (batería, pantalla, flex...)
    ACCESSORY = 'ACCESSORY', // estuche, vidrio, cargador...
}

export enum WarehouseArea {
    SALES = 'SALES',
    REPAIRS = 'REPAIRS',
    CUSTOMIZATION = 'CUSTOMIZATION',
}

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value;

export class CreateProductTypeDto {
    @IsEnum(ProductKind) kind!: ProductKind;
    @Transform(upper) @Matches(/^[A-Z0-9]{2,10}$/, { message: 'code: 2-10 letras/números' }) code!: string;
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(100) name!: string;
}

export class CreateColorDto {
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(100) name!: string;
    @IsOptional() @Matches(/^#[0-9A-Fa-f]{6}$/, { message: 'hex debe ser #RRGGBB' }) hex?: string;
}

export class CreateQualityDto {
    @Transform(upper) @Matches(/^[A-Z0-9_]{2,30}$/) code!: string;
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(100) name!: string;
}

export class CreateProductNameDto {
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(255) name!: string;
}

export class CreateProductUsageDto {
    @Transform(upper) @Matches(/^[A-Z0-9_]{2,50}$/) code!: string;
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(100) name!: string;
    @IsEnum(WarehouseArea) area!: WarehouseArea;
}

export class CreateSpecDefinitionDto {
    @Transform(upper) @Matches(/^[A-Z0-9_]{2,30}$/, { message: 'code: 2-30 letras/números/_' }) code!: string;
    @Transform(trim) @IsString() @MinLength(2) @MaxLength(100) name!: string;
    @IsOptional() @Transform(trim) @IsString() @MaxLength(20) unit?: string;
}