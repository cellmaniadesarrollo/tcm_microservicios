import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class ListStockTransfersQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page?: number;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
    limit?: number;

    @IsOptional() @IsIn(['createdAt', 'code'])
    sortBy?: string;

    @IsOptional() @IsIn(['ASC', 'DESC', 'asc', 'desc'])
    sortDir?: string;

    @IsOptional() @IsIn(['OUTGOING', 'INCOMING'], { message: 'La bandeja no es válida' })
    box?: string;

    @IsOptional() @IsIn(['SENT', 'RECEIVED_OK', 'RECEIVED_WITH_ISSUES'], { message: 'El estado no es válido' })
    status?: string;

    @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha "desde" debe ser AAAA-MM-DD' })
    from?: string;

    @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha "hasta" debe ser AAAA-MM-DD' })
    to?: string;

    @IsOptional() @IsString() @MaxLength(100)
    search?: string;
}
