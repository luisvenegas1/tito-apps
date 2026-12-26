import { describe, expect, it } from "vitest";
import { convert, formatByCurrency, formatMoney, parseAmount } from "./money";
import { hasRateNear, rateFor, toBase } from "./rates";
import { parseHacienda, todayInCostaRica } from "../../supabase/functions/sync-rates/parse";
import { monthSummary, pctChange } from "./summary";
import { balances, ledgerRows, periodTotals } from "./ledger";
import { paymentState, paymentStateLabel } from "./payments";
import { addMonths, monthLabel, monthRange } from "./dates";
import { parseCSV, toCSV } from "./csv";
import { errorMessage } from "./errors";
import type { SharedEntry } from "./supabase/types";

describe("money", () => {
  it("formatea colones sin decimales y dólares con dos", () => {
    expect(formatMoney(185000, "CRC")).toBe("₡185.000");
    expect(formatMoney(42.5, "USD")).toBe("$42,50");
    expect(formatMoney(-1500, "CRC")).toBe("−₡1.500");
    expect(formatMoney(1500, "CRC", { sign: true })).toBe("+₡1.500");
    expect(formatMoney(10, "EUR")).toBe("€10,00");
  });

  it("interpreta montos escritos de varias formas", () => {
    expect(parseAmount("15000")).toBe(15000);
    expect(parseAmount("15.000")).toBe(15000);
    expect(parseAmount("15,000")).toBe(15000);
    expect(parseAmount("1.250.000")).toBe(1250000);
    expect(parseAmount("42,5")).toBe(42.5);
    expect(parseAmount("42.50")).toBe(42.5);
    expect(parseAmount("₡ 3.200")).toBe(3200);
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount("")).toBeNull();
  });

  it("convierte pasando por colones", () => {
    const per = (c: string) => (c === "USD" ? 500 : c === "EUR" ? 550 : 1);
    expect(convert(10, "USD", "CRC", per)).toBe(5000);
    expect(convert(5000, "CRC", "USD", per)).toBe(10);
    expect(convert(10, "EUR", "USD", per)).toBe(11);
    expect(convert(7, "CRC", "CRC", per)).toBe(7);
  });

  it("muestra saldos por moneda", () => {
    expect(formatByCurrency({ CRC: 185000, USD: 42, EUR: 5 })).toBe("₡185.000 · $42,00 · €5,00");
    expect(formatByCurrency({})).toBe("₡0");
  });
});

describe("tipo de cambio", () => {
  const rates = [
    { currency: "USD" as const, buy: 510, sell: 520, valid_from: "2026-01-01" },
    { currency: "USD" as const, buy: 452, sell: 466, valid_from: "2026-06-01" },
    { currency: "EUR" as const, buy: 520, sell: 530, valid_from: "2026-01-01" },
  ];
  it("usa el vigente en la fecha del movimiento y el lado correcto", () => {
    expect(rateFor("2026-03-15", "USD", rates, "sell")).toBe(520);
    expect(rateFor("2026-06-01", "USD", rates, "buy")).toBe(452);
    expect(rateFor("2025-12-01", "USD", rates, "sell")).toBe(520); // antes del primero: el más antiguo
    expect(toBase(10, "USD", "2026-07-01", "CRC", rates, "sell")).toBe(4660); // gasto: venta
    expect(toBase(10, "USD", "2026-07-01", "CRC", rates, "buy")).toBe(4520); // ingreso: compra
    expect(toBase(10, "EUR", "2026-07-01", "CRC", rates)).toBe(5300);
  });

  it("sabe si tiene un TC confiable para una fecha", () => {
    const r = [
      { currency: "USD" as const, buy: 454, sell: 458, valid_from: "2026-09-25", source: "bccr" as const },
    ];
    expect(hasRateNear("2026-09-30", "USD", r)).toBe(true);
    expect(hasRateNear("2026-08-15", "USD", r)).toBe(false); // antes del historial
    expect(hasRateNear("2026-10-10", "USD", r)).toBe(false); // más de 7 días sin dato
    // Antes del historial se usa el dato real más antiguo.
    expect(rateFor("2026-08-15", "USD", r, "sell")).toBe(458);
  });

  it("lee la respuesta de la API de Hacienda (BCCR)", () => {
    const r = parseHacienda(
      {
        dolar: { venta: { fecha: "2026-09-30", valor: 458.43 }, compra: { fecha: "2026-09-30", valor: 454.26 } },
        euro: { fecha: "2026-09-29", dolares: 1.1345, colones: 520.09 },
      },
      "2026-09-30",
    );
    expect(r).toEqual([
      { currency: "USD", rate_date: "2026-09-30", buy: 454.26, sell: 458.43 },
      { currency: "EUR", rate_date: "2026-09-29", buy: 520.09, sell: 520.09 },
    ]);
    expect(parseHacienda({ error: "x" }, "2026-09-30")).toEqual([]);
  });

  it("el día del BCCR es el de Costa Rica, no el del servidor", () => {
    // 1 oct 03:00 UTC = 30 set 21:00 en Costa Rica
    expect(todayInCostaRica(new Date("2026-10-01T03:00:00Z"))).toBe("2026-09-30");
  });

  it("en la misma fecha, el tipo de cambio manual (tu banco) le gana al del BCCR", () => {
    const r = [
      { currency: "USD" as const, buy: 454, sell: 458, valid_from: "2026-09-30", source: "bccr" as const },
      { currency: "USD" as const, buy: 452, sell: 466, valid_from: "2026-09-30", source: "manual" as const },
    ];
    expect(rateFor("2026-09-30", "USD", r, "sell")).toBe(466);
  });
});

