import { Transform, Type } from 'class-transformer';
import {
    IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
} from 'class-validator';
import {
    DOC_KINDS, DOC_SORT_COLUMNS, DOC_SORT_DIRECTIONS, DOC_SOURCES, DOC_STATUSES,
} from '../constants/sri-documents-list.constants';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ListDocumentsQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page?: number = 1;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
    limit?: number = 20;

    /** Cada palabra debe coincidir en algún campo, en cualquier orden. */
    @IsOptional() @IsString() @MaxLength(100)
    search?: string;

    /** Varios separados por coma: kinds=FACTURA,RETORNO */
    @IsOptional()
    @Transform(({ value }) =>
        typeof value === 'string' ? value.split(',').map((s) => s.trim()).filter(Boolean) : value)
    @IsArray()
    @IsIn(DOC_KINDS as readonly string[], { each: true, message: 'Tipo de documento no válido' })
    kinds?: string[];

    @IsOptional() @IsIn(DOC_STATUSES.map((s) => s.value))
    statusCode?: string;

    @IsOptional() @IsIn(DOC_SOURCES.map((s) => s.value), { message: 'El origen no es válido' })
    source?: string;

    @IsOptional() @Matches(DATE_RE, { message: 'dateFrom debe ser YYYY-MM-DD' })
    dateFrom?: string;

    @IsOptional() @Matches(DATE_RE, { message: 'dateTo debe ser YYYY-MM-DD' })
    dateTo?: string;

    @IsOptional() @IsUUID()
    branchId?: string;

    @IsOptional() @IsUUID()
    createdById?: string;

    @IsOptional() @IsIn(Object.keys(DOC_SORT_COLUMNS))
    sortBy?: string;

    @IsOptional() @IsIn(DOC_SORT_DIRECTIONS.map((d) => d.value))
    sortDir?: 'ASC' | 'DESC';

    @IsOptional()
    @Transform(({ value }) => value === true || value === 'true')
    @IsBoolean()
    includeFilters?: boolean;

    /** Revisión de pagos: PENDING = por revisar, CHECKED = ya revisados. */
    @IsOptional()
    @IsIn(['PENDING', 'CHECKED'], { message: 'checkStatus debe ser PENDING o CHECKED' })
    checkStatus?: 'PENDING' | 'CHECKED';

    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    lotCode?: number;
}