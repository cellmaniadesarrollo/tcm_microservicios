export class InvoiceLineDto {
  mainCode!: string;
  description!: string;
  quantity!: number;
  unitPrice!: number;      // SIN IVA
  discountId?: string;
  vatRateCode!: string;    // código del catálogo sri_vat_rate
  productId?: string;
  lotId?: string;
  unitId?: string;
}

export class InvoicePaymentDto {
  methodCode!: string;     // 01, 15, 16, 17, 18, 19, 20, 21
  amount!: number;
  term?: number;
  timeUnit?: string;
}

export class CreateInvoiceDto {
  clientRequestId!: string;
  branchId!: string;
  emissionPointId?: string;
  issueDate!: string;      // YYYY-MM-DD
  orderId?: string;

  customerId?: string;     // NUEVO: cliente para acumular puntos
  driverId?: string;       // NUEVO: motorizado (comparte puntos)

  buyerIdTypeCode!: string;
  buyerIdNumber!: string;
  buyerName!: string;
  buyerAddress?: string;
  buyerEmail?: string;

  lines!: InvoiceLineDto[];
  payments!: InvoicePaymentDto[];
  tip?: number;
  autoPrint?: boolean;
}