import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InvoiceEmissionRequestedDto } from '../dto/invoice-emission-requested.dto';
import { InvoiceRequestStatus, OrderInvoiceRequest } from '../entities/order-invoice-request.entity';

@Injectable()
export class OrderInvoicingService {
    private readonly logger = new Logger(OrderInvoicingService.name);

    constructor(
        @InjectRepository(OrderInvoiceRequest) private readonly repo: Repository<OrderInvoiceRequest>,
    ) { }

    async register(dto: InvoiceEmissionRequestedDto): Promise<OrderInvoiceRequest | null> {
        console.log('🧾 [order-invoicing] Payload recibido:\n', JSON.stringify(dto, null, 2));

        const branchId = dto?.branch_id ?? dto?.emisor?.establishment;
        if (!dto?.order_id || !branchId) {
            // Reintentar no lo arregla: se descarta con log
            this.logger.error(`Payload inválido (order_id=${dto?.order_id}, branch=${branchId}), se ignora`);
            return null;
        }

        const existing = await this.repo.findOne({ where: { orderId: dto.order_id } });

        if (existing) {
            if (existing.status === InvoiceRequestStatus.ISSUED) {
                this.logger.warn(`Orden ${dto.order_id} ya tiene factura emitida, se ignora el mensaje`);
                return existing;
            }
            // Reenvío o redelivery de Kafka: se actualiza el mismo registro
            Object.assign(existing, this.toColumns(dto, branchId), {
                status: InvoiceRequestStatus.RECEIVED,
                errorMessage: null,
                receivedCount: existing.receivedCount + 1,
            });
            const saved = await this.repo.save(existing);
            console.log(`🔁 [order-invoicing] Orden ${dto.order_id} actualizada (llegada #${saved.receivedCount})`);
            return saved;
        }

        const saved = await this.repo.save(
            this.repo.create({ ...this.toColumns(dto, branchId), status: InvoiceRequestStatus.RECEIVED }),
        );
        console.log(`💾 [order-invoicing] Orden ${dto.order_id} guardada (id=${saved.id}, sucursal=${branchId})`);
        return saved;
    }

    private toColumns(dto: InvoiceEmissionRequestedDto, branchId: string) {
        return {
            orderId: dto.order_id,
            branchId,
            companyId: dto.company_id ?? null,
            billingClientId: dto.emisor_id ?? null,
            requestedByUserId: dto.user_id ?? null,
            paymentMethodId: dto.payment_method ?? null,
            typeId: dto.type_id ?? null,
            isResend: dto.is_resend ?? false,
            details: dto.details ?? [],
            rawPayload: dto,
        };
    }
}