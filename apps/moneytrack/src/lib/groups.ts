import type { Currency, GroupEntry, GroupMember } from "./supabase/types";
import { CURRENCIES, formatMoney } from "./money";

type Entry = Pick<GroupEntry, "type" | "amount" | "currency" | "occurred_on" | "paid_by" | "paid_to" | "shares" | "deleted_at">;
type Member = Pick<GroupMember, "id" | "name">;
export type Shares = Record<string, number>;

const cents = (n: number) => Math.round(n * 100);

/**
 * Reparte en partes iguales sin perder ni un céntimo: lo que no se puede dividir se
 * asigna a los primeros. Los colones enteros se reparten en colones enteros.
 */
export function equalShares(amount: number, memberIds: string[], currency: Currency): Shares {
  if (memberIds.length === 0) return {};
  const unit = currency === "CRC" && Number.isInteger(amount) ? 100 : 1;
  const units = Math.round(cents(amount) / unit);
  const each = Math.floor(units / memberIds.length);
  const extra = units - each * memberIds.length;
  return Object.fromEntries(memberIds.map((id, i) => [id, ((each + (i < extra ? 1 : 0)) * unit) / 100]));
}

export function sharesMatch(shares: Shares, amount: number): boolean {
  return Object.values(shares).reduce((a, v) => a + cents(v), 0) === cents(amount);
}

/** ¿El reparto guardado es "partes iguales"? (para abrir el editor en el modo correcto) */
export function isEqualSplit(shares: Shares): boolean {
  const v = Object.values(shares).filter((x) => x > 0).map(cents);
  return v.length > 0 && Math.max(...v) - Math.min(...v) <= 100;
}

/** Saldo de cada miembro: positivo = le deben; negativo = debe. */
export function netByMember(entries: Entry[], currency: Currency): Map<string, number> {
  const net = new Map<string, number>();
  const add = (id: string, v: number) => net.set(id, (net.get(id) ?? 0) + v);
  for (const e of entries) {
    if (e.deleted_at || e.currency !== currency) continue;
    add(e.paid_by, cents(e.amount));
    if (e.type === "payment") add(e.paid_to!, -cents(e.amount));
    else for (const [id, v] of Object.entries(e.shares)) add(id, -cents(v));
  }
  return new Map([...net].map(([id, v]) => [id, v / 100]));
}

export interface Transfer {
  from: string;
  to: string;
  amount: number;
  currency: Currency;
}

/** Quién le paga a quién para quedar en cero, con pocos pagos. Cada moneda por separado. */
export function settle(entries: Entry[]): Transfer[] {
  const out: Transfer[] = [];
  for (const currency of CURRENCIES) {
    const net = [...netByMember(entries, currency)].map(([id, v]) => ({ id, v: cents(v) }));
    const owes = net.filter((n) => n.v < 0).sort((a, b) => a.v - b.v);
    const owed = net.filter((n) => n.v > 0).sort((a, b) => b.v - a.v);
    let i = 0, j = 0;
    while (i < owes.length && j < owed.length) {
      const pay = Math.min(-owes[i].v, owed[j].v);
      out.push({ from: owes[i].id, to: owed[j].id, amount: pay / 100, currency });
      owes[i].v += pay;
      owed[j].v -= pay;
      if (owes[i].v === 0) i++;
      if (owed[j].v === 0) j++;
    }
  }
  return out;
}

/** "para todos" / "solo para Ana" / "para Ana y Luis" */
export function forWhom(shares: Shares, members: Member[]): string {
  const ids = members.filter((m) => (shares[m.id] ?? 0) > 0);
  if (ids.length === 1) return `solo para ${ids[0].name}`;
  if (ids.length === members.length) return members.length === 2 ? "para los dos" : "para todos";
  return `para ${ids.slice(0, -1).map((m) => m.name).join(", ")} y ${ids[ids.length - 1]?.name}`;
}

const day = (iso: string) => `${iso.slice(8)}/${iso.slice(5, 7)}`;

/** Resumen de un período como texto para WhatsApp: detalle, pagos y saldo al cierre. */
export function statementText(
  group: string,
  entries: (Entry & Pick<GroupEntry, "concept" | "created_at">)[],
  members: Member[],
  from: string,
  to: string,
): string {
  const name = new Map(members.map((m) => [m.id, m.name]));
  const live = entries
    .filter((e) => !e.deleted_at && e.occurred_on <= to)
    .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on) || a.created_at.localeCompare(b.created_at));
  const inside = live.filter((e) => e.occurred_on >= from);
  const lines = [`*${group}*`, `Del ${day(from)} al ${day(to)}`, ""];
  const owes = (list: Entry[]) => settle(list).map((t) => `${name.get(t.from)} le debe a ${name.get(t.to)}: ${formatMoney(t.amount, t.currency)}`);

  const before = owes(live.filter((e) => e.occurred_on < from));
  if (before.length) lines.push("Saldo anterior:", ...before, "");

  const expenses = inside.filter((e) => e.type === "expense");
  if (expenses.length) {
    lines.push("Gastos:");
    for (const e of expenses) lines.push(`${day(e.occurred_on)} ${e.concept}: ${formatMoney(e.amount, e.currency)} (pagó ${name.get(e.paid_by)}, ${forWhom(e.shares, members)})`);
    lines.push("");
    for (const c of CURRENCIES) {
      const list = expenses.filter((e) => e.currency === c);
      if (!list.length) continue;
      for (const m of members) {
        const part = list.reduce((a, e) => a + cents(e.shares[m.id] ?? 0), 0) / 100;
        if (part) lines.push(`Parte de ${m.name}: ${formatMoney(part, c)}`);
      }
    }
    lines.push("");
  }
  const payments = inside.filter((e) => e.type === "payment");
  if (payments.length) {
    lines.push("Pagos:");
    for (const p of payments) lines.push(`${day(p.occurred_on)} ${name.get(p.paid_by)} le pagó a ${name.get(p.paid_to!)}: ${formatMoney(p.amount, p.currency)}`);
    lines.push("");
  }
  const now = owes(live);
  lines.push(now.length ? `*Al ${day(to)}:*` : `*Al ${day(to)} nadie debe nada.*`, ...now.map((l) => `*${l}*`));
  return lines.join("\n");
}
