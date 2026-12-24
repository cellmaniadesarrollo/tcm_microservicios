import { Type } from 'class-transformer';
import {
    ArrayNotEmpty, IsArray, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsPositive,
    IsString, IsUUID, MaxLength, Min, ValidateNested,
} from 'class-validator';

export class OrderLineDto {
    @IsOptional() @IsInt() brandId?: number;
    @IsOptional() @IsString() @MaxLength(100) brandName?: string;
    @IsOptional() @IsInt() modelId?: number;
    @IsOptional() @IsString() @MaxLength(150) modelName?: string;
    @IsOptional() @IsUUID() productId?: string;
    @IsString() @IsNotEmpty() @MaxLength(300) description!: string;
    @IsInt() @Min(1) quantity!: number;
    /** Precio sugerido, IVA incluido. */
    @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() unitPrice!: number;
}

export class CreateSalesOrderDto {
    @IsUUID() clientRequestId!: string;
    @IsInt() customerId!: number;
    @IsString() @IsNotEmpty() @MaxLength(200) customerName!: string;
    @IsOptional() @IsString() @MaxLength(500) notes?: string;
    @IsArray() @ArrayNotEmpty() @ValidateNested({ each: true }) @Type(() => OrderLineDto)
    lines!: OrderLineDto[];
}

export class AddOrderPaymentDto {
    @IsUUID() clientRequestId!: string;
    @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() amount!: number;
    @IsIn(['CASH', 'TRANSFER', 'CARD', 'CHECK', 'OTHER']) method!: string;
    @IsOptional() @IsString() @MaxLength(100) reference?: string;
}

export class VoidOrderPaymentDto {
    @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

export class LinkOrderProductDto {
    @IsUUID() productId!: string;
}