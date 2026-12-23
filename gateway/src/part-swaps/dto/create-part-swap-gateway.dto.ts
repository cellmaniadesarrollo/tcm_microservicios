import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsNumber,
  IsOptional, IsString, IsUUID, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';

export class PartSwapItemGatewayDto {
  @IsUUID() componentId!: string;
  @IsOptional() @IsNumber() @Min(0) aPercentage?: number;
  @IsOptional() @IsNumber() @Min(0) bPercentage?: number;
  @IsString() @IsNotEmpty() @MaxLength(80) aIdentifier!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) bIdentifier!: string;
  @IsOptional() @IsString() aNote?: string;
  @IsOptional() @IsString() bNote?: string;
}

export class CreatePartSwapGatewayDto {
  @IsOptional() @IsIn(['PARTS', 'DEVICE']) type?: 'PARTS' | 'DEVICE';
  @IsInt() orderAId!: number;
  @IsInt() orderBId!: number;
  @IsOptional() @IsInt() deviceTypeId?: number;
  @IsString() @IsNotEmpty() @MaxLength(60) clientRequestId!: string;
  @IsOptional() @IsString() note?: string;

  // con dispositivo completo no van piezas
  @ValidateIf((o) => o.type !== 'DEVICE')
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20)
  @ValidateNested({ each: true }) @Type(() => PartSwapItemGatewayDto)
  items?: PartSwapItemGatewayDto[];
}