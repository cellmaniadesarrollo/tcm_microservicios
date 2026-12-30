import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomersEventsModule } from './customers-events/customers-events.module';
import { UsersEmployeesEventsModule } from './users-employees-events/users-employees-events.module';
import { OrderWorkflowModule } from './order-workflow/order-workflow.module';
import { DevicesModule } from './devices/devices.module';
import { CatalogsModule } from './catalogs/catalogs.module';
import { CompaniesModule } from './companies/companies.module';
import { OrderFindingsModule } from './order-findings/order-findings.module';
import { AwsS3Service } from './aws-s3/aws-s3.service';
import { AwsS3Module } from './aws-s3/aws-s3.module';
import { NotificationsModule } from './notifications/notifications.module';
import { KafkaModule } from './kafka/kafka.module';
import { HealthModule } from './health/health.module';
import { KafkaListenersOrchestrator } from './kafka/kafka-listeners.orchestrator';
import { SearchHistoryModule } from './search-history/search-history.module';
import { OrderPotentialPurchaseModule } from './order-potential-purchase/order-potential-purchase.module';
import { InventoryItemsModule } from './inventory-items/inventory-items.module';
import { SpareAssignmentsModule } from './spare-assignments/spare-assignments.module';
import { ReportingHubModule } from './reporting-hub/reporting-hub.module';
import { OrderValidationLockModule } from './order-validation-lock/order-validation-lock.module';
import { OrderExtrasModule } from './order-extras/order-extras.module';
import { InvoicesModule } from './invoices/invoices.module';
import { OrderPartRequestModule } from './order-part-request/order-part-request.module';
import { OrderDiscountsModule } from './order-discounts/order-discounts.module';
import { PrintEndpointsModule } from './print-endpoints/print-endpoints.module';
import { PurchaseLeadModule } from './purchase-lead/purchase-lead.module';
import { DevicePurchasesModule } from './device-purchases/device-purchases.module';
import { DeviceIntakesModule } from './device-intakes/device-intakes.module';
import { OrderPartSwapsModule } from './order-part-swaps/order-part-swap.module';
import { SalesOrderRequestsModule } from './sales-order-requests/sales-order-requests.module';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '5432'),
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      autoLoadEntities: true,
      synchronize: true,
    }), InvoicesModule, CustomersEventsModule, UsersEmployeesEventsModule, OrderWorkflowModule, DevicesModule, CatalogsModule, CompaniesModule, OrderFindingsModule, AwsS3Module, NotificationsModule, ReportingHubModule,
    HealthModule,
    OrderExtrasModule,
    SearchHistoryModule,
    OrderPotentialPurchaseModule,
    InventoryItemsModule,
    SpareAssignmentsModule,

    KafkaModule,

    OrderValidationLockModule,

    OrderPartRequestModule,

    OrderDiscountsModule,
    PrintEndpointsModule,
    PurchaseLeadModule,
    DevicePurchasesModule,
    DeviceIntakesModule,
    OrderPartSwapsModule,
    SalesOrderRequestsModule
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule { }
