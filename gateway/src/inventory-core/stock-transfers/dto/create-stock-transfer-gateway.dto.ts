import { Type } from 'class-transformer';
import {
    ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested,
} from 'class-validator';

export class StockTransferLineGatewayDto {
    @IsUUID('4', { message: 'El lote no es válido' })
    lotId!: string;

    @Type(() => Number)
    @IsInt({ message: 'La cantidad debe ser un entero' })
    @Min(1, { message: 'La cantidad debe ser mayor a 0' })
    quantity!: number;

    @IsOptional()
    @IsArray({ message: 'unitIds debe ser una lista' })
    @IsUUID('4', { each: true, message: 'Alguna unidad no es válida' })
    unitIds?: string[];
}

export class CreateStockTransferGatewayDto {
    @IsUUID('4', { message: 'clientRequestId no es válido' })
    clientRequestId!: string;

    // Sin versión fija: los ids de sucursal vienen de otro microservicio
    @IsUUID(undefined, { message: 'La sucursal destino no es válida' })
    destinationBranchId!: string;

    @IsOptional()
    @IsString()
    @MaxLength(500, { message: 'La nota no puede superar 500 caracteres' })
    note?: string;

    @IsArray({ message: 'Las líneas son obligatorias' })
    @ArrayMinSize(1, { message: 'Agrega al menos una línea' })
    @ArrayMaxSize(100, { message: 'Máximo 100 líneas' })
    @ValidateNested({ each: true })
    @Type(() => StockTransferLineGatewayDto)
    lines!: StockTransferLineGatewayDto[];
}
