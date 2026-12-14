import { Module } from '@nestjs/common';
import { CatalogScraperService } from './catalog-scraper.service';
import { CatalogScraperController } from './catalog-scraper.controller';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ScraperServiceClient } from './scraper-service-client';
import { AuthModule } from '../common/auth/auth.module';

@Module({
  imports: [
    ClientsModule.register([
      {
        name: 'SCRAPER_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: ['amqp://rabbitmq:5672'],
          queue: process.env.SCRAPER_QUEUE ?? 'scraper_models_queue_sync',
          queueOptions: { durable: true },
        },
      },
    ]),
    AuthModule,
  ],
  controllers: [CatalogScraperController],
  providers: [CatalogScraperService, ScraperServiceClient],
})
export class CatalogScraperModule { }
