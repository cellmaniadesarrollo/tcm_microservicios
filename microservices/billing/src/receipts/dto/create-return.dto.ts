export interface CreateReturnDto {
  clientRequestId: string;
  relatedReceiptId: string;
  issueDate: string; // YYYY-MM-DD
  lines?: { sourceLineId: string; quantity: number }[]; // sin líneas = devolver todo lo pendiente
}