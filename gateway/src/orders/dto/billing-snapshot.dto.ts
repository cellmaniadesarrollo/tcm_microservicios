import { IsOptional, IsString, MaxLength } from 'class-validator';

export class BillingSnapshotDto {
  @IsOptional()
  @IsString()
  @MaxLength(24)
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  idNumber?: string;
}