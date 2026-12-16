import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsEnum,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    Max,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from 'class-validator';
import { PrinterType } from '../../labels/dto/print-labels.dto'; // ajusta la ruta relativa

/** Un equipo físico. Un celular con dos IMEI lleva dos valores en serials. */
export class ReceiptUnitGatewayDto {
    @IsArray({ message: 'Los seriales deben ser una lista' })
    @ArrayMinSize(1, { message: 'Cada equipo necesita al menos un IMEI/serial' })
    @ArrayMaxSize(4, { message: 'Un equipo admite hasta 4 IMEI/seriales' })
    @IsString({ each: true })
    @IsNotEmpty({ each: true, message: 'Hay un IMEI/serial vacío' })
    @MaxLength(100, { each: true })
    serials!: string[];
}

export class ReceiptLineGatewayDto {
    @Type(() => Number)
    @IsInt({ message: 'La cantidad debe ser un entero' })
    @Min(1)
    @Max(100000)
    quantity!: number;

    /** Costo unitario SIN impuesto, tal como viene en el documento. */
    @Type(() => Number)
    @IsNumber(
        { maxDecimalPlaces: 6 },
        { message: 'El costo debe ser numérico (hasta 6 decimales)' },
    )
    @Min(0)
    @Max(1000000)
    unitCost!: number;

    /** Descuento TOTAL de la línea (no por unidad). */
    @IsOptional()
    @Type(() => Number)
    @IsNumber(
        { maxDecimalPlaces: 6 },
        { message: 'El descuento debe ser numérico (hasta 6 decimales)' },
    )
    @Min(0)
    discount?: number;

    @IsOptional()
    @IsString()
    @MaxLength(10)
    purchaseTaxCode?: string;

    @IsOptional()
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 4 })
    @Min(0)
    @Max(100)
    purchaseTaxRate?: number;

    @IsOptional()
    @IsBoolean()
    hasTax?: boolean;

    @IsOptional()
    @IsBoolean()
    priceIncludesTax?: boolean;

    @IsOptional()
    @IsBoolean()
    billableInSales?: boolean;

    @IsOptional()
    @IsBoolean()
    billableInRepairOrders?: boolean;

    /** Solo productos SERIAL: un elemento por equipo (la cantidad debe coincidir). */
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ReceiptUnitGatewayDto)
    units?: ReceiptUnitGatewayDto[];

    /** false = línea sin stock (transporte, servicio...). Por defecto true. */
    @IsOptional()
    @IsBoolean()
    affectsInventory?: boolean;

    /** Descripción u observaciones de la línea. */
    @IsOptional()
    @IsString()
    @MaxLength(300)
    description?: string;

    @ValidateIf((o) => o.affectsInventory !== false)
    @IsUUID('4', { message: 'El producto no es válido' })
    productId?: string;

    @ValidateIf((o) => o.affectsInventory !== false)
    @Type(() => Number)
    @IsNumber(
        { maxDecimalPlaces: 2 },
        { message: 'El precio de venta debe ser numérico' },
    )
    @Min(0)
    @Max(9999999999.99)
    salePrice?: number;

    @ValidateIf((o) => o.affectsInventory !== false)
    @Type(() => Number)
    @IsInt({ message: 'Los días de garantía deben ser un entero' })
    @Min(0)
    warrantyDays?: number;

    /** Código del producto según el proveedor. Si viene, el sistema aprende la relación. */
    @IsOptional()
    @IsString()
    @MaxLength(100)
    supplierCode?: string;

    @IsOptional()
    @IsString()
    @MaxLength(300)
    supplierDescription?: string;

    /** Cantidad según el documento del proveedor (unidades del proveedor). Sirve para aprender el factor. */
    @IsOptional()
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 6 })
    @Min(0.000001)
    @Max(1000000000)
    supplierQuantity?: number;

    /** Actualiza el producto. No enviar = no cambia; null = quitar. */
    @IsOptional()
    @Type(() => Number)
    @IsNumber({ maxDecimalPlaces: 2 }, { message: 'El precio de instalación debe ser numérico' })
    @Min(0)
    @Max(9999999999.99)
    installationPrice?: number | null;

    @IsOptional()
    @IsBoolean({ message: 'publishToShopify debe ser verdadero o falso' })
    publishToShopify?: boolean;
}

