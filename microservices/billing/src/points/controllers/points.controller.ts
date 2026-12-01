import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { PointsService } from '../services/points.service';

@Controller('points')
export class PointsController {
  constructor(private readonly points: PointsService) {}

  @Get('companies/:companyId/beneficiaries/:beneficiaryId/balance')
  async balance(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('beneficiaryId', ParseUUIDPipe) beneficiaryId: string,
  ) {
    return { balance: await this.points.getBalance(companyId, beneficiaryId) };
  }

  @Get('companies/:companyId/beneficiaries/:beneficiaryId/history')
  history(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('beneficiaryId', ParseUUIDPipe) beneficiaryId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.points.getHistory(
      companyId,
      beneficiaryId,
      Number(limit) || 50,
      Number(offset) || 0,
    );
  }
}