import { Type } from 'class-transformer';
import {
    ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsPositive,
    IsString, IsUUID, Matches, MaxLength, Min, ValidateNested,
} from 'class-validator';

/** Códigos de forma de pago del SRI, los mismos de facturación. */
export const SRI_PAYMENT_CODES = ['01', '15', '16', '17', '18', '19', '20', '21'];

export class OrderLineDto {
    @IsOptional() @IsInt() brandId?: number;
    @IsOptional() @IsString() @MaxLength(100) brandName?: string;
    @IsOptional() @IsInt() modelId?: number;
    @IsOptional() @IsString() @MaxLength(150) modelName?: string;
    @IsOptional() @IsString() @MaxLength(100) partType?: string;
    @IsOptional() @IsUUID() productId?: string;
    @IsString() @IsNotEmpty() @MaxLength(300) description!: string;
    @IsInt() @Min(1) quantity!: number;
    /** Precio sugerido, IVA incluido. */
    @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() unitPrice!: number;
}

export class CreateSalesOrderDto {
    @IsUUID() clientRequestId!: string;
    @IsString() @IsNotEmpty() @MaxLength(50) customerId!: string;
    @IsString() @IsNotEmpty() @MaxLength(200) customerName!: string;
    @IsOptional() @IsString() @MaxLength(500) notes?: string;
    @IsArray() @ArrayNotEmpty() @ValidateNested({ each: true }) @Type(() => OrderLineDto)
    lines!: OrderLineDto[];
}

export class AddOrderPaymentDto {
    @IsUUID() clientRequestId!: string;
    @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() amount!: number;
    @IsIn(SRI_PAYMENT_CODES) method!: string;
    @IsOptional() @IsString() @MaxLength(100) reference?: string;
}

export class VoidOrderPaymentDto {
    @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

export class LinkOrderProductDto {
    @IsUUID() productId!: string;
    @IsOptional() @IsString() @MaxLength(80) productSku?: string;
    @IsOptional() @IsString() @MaxLength(300) productName?: string;
    @IsOptional() @IsUUID() lotId?: string;
}

export class InvoiceSalesOrderDto {
    @IsUUID() branchId!: string;
    @IsOptional() @IsUUID() emissionPointId?: string;
    @IsIn(['04', '05', '06', '07', '08']) buyerIdTypeCode!: string;
    @IsString() @IsNotEmpty() @MaxLength(20) buyerIdNumber!: string;
    @IsString() @IsNotEmpty() @MaxLength(300) buyerName!: string;
    @IsOptional() @IsString() @MaxLength(300) buyerAddress?: string;
    @IsOptional() @IsString() @MaxLength(255) buyerEmail?: string;
}

export class PrintSalesOrderDto {
    @IsIn(['PEDIDO', 'ABONO']) type!: 'PEDIDO' | 'ABONO';
    @IsOptional() @IsUUID() paymentId?: string;
    @IsOptional() @IsBoolean() copy?: boolean;
}