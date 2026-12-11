import { ArrayMaxSize, IsArray, IsInt } from 'class-validator';

export class DeviceIntakeSoldStatusGatewayDto {
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  orderIds!: number[];
}