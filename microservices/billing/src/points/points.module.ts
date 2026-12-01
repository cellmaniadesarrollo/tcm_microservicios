import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PointsRule } from './entities/points-rule.entity';
import { PointsLedger } from './entities/points-ledger.entity';
import { PointsService } from './services/points.service';
import { PointsController } from './controllers/points.controller';

@Module({
  imports: [TypeOrmModule.forFeature([PointsRule, PointsLedger])],
  controllers: [PointsController],
  providers: [PointsService],
  exports: [PointsService],
})
export class PointsModule {}