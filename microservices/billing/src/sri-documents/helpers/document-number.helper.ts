export const formatDocumentNumber = (series: string, sequence: string) =>
    `${series.slice(0, 3)}-${series.slice(3)}-${sequence}`;