import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class TransferBetweenOrdersGatewayDto {
    @IsUUID('4') clientRequestId!: string;
    @IsUUID('4') originLineId!: string;
    @Type(() => Number) @IsInt() @Min(1) receiverOrderId!: number;
    @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) quantity?: number;
}