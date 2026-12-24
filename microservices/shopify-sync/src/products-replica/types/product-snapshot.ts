export interface ProductImageSnapshot {
    id: string;
    fileKey: string;      // KEY de S3, nunca URL firmada
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sortOrder: number;
    isPrimary: boolean;
    createdAt: string;    // ISO, ms
}
export interface ProductSpecSnapshot {
    specDefinitionId: string;
    code: string;
    name: string;
    unit: string | null;
    value: string | null;
}

export interface ProductModelSnapshot {
    id: number;
    name: string;
    brand: { id: number; name: string } | null;
    technicalCodes: string[];
}

export interface ProductSnapshot {
    id: string;
    companyId: string;
    code: number;
    sku: string;
    upc: string | null;
    name: string;
    description: string | null;
    kind: string;
    trackingMode: string;
    productTypeId: string;
    productTypeCode: string;
    productTypeName: string;
    colorId: string | null;
    colorName: string | null;
    qualityId: string | null;
    qualityName: string | null;
    models?: ProductModelSnapshot[];
    specs?: ProductSpecSnapshot[];
    status: boolean;
    defaults: {
        basePrice: string;
        hasTax: boolean;
        priceIncludesTax: boolean;
        billableInSales: boolean;
        billableInRepairOrders: boolean;
        warrantyDays: number;
    };
    images: ProductImageSnapshot[];
    createdAt: string;
    updatedAt: string;
}