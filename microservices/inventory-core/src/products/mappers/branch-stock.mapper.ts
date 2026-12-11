/** Convierte filas de saldo (una por sucursal) en la respuesta para el front. */
export function mapBranchStock(rows: any[], branchNames: Map<string, string>) {
    const byBranch = new Map<string, { onHand: number; reserved: number }>();
    for (const r of rows) {
        const acc = byBranch.get(r.branchId) ?? { onHand: 0, reserved: 0 };
        acc.onHand += Number(r.onHand);
        acc.reserved += Number(r.reserved);
        byBranch.set(r.branchId, acc);
    }

    return [...byBranch]
        .map(([branchId, s]) => ({
            branchId,
            name: branchNames.get(branchId) ?? null,
            onHand: s.onHand,
            reserved: s.reserved,
            available: s.onHand - s.reserved,
        }))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
}