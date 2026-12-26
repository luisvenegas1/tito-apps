import { Input, cn } from "@titoapps/ui";
import { CURRENCY_SYMBOL, formatMoney, parseAmount } from "@/lib/money";
import { equalShares, sharesMatch, type Shares } from "@/lib/groups";
import { Segmented } from "@/components/Segmented";
import type { Currency, GroupMember } from "@/lib/supabase/types";

export interface Split {
  paidBy: string;
  /** Para quién era. */
  people: string[];
  mode: "equal" | "custom";
  custom: Record<string, string>;
}

export function initialSplit(members: GroupMember[], defaultPayer: string | null, fallback: string): Split {
  return { paidBy: defaultPayer ?? fallback, people: members.map((m) => m.id), mode: "equal", custom: {} };
}

/** Reparto final, o null si todavía no cuadra con el monto. */
export function resolveShares(split: Split, amount: number, currency: Currency): Shares | null {
  if (amount <= 0 || split.people.length === 0) return null;
  const shares =
    split.mode === "equal"
      ? equalShares(amount, split.people, currency)
      : Object.fromEntries(split.people.map((id) => [id, parseAmount(split.custom[id] ?? "") ?? 0]));
  return sharesMatch(shares, amount) ? shares : null;
}

/** Quién pagó y para quién era. Lo normal ya viene marcado: solo se toca lo diferente. */
export function SplitFields({
  members,
  meId,
  split,
  onChange,
  amount,
  currency,
  allowCustom,
}: {
  members: GroupMember[];
  meId: string;
  split: Split;
  onChange: (s: Split) => void;
  amount: number;
  currency: Currency;
  allowCustom?: boolean;
}) {
  const label = (m: GroupMember) => (m.id === meId ? "Yo" : m.name);
  const toggle = (id: string) =>
    onChange({ ...split, people: split.people.includes(id) ? split.people.filter((x) => x !== id) : members.map((m) => m.id).filter((x) => x === id || split.people.includes(x)) });
  const shares = resolveShares(split, amount, currency);
  const assigned = split.people.reduce((a, id) => a + (parseAmount(split.custom[id] ?? "") ?? 0), 0);

  return (
    <div className="space-y-3">
      <div>
        <span className="label">¿Quién lo pagó?</span>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="¿Quién lo pagó?">
          {members.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={split.paidBy === m.id} className={cn("chip", split.paidBy === m.id && "chip-on")} onClick={() => onChange({ ...split, paidBy: m.id })}>
              {label(m)}
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="label">¿Para quién era?</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="¿Para quién era?">
          {members.map((m) => {
            const on = split.people.includes(m.id);
            return (
              <button key={m.id} type="button" aria-pressed={on} className={cn("chip", on && "chip-on")} onClick={() => toggle(m.id)}>
                {on ? "✓ " : ""}
                {label(m)}
              </button>
            );
          })}
        </div>
      </div>
      {allowCustom && split.people.length > 1 && (
        <>
          <Segmented
            label="Reparto"
            className="w-full"
            value={split.mode}
            onChange={(mode) => onChange({ ...split, mode })}
            options={[{ value: "equal", label: "Partes iguales" }, { value: "custom", label: "Montos distintos" }]}
          />
          {split.mode === "custom" &&
            members
              .filter((m) => split.people.includes(m.id))
              .map((m) => (
                <label key={m.id} className="flex items-center gap-3">
                  <span className="flex-1 text-sm font-medium">{label(m)}</span>
                  <span className="text-muted">{CURRENCY_SYMBOL[currency]}</span>
                  <Input
                    inputMode="decimal"
                    className="amount max-w-36"
                    value={split.custom[m.id] ?? ""}
                    onChange={(e) => onChange({ ...split, custom: { ...split.custom, [m.id]: e.target.value } })}
                  />
                </label>
              ))}
        </>
      )}
      <p className="text-sm text-muted" aria-live="polite">
        {split.people.length === 0
          ? "Marca al menos a una persona."
          : amount <= 0
            ? null
            : shares
              ? members
                  .filter((m) => shares[m.id] > 0)
                  .map((m) => `${label(m)}: ${formatMoney(shares[m.id], currency)}`)
                  .join(" · ")
              : assigned < amount
                ? `Faltan ${formatMoney(amount - assigned, currency)} por repartir.`
                : `Sobran ${formatMoney(assigned - amount, currency)}.`}
      </p>
    </div>
  );
}
