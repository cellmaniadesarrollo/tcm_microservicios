import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CustomerCache } from '../customers-events/entities/customer-cache.entity';
import { ReferralWelcomeService } from '../referral-welcome/referral-welcome.service';

@Injectable()
export class SalesRelayService {
  private readonly processed = new Set<string>();

  constructor(
    @InjectRepository(CustomerCache) private readonly customerRepo: Repository<CustomerCache>,
    private readonly welcome: ReferralWelcomeService,
  ) {}

  async handleSaleCompleted(data: any): Promise<void> {
    try {
      const { id, companyId, docType, docId, customer } = data ?? {};
      if (!id || !companyId || !customer?.identification) {
        console.warn('⚠️ SALE_COMPLETED incompleto:', data);
        return;
      }
      if (this.processed.has(id)) return;
      this.processed.add(id);

      const cached = await this.customerRepo.findOne({
        where: { companyId, idNumber: customer.identification },
      });
      if (!cached) {
        console.warn(`⚠️ Cliente con cédula ${customer.identification} no está en CustomerCache`);
        return;
      }

      const result = await this.welcome.sendWelcome({
        companyId,
        customerId: String(cached.customerId),
        phone: customer.phone ?? undefined,
        email: customer.email ?? undefined,
        firstName: cached.firstName ?? customer.firstName,
        source: { type: 'PURCHASE', id: String(docId) },
      });
      console.log(`📨 Bienvenida venta ${docType} ${docId}:`, result);
    } catch (err: any) {
      console.error('❌ Error en handleSaleCompleted:', err?.message ?? err);
    }
  }
}