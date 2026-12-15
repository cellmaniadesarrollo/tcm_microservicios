/** Payload RPC que llega desde el gateway. */
export interface CheckPaymentPayload {
  internalToken?: string;
  companyId: string;
  documentType: 'INVOICE' | 'RECEIPT';
  documentId: string;
  notes?: string | null;
  userId: string;
  userName: string;
}

export const PAYMENT_CHECK_DOC_TYPES = ['INVOICE', 'RECEIPT'] as const;