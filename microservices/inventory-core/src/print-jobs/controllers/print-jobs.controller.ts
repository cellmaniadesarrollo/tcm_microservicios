// Microservicio (inventory-core)
import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { PrintJobsService } from '../services/print-jobs.service';

@Controller()
export class PrintJobsController {
    constructor(private readonly jobs: PrintJobsService) { }

    @MessagePattern({ cmd: 'list_active_print_jobs' })
    active(@Payload() { user }: any) {
        return this.jobs.active(user);
    }

    @MessagePattern({ cmd: 'retry_print_job' })
    retry(@Payload() { user, id }: any) {
        return this.jobs.retry(user, id);
    }

    @MessagePattern({ cmd: 'cancel_print_job' })
    cancel(@Payload() { user, id }: any) {
        return this.jobs.cancel(user, id);
    }

    @MessagePattern({ cmd: 'reprint_print_item' })
    reprint(@Payload() { user, id }: any) {
        return this.jobs.reprintItem(user, id);
    }

    @MessagePattern({ cmd: 'confirm_print_item' })
    confirm(@Payload() { user, id }: any) {
        return this.jobs.confirmItem(user, id);
    }

    @MessagePattern({ cmd: 'create_print_job' })
    create(@Payload() { user, dto }: any) {
        return this.jobs.createManual(user, dto);
    }
}