describe("resumen del mes", () => {
  const base = { occurred_on: "2026-09-10", category_id: "c1", my_share: 0.5, scope: "personal" as const, paid_by: "me" as const };
  const rates = [{ currency: "USD" as const, buy: 490, sell: 500, valid_from: "2026-01-01" }];

  it("la luz que paga la pareja cuenta en el hogar pero no sale de mi bolsillo", () => {
    const s = monthSummary(
      [
        { ...base, kind: "income", amount: 1_000_000, currency: "CRC" },
        { ...base, kind: "expense", amount: 30_000, currency: "CRC", scope: "household", paid_by: "partner" },
        { ...base, kind: "expense", amount: 100_000, currency: "CRC", scope: "household", paid_by: "me" },
        { ...base, kind: "expense", amount: 20, currency: "USD" }, // 10.000 ₡
        { ...base, kind: "expense", amount: 40_000, currency: "CRC", paid_by: "shared", my_share: 0.5 },
      ],
      rates,
      "CRC",
    );
    expect(s.income).toBe(1_000_000);
    expect(s.household).toBe(130_000);
    expect(s.personal).toBe(10_000 + 20_000);
    expect(s.myOutflow).toBe(100_000 + 10_000 + 20_000);
    expect(s.available).toBe(1_000_000 - 130_000);
    expect(s.outflowByCurrency).toEqual({ CRC: 120_000, USD: 20 });
  });

  it("una compra de $100 hace un mes (dólar a ₡500) sigue valiendo ₡50.000 aunque hoy el dólar esté a ₡400", () => {
    const history = [
      { currency: "USD" as const, buy: 490, sell: 500, valid_from: "2026-08-01" },
      { currency: "USD" as const, buy: 395, sell: 400, valid_from: "2026-09-01" },
    ];
    // Con TC congelado en el movimiento
    const frozen = monthSummary([{ ...base, occurred_on: "2026-08-15", kind: "expense", amount: 100, currency: "USD", fx_rate: 500 }], history, "CRC");
    expect(frozen.myOutflow).toBe(50_000);
    // Sin TC congelado (datos viejos): usa el historial a SU fecha, no el de hoy
    const byDate = monthSummary([{ ...base, occurred_on: "2026-08-15", kind: "expense", amount: 100, currency: "USD" }], history, "CRC");
    expect(byDate.myOutflow).toBe(50_000);
    // El TC congelado manda sobre el historial (p. ej. el del estado de cuenta)
    const statement = monthSummary([{ ...base, occurred_on: "2026-08-15", kind: "expense", amount: 100, currency: "USD", fx_rate: 512 }], history, "CRC");
    expect(statement.myOutflow).toBe(51_200);
  });

  it("ingresos en dólares se convierten a compra", () => {
    const s = monthSummary([{ ...base, kind: "income", amount: 100, currency: "USD" }], rates, "CRC");
    expect(s.income).toBe(49_000);
  });

  it("lo que pago por otra persona en su cuenta compartida no es gasto mío", () => {
    const s = monthSummary(
      [{ ...base, kind: "advance", amount: 25_000, currency: "CRC", shared_entry_id: "e1" }],
      rates,
      "CRC",
    );
    expect(s.myOutflow).toBe(0);
    expect(s.personal).toBe(0);
    expect(s.paidForOthers).toBe(25_000);
    expect(s.available).toBe(0);
  });

  it("adelantos salen y reembolsos vuelven", () => {
    const s = monthSummary(
      [
        { ...base, kind: "advance", amount: 50_000, currency: "CRC" },
        { ...base, kind: "reimbursement", amount: 50_000, currency: "CRC" },
      ],
      rates,
      "CRC",
    );
    expect(s.available).toBe(0);
    expect(s.reimbursed).toBe(50_000);
  });

  it("agrupa por categoría de mayor a menor", () => {
    const s = monthSummary(
      [
        { ...base, kind: "expense", amount: 10, currency: "CRC", category_id: "a" },
        { ...base, kind: "expense", amount: 30, currency: "CRC", category_id: "b" },
        { ...base, kind: "expense", amount: 5, currency: "CRC", category_id: "a" },
      ],
      rates,
      "CRC",
    );
    expect(s.byCategory).toEqual([
      { category_id: "b", total: 30 },
      { category_id: "a", total: 15 },
    ]);
  });

  it("variación porcentual", () => {
    expect(pctChange(110, 100)).toBeCloseTo(10);
    expect(pctChange(5, 0)).toBeNull();
  });
});

describe("libro compartido", () => {
  const e = (id: string, type: "charge" | "payment", amount: number, currency: "CRC" | "USD", occurred_on: string, deleted = false) =>
    ({ id, type, amount, currency, occurred_on, created_at: `${occurred_on}T12:00:00Z`, deleted_at: deleted ? "x" : null }) as Pick<
      SharedEntry,
      "id" | "type" | "amount" | "currency" | "occurred_on" | "created_at" | "deleted_at"
    >;

  const entries = [
    e("3", "payment", 200_000, "CRC", "2026-07-20"),
    e("1", "charge", 135_000, "CRC", "2026-07-02"),
    e("2", "charge", 52_000, "CRC", "2026-07-08"),
    e("4", "charge", 42, "USD", "2026-07-21"),
    e("5", "charge", 999_999, "CRC", "2026-07-22", true),
  ];

  it("saldo por moneda ignorando eliminados", () => {
    expect(balances(entries)).toEqual({ CRC: -13_000, USD: 42 });
  });

  it("saldo corriente cronológico por moneda", () => {
    expect(ledgerRows(entries).map((r) => [r.entry.id, r.running])).toEqual([
      ["1", 135_000],
      ["2", 187_000],
      ["3", -13_000],
      ["4", 42],
      ["5", -13_000],
    ]);
  });

  it("totales del período (cuánto gastó / cuánto recuperé)", () => {
    expect(periodTotals(entries, "2026-07-01", "2026-07-10")).toEqual({ charged: { CRC: 187_000 }, paid: {} });
    expect(periodTotals(entries, "2026-01-01", "2026-12-31").paid).toEqual({ CRC: 200_000 });
  });
});

describe("pagos programados", () => {
  it("calcula estados", () => {
    expect(paymentStateLabel(paymentState("2026-09-30", "pending", "2026-09-30"))).toBe("Vence hoy");
    expect(paymentStateLabel(paymentState("2026-10-01", "pending", "2026-09-30"))).toBe("Vence mañana");
    expect(paymentStateLabel(paymentState("2026-10-03", "pending", "2026-09-30"))).toBe("En 3 días");
    expect(paymentStateLabel(paymentState("2026-09-27", "pending", "2026-09-30"))).toBe("Atrasado 3 días");
    expect(paymentStateLabel(paymentState("2026-09-27", "paid", "2026-09-30"))).toBe("Pagado");
  });

  it("los ingresos no 'vencen'", () => {
    const label = (due: string, status: "pending" | "paid" = "pending") => paymentStateLabel(paymentState(due, status, "2026-09-30"), true);
    expect(label("2026-09-30")).toBe("Entra hoy");
    expect(label("2026-09-29")).toBe("Se esperaba ayer");
    expect(label("2026-10-15")).toBe("En 15 días");
    expect(label("2026-09-30", "paid")).toBe("Recibido");
  });
});

describe("fechas", () => {
  it("navega meses y arma rangos", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthLabel("2026-09")).toBe("Setiembre 2026");
  });
});

describe("csv", () => {
  it("ida y vuelta con comillas, comas y punto y coma", () => {
    const rows = [["fecha", "nota"], ["2026-09-01", 'Súper "Más x Menos", Escazú']];
    expect(parseCSV(toCSV(rows))).toEqual(rows);
    expect(parseCSV("a;b\n1;2\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("errores de envío de correo", () => {
  it("explica el límite de correos y las fallas de envío", () => {
    expect(errorMessage(new Error("email rate limit exceeded"))).toMatch(/demasiados correos/);
    expect(errorMessage(new Error("For security purposes, you can only request this after 45 seconds."))).toMatch(/demasiados correos/);
    expect(errorMessage(new Error("Error sending recovery email"))).toMatch(/No pudimos enviar/);
  });
});
