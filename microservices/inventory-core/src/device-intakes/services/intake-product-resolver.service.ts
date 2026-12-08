import { BadRequestException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import { Product } from '../../products/entities/product.entity';
import { ProductsService } from '../../products/products.service';

@Injectable()
export class IntakeProductResolver {
    constructor(
        private readonly dataSource: DataSource,
        private readonly products: ProductsService,
    ) { }

    /** Busca el producto (nombre + tipo + modelo + color + calidad). Si no existe, lo crea. */
    async resolve(
        companyId: string, userId: string,
        p: { productNameId: string; productTypeId: string; modelId: number; colorId?: string; qualityId?: string; usageIds: string[]; basePrice: number },
    ): Promise<string> {
        const found = await this.dataSource.manager.findOne(Product, {
            where: {
                companyId,
                productNameId: p.productNameId,
                productTypeId: p.productTypeId,
                status: true,
                compatibleModels: { modelId: p.modelId },
                ...(p.colorId ? { colorId: p.colorId } : {}),
                ...(p.qualityId ? { qualityId: p.qualityId } : {}),
            },
            select: { id: true },
        });
        if (found) return found.id;

        const created = await this.products.create(
            {
                productNameId: p.productNameId,
                productTypeId: p.productTypeId,
                colorId: p.colorId,
                qualityId: p.qualityId,
                modelIds: [p.modelId],
                usageIds: p.usageIds,
                basePrice: p.basePrice,
            },
            companyId,
            userId,
        );
        return created.id;
    }
}