// dto/supplier-receipts-query.dto.ts
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class SupplierReceiptsQueryDto {
    @IsOptional() @Type(() => Number) @IsInt() @Min(1)
    page?: number;

    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
    limit?: number;
    @IsOptional()
    @IsIn(['true', 'false'])
    pending?: string;

}