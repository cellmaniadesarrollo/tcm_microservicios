import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SaveDeviceReviewGatewayDto {
  @IsInt() orderId!: number;
  @IsInt() @Min(1) @Max(10) score!: number;
  @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true })
  workingTags!: string[];
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}