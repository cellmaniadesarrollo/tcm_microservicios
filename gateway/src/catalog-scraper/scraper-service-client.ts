import {
    BadRequestException, ConflictException, Inject, Injectable, NotFoundException,
    ServiceUnavailableException, UnauthorizedException
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable()
export class ScraperServiceClient {
    constructor(@Inject('SCRAPER_SERVICE') private readonly client: ClientProxy) { }

    async send<T = any>(cmd: string, data: Record<string, unknown>): Promise<T> {
        try {
            return await firstValueFrom(
                this.client
                    .send<T>({ cmd }, { ...data, internalToken: process.env.INTERNAL_SECRET })
                    .pipe(timeout(20_000)),
            );
        } catch (e: any) {
            const msg: string = typeof e === 'string' ? e : e?.message ?? '';
            if (msg.startsWith('validation:')) throw new BadRequestException(msg.slice(11).trim());
            if (msg.startsWith('not_found:')) throw new NotFoundException(msg.slice(10).trim());
            if (msg.startsWith('conflict:')) throw new ConflictException(msg.slice(9).trim());
            if (msg === 'unauthorized') throw new UnauthorizedException('Token interno inválido');
            throw new ServiceUnavailableException('Servicio de catálogo no disponible');
        }
    }
}