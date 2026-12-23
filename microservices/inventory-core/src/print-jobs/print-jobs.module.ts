// print-jobs.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LabelsModule } from '../labels/labels.module';   // ajusta la ruta
import { PrintJobItem } from './entities/print-job-item.entity';
import { PrintJobsController } from './controllers/print-jobs.controller';
import { PrintJobsService } from './services/print-jobs.service';


@Module({
    imports: [TypeOrmModule.forFeature([PrintJobItem]), LabelsModule],
    controllers: [PrintJobsController],
    providers: [PrintJobsService],
    exports: [PrintJobsService],
})
export class PrintJobsModule { }