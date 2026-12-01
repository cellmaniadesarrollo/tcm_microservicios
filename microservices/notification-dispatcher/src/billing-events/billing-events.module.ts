import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MailModule } from '../mail/mail.module';
import { NotificationLog } from '../notifications/entities/notification-log.entity';
import { BillingEventsListener } from './billing-events.listener';
import { PrintDispatchService } from './print-dispatch.service';

@Module({
    imports: [TypeOrmModule.forFeature([NotificationLog]), MailModule],
    providers: [BillingEventsListener, PrintDispatchService],
    exports: [BillingEventsListener],
})
export class BillingEventsModule { }