import { Injectable } from '@nestjs/common';
import { ScraperServiceClient } from './scraper-service-client';
import { CreateManualBrandDto, CreateManualModelDto, UpdateManualModelDto } from './dto/manual-catalog.dto';
type UserCtx = { userId: string; companyId: string; branchId?: string };

@Injectable()
export class CatalogScraperService {
    constructor(private readonly scraper: ScraperServiceClient) { }

    createBrand(dto: CreateManualBrandDto, user: UserCtx) {
        return this.scraper.send('create_manual_brand', { dto, user });
    }
    createModel(dto: CreateManualModelDto, user: UserCtx) {
        return this.scraper.send('create_manual_model', { dto, user });
    }
    updateModel(sourceId: string, dto: UpdateManualModelDto, user: UserCtx) {
        return this.scraper.send('update_manual_model', { sourceId, dto, user });
    }
}