/** Pago hecho al momento de registrar el ingreso. */
export class ReceiptInitialPaymentGatewayDto {
    @Type(() => Number)
    @IsNumber(
        { maxDecimalPlaces: 2 },
        { message: 'El monto debe ser numérico (hasta 2 decimales)' },
    )
    @Min(0.01, { message: 'El monto debe ser mayor a 0' })
    @Max(9999999999.99)
    amount!: number;

    @Matches(/^\d{4}-\d{2}-\d{2}$/, {
        message: 'La fecha de pago debe tener formato AAAA-MM-DD',
    })
    paidAt!: string;

    @IsIn(['CASH', 'TRANSFER', 'CHECK', 'CARD', 'OTHER'], {
        message: 'El método de pago no es válido',
    })
    method!: 'CASH' | 'TRANSFER' | 'CHECK' | 'CARD' | 'OTHER';

    @IsOptional()
    @IsString()
    @MaxLength(100)
    reference?: string;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    note?: string;
}

export class ReceiptLabelsGatewayDto {
    @IsEnum(PrinterType, { message: 'La impresora no es válida' })
    printer!: PrinterType;

    @IsArray()
    @ArrayMinSize(1, { message: 'Indica al menos una etiqueta' })
    @ArrayMaxSize(50, { message: 'Máximo 50 etiquetas por solicitud' })
    @ValidateNested({ each: true })
    @Type(() => ReceiptLabelItemGatewayDto)
    items!: ReceiptLabelItemGatewayDto[];
}

export class CreateReceiptGatewayDto {
    /** UUID generado por el front al abrir el formulario. Hace el guardado idempotente. */
    @IsUUID('4', { message: 'El identificador de solicitud no es válido' })
    clientRequestId!: string;

    @IsUUID('4', { message: 'El proveedor no es válido' })
    supplierId!: string;

    @IsUUID('4', { message: 'El tipo de documento no es válido' })
    documentTypeId!: string;

    @IsOptional()
    @IsString()
    @MaxLength(50)
    documentNumber?: string;

    @Matches(/^\d{4}-\d{2}-\d{2}$/, {
        message: 'La fecha debe tener formato AAAA-MM-DD',
    })
    issueDate!: string;

    @IsOptional()
    @IsString()
    @MaxLength(2000)
    notes?: string;

    @IsArray()
    @ArrayMinSize(1, { message: 'Agrega al menos una línea' })
    @ArrayMaxSize(200)
    @ValidateNested({ each: true })
    @Type(() => ReceiptLineGatewayDto)
    lines!: ReceiptLineGatewayDto[];

    /** Pagos iniciales (cuotas ya pagadas al registrar). Su suma no puede superar el total. */
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(50)
    @ValidateNested({ each: true })
    @Type(() => ReceiptInitialPaymentGatewayDto)
    payments?: ReceiptInitialPaymentGatewayDto[];

    /** Clave de acceso del SRI (49 dígitos). Si viene, el ingreso queda como importado. */
    @IsOptional()
    @IsString()
    @MaxLength(80)
    @Matches(/^[\d\s-]{49,70}$/, {
        message: 'La clave de acceso debe tener 49 dígitos',
    })
    accessKey?: string;

    /** Etiquetas a imprimir al registrar. Si no viene, no se imprime. */
    @IsOptional()
    @ValidateNested()
    @Type(() => ReceiptLabelsGatewayDto)
    labels?: ReceiptLabelsGatewayDto;
}

export class ReceiptLabelItemGatewayDto {
    @Type(() => Number)
    @IsInt({ message: 'La línea de la etiqueta no es válida' })
    @Min(0)
    @Max(199)
    lineIndex!: number;

    @Type(() => Number)
    @IsInt({ message: 'La cantidad de etiquetas debe ser un entero' })
    @Min(1, { message: 'La cantidad mínima de etiquetas es 1' })
    @Max(999, { message: 'La cantidad máxima de etiquetas es 999' })
    cant!: number;
}