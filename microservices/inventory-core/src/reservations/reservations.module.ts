import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CompaniesModule } from '../companies/companies.module';
import { StockModule } from '../stock/stock.module';
import { ReservationsController } from './controllers/reservations.controller';
import { ReservationRequest, StockReservation } from './entities/reservation.entity';
import { ReservationsService } from './services/reservations.service';

@Module({
    imports: [TypeOrmModule.forFeature([ReservationRequest, StockReservation]), StockModule, CompaniesModule],
    controllers: [ReservationsController],
    providers: [ReservationsService],
    exports: [ReservationsService],
})
export class ReservationsModule { }