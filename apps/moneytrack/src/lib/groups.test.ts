import { describe, expect, it } from "vitest";
import { equalShares, forWhom, isEqualSplit, netByMember, settle, sharesMatch, statementText } from "./groups";
import type { GroupEntry } from "./supabase/types";

const L = "luis", A = "ana", M = "mama";
const two = [{ id: L, name: "Luis" }, { id: A, name: "Ana" }];
const three = [...two, { id: M, name: "Mamá" }];
let n = 0;
const e = (p: Partial<GroupEntry>): GroupEntry => ({
  id: String(++n), group_id: "g", type: "expense", amount: 0, currency: "CRC", occurred_on: "2026-12-10", concept: "x", note: null,
  paid_by: L, paid_to: null, shares: {}, created_by: null, updated_by: null, created_at: `2026-12-10T00:00:${String(n % 60).padStart(2, "0")}Z`, updated_at: "", deleted_at: null, ...p,
});
const both = (amount: number, paid_by = L, extra: Partial<GroupEntry> = {}) => e({ amount, paid_by, shares: equalShares(amount, [L, A], "CRC"), ...extra });

// El mes de ejemplo: tarjeta de Luis, compras para los dos, solo para él y solo para ella.
const month = [
  both(200_000, L, { concept: "Súper", occurred_on: "2026-12-02" }),
  e({ amount: 15_000, shares: { [L]: 15_000 }, concept: "Pastillas", occurred_on: "2026-12-05" }),
  e({ amount: 20_000, shares: { [A]: 20_000 }, concept: "Ropa", occurred_on: "2026-12-08" }),
];

describe("gastos compartidos", () => {
  it("ella debe la mitad de lo de los dos más lo suyo; lo que era solo para mí no cuenta", () => {
    expect(settle(month)).toEqual([{ from: A, to: L, amount: 120_000, currency: "CRC" }]);
  });

  it("su depósito la deja en cero y lo que ella paga de los dos se resta", () => {
    const pay = e({ type: "payment", amount: 120_000, paid_by: A, paid_to: L });
    expect(settle([...month, pay])).toEqual([]);
    expect(settle([...month, both(30_000, A)])[0].amount).toBe(105_000);
  });

  it("si paga de más, la deuda se voltea", () => {
    expect(settle([both(100, L), e({ type: "payment", amount: 80, paid_by: A, paid_to: L })])).toEqual([{ from: L, to: A, amount: 30, currency: "CRC" }]);
  });

  it("entre tres, simplifica quién le paga a quién", () => {
    const list = [
      e({ amount: 90, paid_by: L, shares: equalShares(90, [L, A, M], "CRC") }),
      e({ amount: 30, paid_by: A, shares: { [M]: 30 } }),
    ];
    expect(settle(list)).toEqual([{ from: M, to: L, amount: 60, currency: "CRC" }]);
  });

  it("no mezcla monedas e ignora eliminados", () => {
    const list = [both(100), e({ amount: 10, currency: "USD", paid_by: A, shares: { [L]: 10 } }), both(999, L, { deleted_at: "x" })];
    expect(settle(list)).toEqual([
      { from: A, to: L, amount: 50, currency: "CRC" },
      { from: L, to: A, amount: 10, currency: "USD" },
    ]);
    expect([...netByMember(list, "CRC").values()].reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("reparte sin perder céntimos", () => {
    expect(equalShares(100, [L, A, M], "CRC")).toEqual({ [L]: 34, [A]: 33, [M]: 33 });
    expect(equalShares(10, [L, A, M], "USD")).toEqual({ [L]: 3.34, [A]: 3.33, [M]: 3.33 });
    for (const amount of [0.01, 0.1, 33.33, 1234.57]) expect(sharesMatch(equalShares(amount, [L, A, M], "USD"), amount)).toBe(true);
    expect(isEqualSplit({ [L]: 34, [A]: 33 })).toBe(true);
    expect(isEqualSplit({ [L]: 70, [A]: 30 })).toBe(false);
  });

  it("describe para quién era", () => {
    expect(forWhom({ [L]: 1, [A]: 1 }, two)).toBe("para los dos");
    expect(forWhom({ [A]: 1, [L]: 0 }, two)).toBe("solo para Ana");
    expect(forWhom({ [L]: 1, [M]: 1 }, three)).toBe("para Luis y Mamá");
  });

  it("arma el resumen con saldo anterior, gastos, pagos y cierre", () => {
    const list = [both(10_000, L, { occurred_on: "2026-11-20" }), ...month, e({ type: "payment", amount: 5_000, paid_by: A, paid_to: L, occurred_on: "2026-12-01" }), both(1, L, { occurred_on: "2027-01-01" })];
    const text = statementText("Casa", list, two, "2026-12-01", "2026-12-31");
    expect(text).toContain("Saldo anterior:\nAna le debe a Luis: ₡5.000");
    expect(text).toContain("05/12 Pastillas: ₡15.000 (pagó Luis, solo para Luis)");
    expect(text).toContain("Parte de Ana: ₡120.000");
    expect(text).toContain("01/12 Ana le pagó a Luis: ₡5.000");
    expect(text).toMatch(/\*Ana le debe a Luis: ₡120\.000\*$/);
  });
});
