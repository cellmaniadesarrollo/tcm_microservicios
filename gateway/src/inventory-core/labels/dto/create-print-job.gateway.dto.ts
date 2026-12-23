import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsEnum,
    IsInt,
    IsUUID,
    Max,
    Min,
    ValidateNested,
} from 'class-validator';
import { PrinterType } from './print-labels.dto';
// Ajusta esta ruta según dónde viva tu enum o contrato compartido en el Gateway:


export class PrintItemGatewayDto {
    @IsUUID()
    lotId: string;

    @IsInt()
    @Min(1)
    @Max(999)
    cant: number;
}

export class CreatePrintJobGatewayDto {
    @IsEnum(PrinterType)
    printer: PrinterType;

    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @ValidateNested({ each: true })
    @Type(() => PrintItemGatewayDto)
    items: PrintItemGatewayDto[];
}