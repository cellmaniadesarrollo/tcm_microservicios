//microservices\orders\src\order-workflow\order-workflow.module.ts
import { Module } from '@nestjs/common';
import { OrderWorkflowService } from './order-workflow.service';
import { OrderWorkflowController } from './order-workflow.controller';
import { Order } from './entities/order.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserEmployeeCache } from '../users-employees-events/entities/user_employee_cache.entity';
import { Device } from '../devices/entities/device.entity';
import { OrderStatusHistory } from './entities/order_status_history.entity';
import { OrderDelivery } from './entities/order-delivery.entity';
import { PaymentMethod } from './entities/payment-method.entity';
import { PaymentType } from './entities/payment-type.entity';
import { OrderPayment } from './entities/order-payment.entity';
import { PaymentCatalogSeederService } from './payment-catalog-seeder.service';
import { AwsS3Module } from '../aws-s3/aws-s3.module';
import { Attachment } from '../order-findings/entities/attachment.entity';
import { OrderNote } from './entities/order-note.entity';
import { OrderNoteLog } from './entities/order-note-log.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersEmployeesEventsModule } from '../users-employees-events/users-employees-events.module';
import { BroadcastModule } from '../broadcast/broadcast.module';
import { SearchHistoryModule } from '../search-history/search-history.module';
import { DevicesModule } from '../devices/devices.module';
import { OrderShipping } from './entities/order-shipping.entity';
import { OrderShippingService } from './order-shipping.service';
import { OrderPotentialPurchase } from '../order-potential-purchase/entities/order-potential-purchase.entity';
import { SpareAssignment } from '../spare-assignments/entities/spare-assignment.entity';
import { OrderValidationLockModule } from '../order-validation-lock/order-validation-lock.module';
import { OrderPriceAgreement } from './entities/order-price-agreement.entity';
import { InvoicesModule } from '../invoices/invoices.module';
import { WarehousePayment } from './entities/warehouse-payment.entity';
import { OrderExtraService } from '../order-extras/entities/order-extra-service.entity';
import { OrderPendingProduct } from '../order-extras/entities/order-pending-product.entity';
import { PartRequest } from '../order-part-request/entities/part-request.entity';
import { OrderPaymentsListService } from './order-payments-list.service';
import { OrderTotalsService } from './order-totals/order-totals.service';
import { OrderPartRequestModule } from '../order-part-request/order-part-request.module';
import { DeviceReview } from './entities/device-review.entity';

@Module({
  imports: [UsersEmployeesEventsModule, NotificationsModule, AwsS3Module,
    TypeOrmModule.forFeature([Order, UserEmployeeCache, Device, OrderStatusHistory,
      OrderStatusHistory, OrderDelivery, PaymentMethod, PaymentType, OrderPayment,
      Attachment, OrderNote, OrderNoteLog, OrderShipping, OrderPotentialPurchase,
      SpareAssignment, OrderPriceAgreement, WarehousePayment, OrderExtraService,
      OrderPendingProduct, PartRequest, DeviceReview
    ]),
    BroadcastModule, SearchHistoryModule, DevicesModule, OrderValidationLockModule, InvoicesModule, OrderPartRequestModule],
  controllers: [OrderWorkflowController],
  providers: [OrderWorkflowService, PaymentCatalogSeederService, OrderShippingService, OrderPaymentsListService, OrderTotalsService],

  exports: [OrderWorkflowService],
})
export class OrderWorkflowModule { }
