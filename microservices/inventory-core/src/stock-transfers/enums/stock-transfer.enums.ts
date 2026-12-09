// src/stock-transfers/enums/stock-transfer.enums.ts

export enum TransferStatus {
    SENT = 'SENT',                                  // enviada (el stock ya está en el destino)
    RECEIVED_OK = 'RECEIVED_OK',                    // llegó bien
    RECEIVED_WITH_ISSUES = 'RECEIVED_WITH_ISSUES',  // al menos una línea con novedad
}

export enum ReceptionStatus {
    OK = 'OK',
    WITH_ISSUE = 'WITH_ISSUE',
}

/** Momento en que se tomó la foto. */
export enum TransferPhotoStage {
    SEND = 'SEND',
    RECEIVE = 'RECEIVE',
}