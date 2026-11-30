import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsNumber, IsOptional, IsUUID, Matches, Min, ValidateNested,
} from 'class-validator';

export class ReturnLineGatewayDto {
  @IsUUID('4', { message: 'La línea del recibo no es válida' })
  sourceLineId!: string;

  @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001)
  quantity!: number;
}

export class CreateReturnGatewayDto {
  @IsUUID('4', { message: 'El identificador de solicitud no es válido' })
  clientRequestId!: string;

  @IsUUID('4', { message: 'El recibo no es válido' })
  relatedReceiptId!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha debe ser YYYY-MM-DD' })
  issueDate!: string;

  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500)
  @ValidateNested({ each: true }) @Type(() => ReturnLineGatewayDto)
  lines?: ReturnLineGatewayDto[];
}