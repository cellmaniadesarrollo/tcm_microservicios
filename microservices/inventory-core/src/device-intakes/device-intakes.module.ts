import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { CompaniesModule } from '../companies/companies.module';
import { OutboxModule } from '../outbox/outbox.module';
import { OrderReplica } from '../orders-relay/entities/order-replica.entity';
import { ProductName } from '../product-catalogs/entities/product-name.entity';
import { ProductsModule } from '../products/products.module';
import { StockUnit } from '../stock/entities/stock-unit.entity';
import { StockUnitSerial } from '../stock/entities/stock-unit-serial.entity';
import { DeviceIntakesController } from './controllers/device-intakes.controller';
import { DeviceIntake } from './entities/device-intake.entity';
import { DeviceIntakeItem } from './entities/device-intake-item.entity';
import { IntakeComponent } from './entities/intake-component.entity';
import { DeviceIntakeStockService } from './services/device-intake-stock.service';
import { DeviceIntakesService } from './services/device-intakes.service';
import { IntakeProductResolver } from './services/intake-product-resolver.service';
import { IntakeSupplierService } from './services/intake-supplier.service';
import { SuppliersModule } from '../suppliers/suppliers.module';
import { StockModule } from '../stock/stock.module';
import { SequencesModule } from '../common/sequences/sequences.module';
import { AwsS3Module } from '../aws-s3/aws-s3.module';

@Module({
    imports: [
        TypeOrmModule.forFeature([
            DeviceIntake,
            DeviceIntakeItem,
            IntakeComponent,
            ProductName,       // join en listComponents
            OrderReplica,      // el servicio la lee dentro de la transacción
            StockUnit,
            StockUnitSerial,
            // + Lot, StockBalance, StockMovement cuando cerremos el stock
        ]),
        AuditLogModule,
        CompaniesModule,
        OutboxModule,
        ProductsModule,        // ProductsService para el resolver
        SuppliersModule,       // IntakeSupplierService para el resolver
        StockModule,
        SequencesModule,
        AwsS3Module,
    ],
    controllers: [DeviceIntakesController],
    providers: [DeviceIntakesService, DeviceIntakeStockService, IntakeProductResolver, IntakeSupplierService],
})
export class DeviceIntakesModule { }