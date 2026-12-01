import { Module } from '@nestjs/common';
import { ShopifyCredentialsModule } from '../shopify-credentials/shopify-credentials.module';
import { ShopifyGraphqlService } from './services/shopify-graphql.service';

@Module({
    imports: [ShopifyCredentialsModule],
    providers: [ShopifyGraphqlService],
    exports: [ShopifyGraphqlService],
})
export class ShopifyClientModule { }
