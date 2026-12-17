import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsUUID } from 'class-validator';

export class MarkAutoSeenGatewayDto {
    @IsArray()
    @ArrayNotEmpty({ message: 'Indica al menos un vale' })
    @ArrayMaxSize(100, { message: 'Máximo 100 vales por solicitud' })
    @IsUUID('4', { each: true, message: 'Algún vale no es válido' })
    ids!: string[];
}