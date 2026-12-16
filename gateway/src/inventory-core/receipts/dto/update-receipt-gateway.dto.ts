import { OmitType, PartialType } from '@nestjs/mapped-types';   // o '@nestjs/swagger' si ya lo usas
import { IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ReceiptLineGatewayDto } from './create-receipt-gateway.dto';

export class UpdateReceiptHeaderGatewayDto {
    @IsOptional() @IsString() expectedUpdatedAt?: string;
    @IsOptional() @IsUUID('4') supplierId?: string;
    @IsOptional() @IsUUID('4') documentTypeId?: string;
    /** '' o null = quitar */
    @IsOptional() @IsString() @MaxLength(50) documentNumber?: string | null;
    @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) issueDate?: string;
    @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

/** Cambios de una línea existente. El producto no se cambia: se quita la línea y se agrega otra. */
export class UpdateReceiptLineGatewayDto extends PartialType(
    OmitType(ReceiptLineGatewayDto, ['productId', 'affectsInventory', 'supplierCode', 'supplierDescription', 'supplierQuantity'] as const),
) {
    @IsOptional() @IsString() expectedUpdatedAt?: string;
}

export class AddReceiptLineGatewayDto extends ReceiptLineGatewayDto {
    @IsOptional() @IsString() expectedUpdatedAt?: string;
}