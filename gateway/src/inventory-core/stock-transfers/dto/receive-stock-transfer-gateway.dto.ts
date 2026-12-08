import { Type } from 'class-transformer';
import {
    ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested,
} from 'class-validator';

export class ReceiveStockTransferLineGatewayDto {
    @IsUUID('4', { message: 'La línea no es válida' })
    lineId!: string;

    @IsIn(['OK', 'WITH_ISSUE'], { message: 'Indica si la línea llegó con o sin novedad' })
    status!: 'OK' | 'WITH_ISSUE';

    @IsOptional()
    @IsString()
    @MaxLength(500, { message: 'La nota no puede superar 500 caracteres' })
    note?: string;
}

export class ReceiveStockTransferGatewayDto {
    @IsUUID('4', { message: 'clientRequestId no es válido' })
    clientRequestId!: string;

    @IsOptional()
    @IsString()
    @MaxLength(500, { message: 'La nota no puede superar 500 caracteres' })
    note?: string;

    @IsArray({ message: 'Las líneas son obligatorias' })
    @ArrayMinSize(1, { message: 'Indica cómo llegó cada línea' })
    @ArrayMaxSize(100, { message: 'Máximo 100 líneas' })
    @ValidateNested({ each: true })
    @Type(() => ReceiveStockTransferLineGatewayDto)
    lines!: ReceiveStockTransferLineGatewayDto[];
}
