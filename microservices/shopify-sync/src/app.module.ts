import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { HealthModule } from './health/health.module';
import { KafkaModule } from './kafka/kafka.module';
import { ProductsReplicaModule } from './products-replica/products-replica.module';
import { LotsReplicaModule } from './lots-replica/lots-replica.module';
import { CompaniesModule } from './companies/companies.module';
import { ScheduleModule } from '@nestjs/schedule';
//import { KafkaModule } from './kafka/kafka.module';
import { ShopifyCredentialsModule } from './shopify-credentials/shopify-credentials.module';
import { ShopifyClientModule } from './shopify-client/shopify-client.module';
import { ShopifyProductsModule } from './shopify-products/shopify-products.module';
import { ShopifyPublishRequestsModule } from './shopify-publish-requests/shopify-publish-requests.module';
import { AwsS3Module } from './aws-s3/aws-s3.module';
import { ShopifyOrdersModule } from './shopify-orders/shopify-orders.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST'),
        port: Number(config.get<number>('DB_PORT', 5432)),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD'),
        database: config.get<string>('DB_NAME'),
        autoLoadEntities: true,
        synchronize: true,
      }),
    }),

    // 1. Módulos de infraestructura y bases fundacionales PRIMERO
    HealthModule,
    KafkaModule,
    AwsS3Module,
    // 2. Módulos de dominio de sincronización con Shopify (a crear) 
    CompaniesModule,
    ProductsReplicaModule,
    LotsReplicaModule,
    ShopifyCredentialsModule,
    ShopifyClientModule,
    ShopifyProductsModule,
    ShopifyPublishRequestsModule,
    ShopifyOrdersModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule { }
