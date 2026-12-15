import {
  BadRequestException, Controller, Delete, Get, Param, ParseIntPipe,
  ParseUUIDPipe, Patch, Post, Put, Query, Req, Body,
  ValidationPipe,
  DefaultValuePipe,
  ParseEnumPipe,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FastifyRequest } from 'fastify';
import { InventoryCoreService } from './inventory-core.service';
import { User } from '../common/auth/decorators/user.decorator';
import { Auth } from '../common/auth/decorators/auth.decorator';
import { CreateProductGatewayDto } from './dto/create-product-gateway.dto';
import { ReorderProductImagesDto } from './dto/reorder-product-images.dto';
import { parseAndProcessMultipart } from '../common/helpers/multipart-request.helper';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { UpdateProductGatewayDto } from './dto/update-product-gateway.dto';
import { SearchSaleProductsQueryDto } from './dto/search-sale-products-query.dto';
import { CreateColorDto, CreateConditionDto, CreateProductNameDto, CreateProductTypeDto, CreateProductUsageDto, CreateQualityDto, CreateSpecDefinitionDto } from './dto/create-catalog.dto';
import { Groups } from '../common/auth/decorators/groups.decorator';



const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5 MB por imagen ya convertida a WebP
export enum CatalogKey {
  TYPES = 'types', COLORS = 'colors', QUALITIES = 'qualities',
  NAMES = 'names', USAGES = 'usages', SPECS = 'specs', CONDITIONS = 'conditions',
}
const vp = () => new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });

@Controller('inventory-core')
@Auth()
export class InventoryCoreController {
  constructor(private readonly inventoryCoreService: InventoryCoreService) { }

  private ctx(user: any) {
    return { userId: user.sub, companyId: user.companyId, branchId: user.branchId };
  }

  @Get('new-data')
  async getNewData(@User() user: any) {
    return this.inventoryCoreService.getPartRequestFormOptions(this.ctx(user));
  }

  // ───────────── Productos ─────────────

  @Post('products')
  async createProduct(@Req() request: FastifyRequest, @User() user: any) {
    const { formData, files } = await parseAndProcessMultipart(request, 5 * 1024 * 1024);
    const dto = await this.buildProductDto(formData);
    return this.inventoryCoreService.createProduct(dto, files, this.ctx(user));
  }

  private async buildProductDto(formData: Record<string, string>): Promise<CreateProductGatewayDto> {
    // Campos vacíos de un formulario = no enviados
    const raw: Record<string, any> = Object.fromEntries(
      Object.entries(formData).filter(([, v]) => v !== '' && v != null),
    );

    // Booleanos: "false" no debe convertirse en true
    for (const key of ['hasTax', 'priceIncludesTax', 'billableInSales', 'billableInRepairOrders']) {
      if (raw[key] !== undefined) raw[key] = raw[key] === 'true' || raw[key] === '1';
    }

    // Arreglos: JSON '["a","b"]' o CSV "a,b"
    raw.modelIds = this.parseList(raw.modelIds);
    raw.usageIds = this.parseList(raw.usageIds);
    raw.specs = this.parseSpecs(raw.specs);

    const dto = plainToInstance(CreateProductGatewayDto, raw);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length) {
      throw new BadRequestException(errors.flatMap((e) => Object.values(e.constraints ?? {})));
    }
    return dto;
  }
  private parseSpecs(value: unknown): unknown[] | undefined {
    if (value === undefined) return undefined;
    try {
      const parsed = JSON.parse(String(value));
      if (!Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new BadRequestException('specs debe ser un arreglo JSON');
    }
  }
  private parseList(value: unknown): string[] | undefined {
    if (value === undefined) return undefined;
    const str = String(value);
    try {
      const parsed = JSON.parse(str);
      return Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
    } catch {
      return str.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  @Get('models')
  async getModels(
    @Query('brandId', ParseIntPipe) brandId: number,
    @Query('search') search?: string,
  ) {
    return this.inventoryCoreService.findModelsByBrand(brandId, search || undefined);
  }

  // ───────────── Imágenes de producto ─────────────

  @Get('products/:productId/images')
  listProductImages(
    @Param('productId', ParseUUIDPipe) productId: string,
    @User() user: any,
  ) {
    return this.inventoryCoreService.listProductImages(productId, this.ctx(user));
  }

  @Post('products/:productId/images')
  async uploadProductImages(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Req() request: FastifyRequest,
    @User() user: any,
  ) {
    const { files } = await parseAndProcessMultipart(request, MAX_IMAGE_SIZE);
    return this.inventoryCoreService.addProductImages(productId, files, this.ctx(user));
  }

  @Patch('products/:productId/images/:imageId/primary')
  setPrimaryProductImage(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @User() user: any,
  ) {
    return this.inventoryCoreService.setPrimaryProductImage(productId, imageId, this.ctx(user));
  }

  @Put('products/:productId/images/order')
  reorderProductImages(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: ReorderProductImagesDto,
    @User() user: any,
  ) {
    return this.inventoryCoreService.reorderProductImages(productId, dto.imageIds, this.ctx(user));
  }

  @Delete('products/:productId/images/:imageId')
  removeProductImage(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @User() user: any,
  ) {
    return this.inventoryCoreService.removeProductImage(productId, imageId, this.ctx(user));
  }

  @Get('products')
  listProducts(
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: ListProductsQueryDto,
    @User() user: any,
  ) {
    return this.inventoryCoreService.listProducts(query, this.ctx(user));
  }

  @Get('products/filters')
  getProductFilters(@User() user: any) {
    return this.inventoryCoreService.getProductFilters(this.ctx(user));
  }

  @Patch('products/:id')
  updateProduct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    dto: UpdateProductGatewayDto,
    @User() user: any,
  ) {
    return this.inventoryCoreService.updateProduct(id, dto, this.ctx(user));
  }

  @Delete('products/:id')
  deleteProduct(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.inventoryCoreService.deleteProduct(id, this.ctx(user));
  }

  @Get('products/:id')
  getProduct(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.inventoryCoreService.getProduct(id, this.ctx(user));
  }

  @Get('products/:id/history')
  getProductHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @User() user: any,
  ) {
    return this.inventoryCoreService.getProductHistory(id, page, limit, this.ctx(user));
  }


  @Get('products/search-sale')
  searchSaleProducts(
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: SearchSaleProductsQueryDto,
    @User() user: any,
  ) {
    // console.log('USUARIO:', this.ctx(user));
    return this.inventoryCoreService.searchSaleProducts(query, this.ctx(user));
  }
  // ───────────── Catálogos ─────────────

  @Post('catalogs/types')
  @Groups('CATALOG_MANAGER')
  createType(@Body(vp()) dto: CreateProductTypeDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.TYPES, dto, this.ctx(user));
  }
  @Post('catalogs/colors')
  @Groups('CATALOG_MANAGER')
  createColor(@Body(vp()) dto: CreateColorDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.COLORS, dto, this.ctx(user));
  }
  @Post('catalogs/qualities')
  @Groups('CATALOG_MANAGER')
  createQuality(@Body(vp()) dto: CreateQualityDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.QUALITIES, dto, this.ctx(user));
  }
  @Post('catalogs/names')
  @Groups('CATALOG_MANAGER')
  createName(@Body(vp()) dto: CreateProductNameDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.NAMES, dto, this.ctx(user));
  }
  @Post('catalogs/usages')
  @Groups('CATALOG_MANAGER')
  createUsage(@Body(vp()) dto: CreateProductUsageDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.USAGES, dto, this.ctx(user));
  }

  @Delete('catalogs/:catalog/:id')
  @Groups('CATALOG_MANAGER')
  deleteCatalogItem(
    @Param('catalog', new ParseEnumPipe(CatalogKey)) catalog: CatalogKey,
    @Param('id', ParseUUIDPipe) id: string,
    @User() user: any,
  ) {
    return this.inventoryCoreService.deleteCatalogItem(catalog, id, this.ctx(user));
  }
  @Post('catalogs/specs')
  @Groups('CATALOG_MANAGER')
  createSpec(@Body(vp()) dto: CreateSpecDefinitionDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.SPECS, dto, this.ctx(user));
  }



  @Post('catalogs/conditions')
  createCondition(@Body(vp()) dto: CreateConditionDto, @User() user: any) {
    return this.inventoryCoreService.createCatalogItem(CatalogKey.CONDITIONS, dto, this.ctx(user));
  }
}