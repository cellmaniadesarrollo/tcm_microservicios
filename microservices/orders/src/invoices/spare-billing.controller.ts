import { Controller } from "@nestjs/common";
import { SpareBillingService } from "./spare-billing.service";
import { Ctx, EventPattern, MessagePattern, Payload, RmqContext, RpcException } from "@nestjs/microservices";

@Controller()
export class SpareBillingController {
    constructor(private readonly service: SpareBillingService) { }

    @MessagePattern({ cmd: 'check_post_delivery_billing' })
    async check(@Payload() p: any, @Ctx() ctx: RmqContext) {
        try {
            await this.service.prepare(p.orderId, p.companyId, p.value);
            return { allowed: true };
        } catch (e: any) {
            return { allowed: false, reason: e.message };
        } finally {
            ctx.getChannelRef().ack(ctx.getMessage());
        }
    }

    @EventPattern('spare.billing.requested')
    async requested(@Payload() data: any, @Ctx() ctx: RmqContext) {
        const channel = ctx.getChannelRef();
        try {
            await this.service.receive(data);
            channel.ack(ctx.getMessage());
        } catch (e: any) {
            console.warn(`⚠️ Factura post-entrega orden ${data.orderId}: ${e.message}`);
            if (e instanceof RpcException) channel.ack(ctx.getMessage()); // regla de negocio: reenvío manual
            else channel.nack(ctx.getMessage(), false, true);
        }
    }
}