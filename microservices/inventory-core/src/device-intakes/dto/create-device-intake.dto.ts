// device-intakes/dto/create-device-intake.dto.ts
import { Type } from 'class-transformer';
import {
    ArrayNotEmpty, IsArray, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { ComponentCondition, ImeiStatus, IntakeMode } from '../enums/device-intake.enums';
import { IntakeSupplierData } from '../helpers/intake-supplier.mapper';

// Va primero porque IntakeComponentDto la usa
export class IntakeSpecDto {
    @IsUUID() specDefinitionId!: string;
    @IsOptional() @IsString() @MaxLength(100) value?: string | null;
}

export class IntakeComponentDto {
    @IsUUID() productNameId!: string;
    @IsEnum(ComponentCondition) condition!: ComponentCondition;
    @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) value!: number;
    /**
     * Porcentaje (0-100) o GB según `measureUnit` del catálogo.
     * El tope de 100 se valida en el servicio, porque depende del componente.
     */
    @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) percentage?: number;
    @IsOptional() @IsString() @MaxLength(200) note?: string;
    @IsOptional() @IsString() @MaxLength(300) photoKey?: string;
    /** RAM o ROM de la pieza, cuando se mide en GB. */
    @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => IntakeSpecDto)
    specs?: IntakeSpecDto[];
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
    @IsOptional() @IsUUID() deviceConditionId?: string;
    @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => IntakeSpecDto)
    deviceSpecs?: IntakeSpecDto[];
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

    /** Primer IMEI (compatibilidad). */
    imei: string;
    /** Todos los IMEI del equipo (1 o 2). */
    imeis: string[];
    supplier: IntakeSupplierData;
}