export interface CreateReceiptDto {
  clientRequestId: string;
  branchId: string;
  issueDate: string;
  buyerIdNumber?: string;
  buyerName?: string;
  paymentMethod: string;
  total: number;
  autoPrint?: boolean; // imprimir al crear
  customerId?: string; // NUEVO: cliente para acumular puntos
  driverId?: string;   // NUEVO: motorizado (comparte puntos)
  lines: {
    productId?: string;
    lotId?: string;
    unitId?: string;
    mainCode: string;
    batch?: string;
    description: string;
    quantity: number;
    unitPrice: number;
    discountId?: string; // del catálogo; el monto lo calcula el servidor
  }[];
  skipStock?: boolean;   // true cuando viene de pedido (usa reserva)
  orderId?: string;
}