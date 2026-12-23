import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewStockVoucherGatewayDto {
    @IsIn(['ACCEPT', 'REJECT'], { message: 'La decisión no es válida' })
    decision!: 'ACCEPT' | 'REJECT';

    @IsOptional()
    @IsString()
    @MaxLength(500)
    note?: string;
}