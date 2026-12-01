import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { ShopifyCredentialsService } from '../../shopify-credentials/services/shopify-credentials.service';
import { ShopifyEnvironment } from '../../shopify-credentials/entities/shopify-credential.entity';


@Injectable()
export class ShopifyGraphqlService {
    constructor(private readonly creds: ShopifyCredentialsService) { }

    async request<T = any>(
        companyId: string,
        environment: ShopifyEnvironment,
        query: string,
        variables: Record<string, unknown> = {},
    ): Promise<T> {
        let c;
        try {
            c = await this.creds.getDecrypted(companyId, environment);
        } catch (e) {
            // getDecrypted lanza excepciones HTTP; en un handler RPC hay que envolverlas
            if (e instanceof HttpException) throw new RpcException(e);
            throw e;
        }

        const res = await fetch(`https://${c.shopDomain}/admin/api/${c.apiVersion}/graphql.json`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Shopify-Access-Token': c.adminAccessToken,
            },
            body: JSON.stringify({ query, variables }),
        });

        if (!res.ok) {
            throw new RpcException(new BadRequestException(`Shopify respondió HTTP ${res.status}`));
        }
        const json: any = await res.json();
        if (json.errors?.length) {
            throw new RpcException(
                new BadRequestException(`Shopify: ${json.errors.map((e: any) => e.message).join('; ')}`),
            );
        }
        return json.data as T;
    }
}