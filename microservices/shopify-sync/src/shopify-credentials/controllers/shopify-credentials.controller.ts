import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { InternalAuthInterceptor } from '../../interceptors/internal-auth.interceptor';
import { ShopifyCredentialsService } from '../services/shopify-credentials.service';
import { UpsertShopifyCredentialDto } from '../dto/upsert-shopify-credential.dto';

/** Enmascara secretos antes de loguear */
function safe(d: any) {
    if (!d) return d;
    const { internalToken, dto, ...rest } = d;
    return {
        ...rest,
        internalToken: internalToken ? '***' : undefined,
        dto: dto && {
            ...dto,
            adminAccessToken: dto.adminAccessToken ? '***' : undefined,
            webhookSecret: dto.webhookSecret ? '***' : undefined,
            storefrontToken: dto.storefrontToken ? '***' : undefined,
        },
    };
}

@Controller()
@UseInterceptors(InternalAuthInterceptor)
export class ShopifyCredentialsController {
    private readonly logger = new Logger(ShopifyCredentialsController.name);

    constructor(private readonly service: ShopifyCredentialsService) { }

    @MessagePattern({ cmd: 'shopifyCredentials.upsert' })
    upsert(@Payload() d: { companyId: string; userId: string; dto: UpsertShopifyCredentialDto }) {

        return this.service.upsert(d.companyId, d.dto);
    }

    @MessagePattern({ cmd: 'shopifyCredentials.get' })
    get(@Payload() d: { companyId: string }) {
        this.logger.debug(`📥 get recibido ${JSON.stringify(safe(d))}`);
        return this.service.getPublic(d.companyId);
    }

    @MessagePattern({ cmd: 'shopifyCredentials.setActive' })
    setActive(@Payload() d: { companyId: string; isActive: boolean }) {

        return this.service.setActive(d.companyId, d.isActive);
    }
}