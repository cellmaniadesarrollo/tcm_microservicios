import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReferralProfilesModule } from '../referral-profiles/referral-profiles.module';
import { ReferralWelcomeModule } from '../referral-welcome/referral-welcome.module'; // ★
import { KafkaModule } from '../kafka/kafka.module';
import { CustomerCache } from '../customers-events/entities/customer-cache.entity'; // 👈 nuevo
import { OrdersRelayController } from './orders-relay.controller';
import { OrdersRelayService } from './orders-relay.service';
import { OrdersEventsListener } from './orders-events.listener';
import { SalesRelayService } from './sales-relay.service';       // 👈 nuevo
import { SalesEventsListener } from './sales-events.listener';   // 👈 nuevo

@Module({
  imports: [
    TypeOrmModule.forFeature([CustomerCache]), // 👈 nuevo
    ReferralProfilesModule,
    ReferralWelcomeModule,
    KafkaModule,
  ],
  controllers: [OrdersRelayController],
  providers: [
    OrdersRelayService,
    OrdersEventsListener,
    SalesRelayService,     // 👈 nuevo
    SalesEventsListener,   // 👈 nuevo
  ],
  exports: [OrdersEventsListener, SalesEventsListener], // 👈 agregado SalesEventsListener
})
export class OrdersRelayModule {}