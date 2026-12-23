import { IsBoolean, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

export class FulfillShopifyOrderDto {
    @IsOptional() @IsString() @MaxLength(100) trackingNumber?: string;
    @IsOptional() @IsString() @MaxLength(100) trackingCompany?: string;
    @IsOptional() @IsUrl({ require_protocol: true }) @MaxLength(500) trackingUrl?: string;
    @IsOptional() @IsBoolean() notifyCustomer?: boolean;
}