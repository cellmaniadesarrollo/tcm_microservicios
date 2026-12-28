import { Type } from 'class-transformer';
import {
  ArrayNotEmpty, IsArray, IsDefined, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID,
  MaxLength, Min, ValidateNested,
} from 'class-validator';

export class IntakeComponentGatewayDto {
  @IsUUID() productNameId!: string;
  @IsEnum(['GOOD', 'BAD']) condition!: 'GOOD' | 'BAD';
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) value!: number;
  // Porcentaje (0-100) o GB según el componente. El tope de 100 lo valida inventory-core.
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) percentage?: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsOptional() @IsString() @MaxLength(300) photoKey?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DeviceSpecGatewayDto)
  specs?: DeviceSpecGatewayDto[];
}

export class IntakeSupplierGatewayDto {
  @IsString() @IsNotEmpty() identificationType!: string;
  @IsString() @IsNotEmpty() identificationNumber!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() @IsNotEmpty() address!: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() email?: string;
}

export class DeviceSpecGatewayDto {
  @IsUUID() specDefinitionId!: string;
  @IsOptional() @IsString() @MaxLength(100) value?: string | null;
}

export class CreateDeviceIntakeGatewayDto {
  @IsUUID() clientRequestId!: string;
  @IsInt() orderId!: number;
  @IsEnum(['CLEAN', 'LOST']) imeiStatus!: 'CLEAN' | 'LOST';
  @IsEnum(['FULL', 'PARTS']) mode!: 'FULL' | 'PARTS';
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) totalValue?: number;
  @IsOptional() @IsUUID() deviceProductNameId?: string;
  @IsOptional() @IsUUID() deviceProductTypeId?: string;
  @IsOptional() @IsUUID() deviceColorId?: string;
  @IsOptional() @IsUUID() deviceQualityId?: string;
  @IsOptional() @IsUUID() deviceConditionId?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DeviceSpecGatewayDto)
  deviceSpecs?: DeviceSpecGatewayDto[];
  @IsInt() deviceModelId!: number; // id del modelo en inventory-core
  @IsArray() @ArrayNotEmpty() @IsUUID(undefined, { each: true }) usageIds!: string[];
  @IsDefined() @ValidateNested() @Type(() => IntakeSupplierGatewayDto)
  supplier!: IntakeSupplierGatewayDto;
  @IsArray() @ValidateNested({ each: true }) @Type(() => IntakeComponentGatewayDto)
  components!: IntakeComponentGatewayDto[];
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}