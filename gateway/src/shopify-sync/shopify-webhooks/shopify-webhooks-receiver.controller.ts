import {
    BadRequestException, Controller, Headers, HttpCode, Param, ParseUUIDPipe, Post, RawBodyRequest, Req,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { Public } from '../../common/auth/decorators/public.decorator';
import { ShopifyWebhooksGatewayService } from './shopify-webhooks.service';

@Controller('shopify/webhooks')
export class ShopifyWebhooksReceiverController {
    constructor(private readonly service: ShopifyWebhooksGatewayService) { }

    @Post('incoming/:credentialId')
    @Public()
    @HttpCode(200)
    receive(
        @Param('credentialId', ParseUUIDPipe) credentialId: string,
        @Headers() h: Record<string, string>,
        @Req() req: RawBodyRequest<FastifyRequest>,
    ) {
        if (!req.rawBody) throw new BadRequestException('Sin cuerpo');
        return this.service.receive({
            credentialId,
            topic: h['x-shopify-topic'],
            shopDomain: h['x-shopify-shop-domain'],
            eventId: h['x-shopify-event-id'] ?? h['x-shopify-webhook-id'],
            hmac: h['x-shopify-hmac-sha256'],
            rawBody: req.rawBody.toString('base64'),
        });
    }
}