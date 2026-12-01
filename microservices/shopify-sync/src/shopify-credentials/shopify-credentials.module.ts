import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShopifyCredential } from './entities/shopify-credential.entity';
import { ShopifyCredentialsController } from './controllers/shopify-credentials.controller';
import { ShopifyCredentialsService } from './services/shopify-credentials.service';
import { CredentialsCryptoService } from './services/credentials-crypto.service';

@Module({
    imports: [TypeOrmModule.forFeature([ShopifyCredential])],
    controllers: [ShopifyCredentialsController],
    providers: [ShopifyCredentialsService, CredentialsCryptoService],
    exports: [ShopifyCredentialsService], // lo usará el futuro shopify-client
})
export class ShopifyCredentialsModule { }
