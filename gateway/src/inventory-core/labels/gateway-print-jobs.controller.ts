import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { User } from '../../common/auth/decorators/user.decorator';
import { Auth } from '../../common/auth/decorators/auth.decorator';
import { InventoryCoreServiceClient } from '../../common/microservices/inventory-core-service-client';
import { CreatePrintJobGatewayDto } from './dto/create-print-job.gateway.dto';

@Controller('print-jobs')
@Auth()
export class PrintJobsGatewayController {
    constructor(private readonly client: InventoryCoreServiceClient) { }

    private send(pattern: string, user: any, id?: string) {
        return this.client.send(pattern, { id, user: { userId: user.sub, companyId: user.companyId } });
    }

    @Get('active')
    active(@User() user: any) { return this.send('list_active_print_jobs', user); }

    @Post(':id/retry')
    retry(@Param('id', ParseUUIDPipe) id: string, @User() user: any) { return this.send('retry_print_job', user, id); }

    @Post(':id/cancel')
    cancel(@Param('id', ParseUUIDPipe) id: string, @User() user: any) { return this.send('cancel_print_job', user, id); }

    @Post('items/:id/reprint')
    reprint(@Param('id', ParseUUIDPipe) id: string, @User() user: any) { return this.send('reprint_print_item', user, id); }

    @Post('items/:id/confirm')
    confirm(@Param('id', ParseUUIDPipe) id: string, @User() user: any) { return this.send('confirm_print_item', user, id); }

    @Post()
    create(@Body() dto: CreatePrintJobGatewayDto, @User() user: any) {
        return this.client.send('create_print_job', { dto, user: { userId: user.sub, companyId: user.companyId } });
    }
}
