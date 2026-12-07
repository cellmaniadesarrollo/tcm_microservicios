import { Type } from 'class-transformer';
import {
    ArrayNotEmpty, IsArray, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { ComponentCondition, ImeiStatus, IntakeMode } from '../enums/device-intake.enums';
import { IntakeSupplierData } from '../helpers/intake-supplier.mapper';

export class IntakeComponentDto {
    @IsUUID() productNameId!: string;
    @IsEnum(ComponentCondition) condition!: ComponentCondition;
    @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) value!: number;
    @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) percentage?: number;
    @IsOptional() @IsString() @MaxLength(200) note?: string;
    @IsOptional() @IsString() @MaxLength(300) photoKey?: string;
}

export class CreateDeviceIntakeDto {
    @IsUUID() clientRequestId!: string;
    @IsInt() orderId!: number;
    @IsEnum(ImeiStatus) imeiStatus!: ImeiStatus;
    @IsEnum(IntakeMode) mode!: IntakeMode;
    @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) totalValue?: number;
    @IsOptional() @IsUUID() deviceProductNameId?: string;
    @IsOptional() @IsUUID() deviceProductTypeId?: string;
    @IsOptional() @IsUUID() deviceColorId?: string;
    @IsOptional() @IsUUID() deviceQualityId?: string;
    @IsInt() deviceModelId!: number;
    @IsArray() @ArrayNotEmpty() @IsUUID(undefined, { each: true }) usageIds!: string[];
    @IsArray() @ValidateNested({ each: true }) @Type(() => IntakeComponentDto)
    components!: IntakeComponentDto[];
    @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/** Datos de la compra que arma el gateway (inventory-core no replica device_purchases). */
export interface IntakePurchaseData {
    deviceId: number;
    orderNumber: number;

    imei: string;
    supplier: IntakeSupplierData;
}