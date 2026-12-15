import { IsIn, IsOptional } from 'class-validator';

export class PrintReceiptGatewayDto {
  @IsOptional()
  @IsIn(['FULL', 'MINIMAL', 'WARRANTY'])
  format?: 'FULL' | 'MINIMAL' | 'WARRANTY';
}