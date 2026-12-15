import { Body, Controller, Param, Patch, Post, ValidationPipe } from '@nestjs/common';
import { CatalogScraperService } from './catalog-scraper.service';
import { CreateManualBrandDto, CreateManualModelDto, UpdateManualModelDto } from './dto/manual-catalog.dto';
import { User } from '../common/auth/decorators/user.decorator';
import { Auth } from '../common/auth/decorators/auth.decorator';
const vp = () => new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });

@Controller('catalog-scraper')
@Auth()
export class CatalogScraperController {
  constructor(private readonly service: CatalogScraperService) { }

  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  @Post('brands')
  createBrand(@Body(vp()) dto: CreateManualBrandDto, @User() user: any) {
    return this.service.createBrand(dto, this.ctx(user));
  }

  @Post('models')
  createModel(@Body(vp()) dto: CreateManualModelDto, @User() user: any) {
    return this.service.createModel(dto, this.ctx(user));
  }

  @Patch('models/:sourceId')
  updateModel(@Param('sourceId') sourceId: string, @Body(vp()) dto: UpdateManualModelDto, @User() user: any) {
    return this.service.updateModel(sourceId, dto, this.ctx(user));
  }
}
