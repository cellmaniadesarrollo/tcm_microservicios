import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CheckPaymentGatewayDto {
  @IsIn(['INVOICE', 'RECEIPT'])
  documentType!: 'INVOICE' | 'RECEIPT';

  @IsUUID()
  documentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}