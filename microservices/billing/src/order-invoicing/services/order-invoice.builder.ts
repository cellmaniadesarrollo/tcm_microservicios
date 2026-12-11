import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { LotReplica } from '../../lots-replica/entities/lot-replica.entity';
import { VatRatesService } from '../../sri-documents/services/vat-rates.service';
import { calculateTotals, LineInput, priceWithoutVat } from '../../sri-documents/helpers/totals.helper';
import { CreateInvoiceDto, InvoiceLineDto } from '../../sri-documents/dto/create-invoice.dto';
import { InvoiceEmissionRequestedDto } from '../dto/invoice-emission-requested.dto';
import { OrderServicesCatalog, ORDER_SERVICES } from './order-services.catalog';
import { BillingDataReplica } from '../../clients-replica/entities/billing-data-replica.entity';

const STD_VAT = process.env.ORDERS_STD_VAT_CODE ?? '4'; // 15%
const ZERO_VAT = '0';
const LABOR_SERVICE_CODE = 'MANO_DE_OBRA_ORDENES';

/** Id de payment_methods de órdenes -> código SRI (tabla 24). */
const PAYMENT_CODE: Record<number, string> = { 1: '01', 2: '16', 3: '19', 4: '20', 5: '20', 6: '20' };

const todayGuayaquil = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());

@Injectable()
export class OrderInvoiceBuilder {
    private readonly logger = new Logger(OrderInvoiceBuilder.name);

    constructor(
        @InjectRepository(LotReplica) private readonly lots: Repository<LotReplica>,
        @InjectRepository(BillingDataReplica) private readonly billing: Repository<BillingDataReplica>,
        private readonly vatRates: VatRatesService,
        private readonly catalog: OrderServicesCatalog,
    ) { }

    async resolveBuyer(companyId: string, billingId: string) {
        const b = await this.billing.findOne({ where: { id: billingId, companyId } });
        if (!b) throw new BadRequestException(`Cliente de facturación ${billingId} no está en la réplica`);
        if (!b.idTypeCode) throw new BadRequestException('El cliente de facturación no tiene tipo de identificación SRI');
        const name = [b.firstName, b.lastName].filter(Boolean).join(' ').trim() || b.tradeName || '';
        if (!name) throw new BadRequestException('El cliente de facturación no tiene nombre');
        return {
            buyerIdTypeCode: b.idTypeCode,
            buyerIdNumber: b.idNumber,
            buyerName: name,
            buyerAddress: b.address || undefined,
            buyerEmail: b.mainEmail || undefined,
        };
    }

    async build(req: InvoiceEmissionRequestedDto): Promise<CreateInvoiceDto> {
        const { company_id: companyId, details } = req;
        const branchId = req.branch_id ?? req.emisor?.establishment;
        if (!details?.length) throw new BadRequestException('La solicitud no trae detalles');

        const paymentCode = req.payment_method != null ? PAYMENT_CODE[req.payment_method] : undefined;
        if (!paymentCode) throw new BadRequestException(`Método de pago de la orden no soportado: ${req.payment_method}`);

        const rates = await this.vatRates.load([STD_VAT, ZERO_VAT]);
        const std = rates.get(STD_VAT);
        if (!std) throw new BadRequestException(`Tarifa de IVA ${STD_VAT} no existe o está inactiva`);

        const buyer = await this.resolveBuyer(companyId, req.emisor_id);
        const svc = await this.catalog.ensure(companyId, req.user_id);

        const codes = details.filter((d) => d.movement_id && d.batch_number != null).map((d) => d.batch_number!);
        const lots = codes.length ? await this.lots.find({ where: { companyId, code: In(codes) } }) : [];
        const lotByCode = new Map(lots.map((l) => [l.code, l]));

        // Todos los precios de órdenes incluyen IVA: aquí se convierten a precio sin IVA.
        const lines: InvoiceLineDto[] = [];
        let expectedCents = 0;
        const add = (l: {
            mainCode: string; description: string; quantity: number; priceWithTax: number;
            taxed: boolean; productId?: string; lotId?: string;
        }) => {
            expectedCents += Math.round(l.quantity * l.priceWithTax * 100);
            lines.push({
                mainCode: l.mainCode,
                description: l.description,
                quantity: l.quantity,
                unitPrice: l.taxed ? priceWithoutVat(l.priceWithTax, std.percentage) : l.priceWithTax,
                vatRateCode: l.taxed ? STD_VAT : ZERO_VAT,
                productId: l.productId,
                lotId: l.lotId,
            });
        };

        for (const d of details) {
            if (d.movement_id) {
                const lot = d.batch_number != null ? lotByCode.get(d.batch_number) : undefined;
                if (!lot) throw new BadRequestException(`Lote #${d.batch_number} no existe en la réplica`);

                add({
                    mainCode: d.sku ?? String(lot.code), description: d.product_name ?? d.sku ?? 'REPUESTO',
                    quantity: d.quantity, priceWithTax: Number(d.unit_price), taxed: lot.hasTax,
                    productId: lot.productId, lotId: lot.id,
                });

                if (d.installation_price != null && Number(d.installation_price) > 0) {
                    add({
                        mainCode: svc.labor.code,
                        description: `MANO DE OBRA`,//${d.product_name ?? d.sku ?? ''}`.trim(),
                        quantity: 1, priceWithTax: Number(d.installation_price), taxed: true,
                    });
                }
            } else if (d.service_code === LABOR_SERVICE_CODE) {
                add({
                    mainCode: svc.technical.code,
                    description: `${ORDER_SERVICES.TECHNICAL.name} - ORDEN ${req.order_id}`,
                    quantity: 1, priceWithTax: Number(d.unit_price), taxed: true,
                });
            } else {
                throw new BadRequestException(`Detalle no soportado: ${JSON.stringify(d).slice(0, 120)}`);
            }
        }

        // El pago debe cuadrar al centavo con lo que calculará createInvoice
        const inputs: LineInput[] = lines.map((l) => {
            const r = rates.get(l.vatRateCode)!;
            return { ...l, discount: 0, vatPercentage: r.percentage, vatKind: r.kind };
        });
        const totals = calculateTotals(inputs);
        const diff = Math.round(Number(totals.total) * 100) - expectedCents;
        if (diff !== 0) {
            this.logger.warn(`Orden ${req.order_id}: la factura difiere ${diff} centavo(s) de lo cobrado (${expectedCents / 100})`);
        }

        return {
            clientRequestId: `ORDER-${req.order_id}`,
            branchId,
            issueDate: todayGuayaquil(),
            ...buyer,
            lines,
            payments: [{ methodCode: paymentCode, amount: Number(totals.total) }],
            autoPrint: false,
        };
    }
}