export interface UserCtx {
    userId: string;
    companyId: string;
    branchId: string;
}

export class ReservationLineDto {
    orderLineId!: string;
    productId!: string;
    quantity!: number;
    lotId?: string;
}

export class CreateReservationDto {
    orderId!: string;
    lines!: ReservationLineDto[];
}