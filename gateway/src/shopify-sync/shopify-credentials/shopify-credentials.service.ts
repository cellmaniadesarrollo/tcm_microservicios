import { Injectable } from '@nestjs/common';
import { UpsertShopifyCredentialGatewayDto } from '../dto/upsert-shopify-credential-gateway.dto';
import { ShopifySyncServiceClient } from '../../common/microservices/shopify-sync-service-client';


type UserCtx = { userId: string; companyId: string; branchId?: string };
type Env = 'development' | 'production';

@Injectable()
export class ShopifyCredentialsGatewayService {
    constructor(private readonly shopify: ShopifySyncServiceClient) { }

    upsert(dto: UpsertShopifyCredentialGatewayDto, user: UserCtx) {
        return this.shopify.send('shopifyCredentials.upsert', {
            companyId: user.companyId,
            userId: user.userId,
            dto,
        });
    }

    get(environment: Env, user: UserCtx) {
        return this.shopify.send('shopifyCredentials.get', {
            companyId: user.companyId,
            environment,
        });
    }

    setActive(environment: Env, isActive: boolean, user: UserCtx) {
        return this.shopify.send('shopifyCredentials.setActive', {
            companyId: user.companyId,
            userId: user.userId,
            environment,
            isActive,
        });
    }
}