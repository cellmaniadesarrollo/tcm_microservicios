import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

// Un select en "Todos" suele llegar como ?method= ; se trata como no enviado
const EmptyToUndefined = () => Transform(({ value }) => (value === '' ? undefined : value));

export class SupplierPaymentsQueryDto {
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(50)
    limit?: number;

    @EmptyToUndefined()
    @IsOptional()
    @IsUUID()
    supplierId?: string;

    // El microservicio valida que exista en el enum PaymentMethod
    @EmptyToUndefined()
    @IsOptional()
    @IsString()
    method?: string;

    @EmptyToUndefined()
    @IsOptional()
    @IsIn(['ACTIVE', 'VOIDED', 'ALL'])
    status?: 'ACTIVE' | 'VOIDED' | 'ALL';

    @EmptyToUndefined()
    @IsOptional()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateFrom debe tener el formato YYYY-MM-DD' })
    dateFrom?: string;

    @EmptyToUndefined()
    @IsOptional()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateTo debe tener el formato YYYY-MM-DD' })
    dateTo?: string;

    @EmptyToUndefined()
    @IsOptional()
    @IsString()
    @MaxLength(100)
    search?: string;
}