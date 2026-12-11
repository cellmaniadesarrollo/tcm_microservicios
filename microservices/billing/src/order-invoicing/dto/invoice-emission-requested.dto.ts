export interface InvoiceEmissionLineDto {
    movement_id?: string;
    service_code?: string;
    quantity: number;
    discount: number;
    unit_price: number;
    origin?: string;
    installation_price?: number | null;
    sku?: string;
    batch_number?: number;
    product_name?: string;
}

export interface InvoiceEmissionRequestedDto {
    order_id: number;
    branch_id: string;
    company_id: string;
    emisor_id: string;            // ID del cliente de facturación
    user_id: string;
    emisor: { establishment: string };
    payment_method: number | null;
    type_id: string;
    details: InvoiceEmissionLineDto[];
    is_resend?: boolean;
}