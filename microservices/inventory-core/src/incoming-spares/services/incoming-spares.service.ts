import { BadRequestException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, ILike, Repository } from 'typeorm';
import { IncomingSpare, IncomingSpareStatus } from '../entities/incoming-spare.entity';

@Injectable()
export class IncomingSparesService {
    constructor(
        @InjectRepository(IncomingSpare) private readonly repo: Repository<IncomingSpare>,
    ) { }

    /** Seguro si Kafka repite el evento */
    async register(data: Partial<IncomingSpare>) {
        await this.repo.createQueryBuilder().insert().values(data).orIgnore().execute();
    }

    /** Para elegir qué repuesto se está recibiendo en el ingreso */
    findPending(companyId: string, search?: string) {
        const term = search?.trim();
        return this.repo.find({
            where: {
                companyId,
                status: IncomingSpareStatus.PENDING,
                ...(term ? { description: ILike(`%${term}%`) } : {}),
            },
            order: { createdAt: 'ASC' },
            take: 50,
        });
    }

    /** Se llama dentro de la transacción del ingreso */
    async receive(
        em: EntityManager,
        companyId: string,
        partRequestId: number,
        data: { productId: string; lotId: string; receiptId: string },
    ) {
        const res = await em.update(
            IncomingSpare,
            { partRequestId, companyId, status: IncomingSpareStatus.PENDING },
            { ...data, status: IncomingSpareStatus.RECEIVED },
        );
        if (!res.affected) {
            throw new RpcException(new BadRequestException('El repuesto ya fue recibido o no existe'));
        }
    }
}