import { IsIn, IsOptional } from 'class-validator';

export class PrintDocumentGatewayDto {
  @IsOptional()
  @IsIn(['FULL', 'MINIMAL'], { message: 'format debe ser FULL o MINIMAL' })
  format?: 'FULL' | 'MINIMAL';
}