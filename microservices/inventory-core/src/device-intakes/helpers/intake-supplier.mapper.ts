import { CreateSupplierPayload } from '../../suppliers/dto/create-supplier.payload';
import { IdentificationType } from '../../suppliers/enums/supplier.enums';

/** Datos de la persona que vende el equipo; los arma el gateway desde órdenes. */
export interface IntakeSupplierData {
    identificationType: IdentificationType;
    identificationNumber: string;
    name: string;
    address: string;
    phone?: string | null;
    email?: string | null;
}

export function toSupplierPayload(d: IntakeSupplierData, ecuadorId: string): CreateSupplierPayload {
    return {
        identificationType: d.identificationType,
        identificationNumber: d.identificationNumber.trim(),
        businessName: d.name.trim(),
        tradeName: 'N/A',
        countryId: ecuadorId,
        address: d.address.trim(),
        phone: d.phone?.trim() || undefined,
        email: d.email?.trim() || undefined,
    };
}