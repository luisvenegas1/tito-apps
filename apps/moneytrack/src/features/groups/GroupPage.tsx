import { useMemo, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Button, Input, Modal, Select, cn, useToast } from "@titoapps/ui";
import { copyToClipboard } from "@titoapps/utils";
import { addMonths, currentMonth, formatDay, monthRange, todayISO } from "@/lib/dates";
import { CURRENCY_OPTIONS, formatMoney, parseAmount } from "@/lib/money";
import { errorMessage } from "@/lib/errors";
import { forWhom, isEqualSplit, netByMember, settle, statementText, type Transfer } from "@/lib/groups";
import { PageHeader } from "@/components/PageHeader";
import { Segmented } from "@/components/Segmented";
import { Empty, ErrorNote, Loading } from "@/components/Empty";
import { useCategories } from "@/features/data/core";
import {
  outdatedParts,
  useCreateGroupExpense,
  useCreateGroupPayment,
  useGroupEntries,
  useGroupHistory,
  useGroups,
  useMyGroupParts,
  useSyncGroupExpenses,
  useUpdateGroupEntry,
  type GroupView,
} from "@/features/data/groups";
import type { Currency, GroupEntry } from "@/lib/supabase/types";
import { GroupPeople } from "./GroupPeople";
import { SplitFields, initialSplit, resolveShares, type Split } from "./SplitFields";

type Period = "month" | "prev" | "all" | "custom";

/** "Ana te debe", "Le debes a Ana" o "Ana le debe a Mamá". */
export function transferLabel(t: Transfer, g: GroupView): string {
  const name = (id: string) => g.members.find((m) => m.id === id)?.name ?? "Alguien";
  if (t.to === g.me.id) return `${name(t.from)} te debe`;
  if (t.from === g.me.id) return `Le debes a ${name(t.to)}`;
  return `${name(t.from)} le debe a ${name(t.to)}`;
}

export function GroupPage() {
  const { id } = useParams();
  const gq = useGroups();
  const eq = useGroupEntries();
  const { data: parts = [] } = useMyGroupParts();
  const [period, setPeriod] = useState<Period>("month");
  const [custom, setCustom] = useState(monthRange(currentMonth()));
  const [form, setForm] = useState<{ type: "expense" | "payment"; entry?: GroupEntry } | null>(null);
  const [viewing, setViewing] = useState<GroupEntry | null>(null);
  const [people, setPeople] = useState(false);
  const [sharing, setSharing] = useState(false);

  const entries = useMemo(() => (eq.data ?? []).filter((e) => e.group_id === id), [eq.data, id]);
  if (gq.isLoading || eq.isLoading) return <Loading />;
  const g = gq.data?.find((x) => x.id === id);
  const error = gq.error ?? eq.error;
  if (error || !g) return <ErrorNote error={error ?? new Error("No encontramos este grupo o ya no tienes acceso.")} onRetry={() => { gq.refetch(); eq.refetch(); }} />;

  const transfers = settle(entries);
  const first = entries[0]?.occurred_on ?? todayISO();
  const range =
    period === "month" ? monthRange(currentMonth()) : period === "prev" ? monthRange(addMonths(currentMonth(), -1)) : period === "custom" ? custom : { from: first, to: "9999-12-31" };
  const visible = entries
    .filter((e) => e.occurred_on >= range.from && e.occurred_on <= range.to)
    .sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.created_at.localeCompare(a.created_at));
  const outdated = outdatedParts(entries, parts, g.me.id);
  const waiting = g.members.filter((m) => !m.user_id && m.is_active);
  // Para las frases en segunda persona: "solo para ti".
  const asYou = g.members.map((m) => (m.id === g.me.id ? { ...m, name: "ti" } : m));
  const who = (mid: string) => (mid === g.me.id ? "tú" : g.members.find((m) => m.id === mid)?.name ?? "alguien");

  return (
    <div>
      <PageHeader
        title={g.name}
        back="/cuentas"
        action={
          <button type="button" onClick={() => setPeople(true)} className="rounded-full px-3 py-1.5 text-sm font-semibold text-primary hover:bg-surface-subtle">
            Personas
          </button>
        }
      />

      <section className="mx-4 mt-4 rounded-3xl bg-teal-deep p-5 text-white">
        {transfers.length === 0 ? (
          <p className="text-2xl font-extrabold">Nadie debe nada</p>
        ) : (
          <ul className="space-y-2">
            {transfers.map((t) => (
              <li key={t.from + t.to + t.currency}>
                <span className="block text-sm text-mint/80">{transferLabel(t, g)}</span>
                <span className="amount block text-3xl">{formatMoney(t.amount, t.currency)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setForm({ type: "expense" })} className="rounded-xl bg-white py-2.5 font-bold text-navy active:scale-[.98]">
            + Gasto
          </button>
          <button type="button" onClick={() => setForm({ type: "payment" })} className="rounded-xl bg-white/10 py-2.5 font-bold text-white ring-1 ring-white/20 active:scale-[.98]">
            Registrar pago
          </button>
        </div>
      </section>

      {!g.is_active && <p className="mx-4 mt-3 rounded-xl bg-surface-subtle px-3 py-2 text-sm text-muted">Grupo archivado. Su historial se conserva.</p>}
      {g.isOwner && waiting.length > 0 && (
        <button type="button" onClick={() => setPeople(true)} className="card mx-4 mt-3 flex w-[calc(100%-2rem)] items-center justify-between gap-3 text-left text-sm">
          <span>{waiting.map((m) => m.name).join(" y ")} todavía no {waiting.length === 1 ? "puede" : "pueden"} ver este grupo.</span>
          <span className="shrink-0 font-semibold text-primary">Invitar</span>
        </button>
      )}
      {outdated > 0 && <SyncNotice group={g} count={outdated} />}

      <div className="flex items-center justify-between gap-2 px-4 pt-5">
        <div className="w-40 shrink-0">
          <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="py-1.5 text-sm" aria-label="Período">
            <option value="month">Este mes</option>
            <option value="prev">Mes pasado</option>
            <option value="custom">Elegir fechas</option>
            <option value="all">Todo</option>
          </Select>
        </div>
        {visible.length > 0 && (
          <button type="button" className="text-sm font-semibold text-primary" onClick={() => setSharing(true)}>
            Enviar resumen
          </button>
        )}
      </div>
      {period === "custom" && (
        <div className="grid grid-cols-2 gap-2 px-4 pt-2">
          <Input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} aria-label="Desde" />
          <Input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} aria-label="Hasta" />
        </div>
      )}

      {visible.length === 0 ? (
        <Empty title={entries.length ? "Nada en estas fechas" : "Sin movimientos"}>
          {entries.length ? "Prueba con otro período." : "Anota el primer gasto. Ya viene marcado para todos; solo cambias lo que era de una persona."}
        </Empty>
      ) : (
        <ul className="card mx-4 mt-2 divide-y divide-border p-0">
          {visible.map((e) => (
            <li key={e.id} className={cn(e.deleted_at && "opacity-50")}>
              <button type="button" onClick={() => setViewing(e)} className="row w-full text-left hover:bg-surface-subtle">
                <span className="w-11 shrink-0 text-xs text-muted">{formatDay(e.occurred_on)}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate font-medium", e.deleted_at && "line-through")}>{e.concept}</span>
                  <span className="block text-xs text-muted">
                    {e.type === "payment" ? `Pago de ${who(e.paid_by) === "tú" ? "ti" : who(e.paid_by)} a ${who(e.paid_to!) === "tú" ? "ti" : who(e.paid_to!)}` : `Pagó ${who(e.paid_by)}, ${forWhom(e.shares, asYou)}`}
                    {e.deleted_at ? " · eliminado" : e.updated_by ? " · editado" : ""}
                  </span>
                </span>
                <span className="text-right">
                  <span className={cn("amount block", e.type === "payment" && "text-emerald-700 dark:text-emerald-300")}>{formatMoney(e.amount, e.currency)}</span>
                  {e.type === "expense" && <span className="text-xs tabular-nums text-muted">tu parte {formatMoney(e.shares[g.me.id] ?? 0, e.currency)}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="px-6 pb-6 pt-3 text-center text-xs text-muted">Todas las personas del grupo ven todos sus movimientos, también los que eran solo para una.</p>

      {form?.type === "expense" && <ExpenseSheet group={g} entry={form.entry} linked={parts.some((p) => p.group_entry_id === form.entry?.id)} onClose={() => setForm(null)} />}
      {form?.type === "payment" && <PaymentSheet group={g} entry={form.entry} suggested={transfers.find((t) => t.from === g.me.id || t.to === g.me.id) ?? transfers[0]} onClose={() => setForm(null)} />}
      {viewing && (
        <EntrySheet
          group={g}
          entry={viewing}
          linked={parts.some((p) => p.group_entry_id === viewing.id)}
          onClose={() => setViewing(null)}
          onEdit={() => {
            setForm({ type: viewing.type, entry: viewing });
            setViewing(null);
          }}
        />
      )}
      {sharing && (
        <StatementSheet
          text={statementText(g.name, entries, g.members, range.from, range.to > todayISO() ? (visible[0].occurred_on > todayISO() ? visible[0].occurred_on : todayISO()) : range.to)}
          onClose={() => setSharing(false)}
        />
      )}
      {people && <GroupPeople group={g} canRemove={(mid) => (["CRC", "USD", "EUR"] as Currency[]).every((c) => !(netByMember(entries, c).get(mid) ?? 0))} onClose={() => setPeople(false)} />}
    </div>
  );
}

function SyncNotice({ group, count }: { group: GroupView; count: number }) {
  const { data: categories = [] } = useCategories();
  const sync = useSyncGroupExpenses();
  const toast = useToast();
  const [category, setCategory] = useState("");
  return (
    <section className="notice mx-4 mt-3 rounded-2xl p-3 text-sm">
      <p className="font-semibold">{count === 1 ? "1 gasto del grupo falta o cambió en tus gastos personales" : `${count} gastos del grupo faltan o cambiaron en tus gastos personales`}</p>
      <p>Se suma solo tu parte de cada uno, para que cuente en tu mes.</p>
      <div className="mt-2 space-y-2">
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Categoría">
          <option value="">Sin categoría</option>
          {categories.filter((c) => !c.is_archived && c.kind_hint === "expense").map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
        </Select>
        <Button
          fullWidth
          disabled={sync.isPending}
          onClick={async () => {
            try {
              await sync.mutateAsync({ group: group.id, category: category || null });
              toast.show("Agregado a tus gastos personales", "success");
            } catch (e) {
              toast.show(errorMessage(e), "danger");
            }
          }}
        >
          Agregar a mis gastos personales
        </Button>
      </div>
    </section>
  );
}

function ExpenseSheet({ group: g, entry, linked, onClose }: { group: GroupView; entry?: GroupEntry; linked: boolean; onClose: () => void }) {
  const { data: categories = [] } = useCategories();
  const create = useCreateGroupExpense();
  const update = useUpdateGroupEntry();
  const toast = useToast();
  // Al editar se incluyen también las personas que ya no están, si participaron.
  const members = g.members.filter((m) => m.is_active || entry?.paid_by === m.id || (entry?.shares[m.id] ?? 0) > 0);
  const [amount, setAmount] = useState(entry ? String(entry.amount).replace(".", ",") : "");
  const [currency, setCurrency] = useState<Currency>(entry?.currency ?? "CRC");
  const [concept, setConcept] = useState(entry?.concept ?? "");
  const [date, setDate] = useState(entry?.occurred_on ?? todayISO());
  const [note, setNote] = useState(entry?.note ?? "");
  const [addMine, setAddMine] = useState(true);
  const [category, setCategory] = useState("");
  const [split, setSplit] = useState<Split>(() =>
    entry
      ? {
          paidBy: entry.paid_by,
          people: members.filter((m) => (entry.shares[m.id] ?? 0) > 0).map((m) => m.id),
          mode: isEqualSplit(entry.shares) ? "equal" : "custom",
          custom: Object.fromEntries(Object.entries(entry.shares).map(([k, v]) => [k, String(v).replace(".", ",")])),
        }
      : initialSplit(members, g.default_payer_id, g.me.id),
  );
  const value = parseAmount(amount) ?? 0;
  const shares = resolveShares(split, value, currency);
  const mine = split.people.includes(g.me.id);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (value <= 0) return toast.show("Escribe un monto mayor que cero", "danger");
    if (!shares) return toast.show(split.people.length ? "Las partes no suman el total" : "Marca para quién era", "danger");
    const row = { amount: value, currency, occurred_on: date, concept: concept.trim() || "Gasto", note: note.trim() || null, paid_by: split.paidBy, shares };
    try {
      if (entry) {
        await update.mutateAsync({ entry, patch: row, linked });
        toast.show("Cambios guardados", "success");
      } else {
        const queued = await create.mutateAsync({ ...row, group_id: g.id, addMine: addMine && mine, category: category || null });
        toast.show(queued ? "Guardado sin conexión: se enviará al reconectar" : "Gasto guardado", "success");
      }
      onClose();
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  return (
    <Modal open onClose={onClose} className="max-h-[92vh] overflow-y-auto">
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-lg font-bold">{entry ? "Editar gasto" : `Nuevo gasto de ${g.name}`}</h2>
        <div className="flex gap-2">
          <label className="flex-1">
            <span className="label">Monto total</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="amount text-lg" required autoFocus />
          </label>
          <div>
            <span className="label">Moneda</span>
            <Segmented label="Moneda" value={currency} onChange={setCurrency} options={CURRENCY_OPTIONS} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">¿Qué fue?</span>
            <Input value={concept} onChange={(e) => setConcept(e.target.value)} placeholder="Súper" />
          </label>
          <label>
            <span className="label">Fecha</span>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <SplitFields members={members} meId={g.me.id} split={split} onChange={setSplit} amount={value} currency={currency} allowCustom />
        {!entry && mine && (
          <div className="rounded-xl bg-surface-subtle px-3 py-2.5 text-sm">
            <label className="flex items-center gap-2 font-semibold">
              <input type="checkbox" className="h-4 w-4 accent-emerald-600" checked={addMine} onChange={(e) => setAddMine(e.target.checked)} />
              Agregar mi parte a mis gastos personales
            </label>
            {addMine && (
              <Select className="mt-2" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Categoría">
                <option value="">Sin categoría</option>
                {categories.filter((c) => !c.is_archived && c.kind_hint === "expense").map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
              </Select>
            )}
          </div>
        )}
        <label className="block">
          <span className="label">Nota</span>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opcional" />
        </label>
        <Button type="submit" fullWidth disabled={create.isPending || update.isPending}>{entry ? "Guardar cambios" : "Guardar"}</Button>
      </form>
    </Modal>
  );
}

function PaymentSheet({ group: g, entry, suggested, onClose }: { group: GroupView; entry?: GroupEntry; suggested?: Transfer; onClose: () => void }) {
  const create = useCreateGroupPayment();
  const update = useUpdateGroupEntry();
  const toast = useToast();
  const members = g.members.filter((m) => m.is_active || m.id === entry?.paid_by || m.id === entry?.paid_to);
  const other = members.find((m) => m.id !== g.me.id)!;
  const [from, setFrom] = useState(entry?.paid_by ?? suggested?.from ?? other.id);
  const [to, setTo] = useState(entry?.paid_to ?? suggested?.to ?? g.me.id);
  const start = entry?.amount ?? suggested?.amount;
  const [amount, setAmount] = useState(start ? String(start).replace(".", ",") : "");
  const [currency, setCurrency] = useState<Currency>(entry?.currency ?? suggested?.currency ?? "CRC");
  const [date, setDate] = useState(entry?.occurred_on ?? todayISO());
  const [concept, setConcept] = useState(entry?.concept ?? "");
  const options = members.map((m) => <option key={m.id} value={m.id}>{m.id === g.me.id ? "Yo" : m.name}</option>);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = parseAmount(amount);
    if (!value) return toast.show("Escribe un monto mayor que cero", "danger");
    if (from === to) return toast.show("Elige dos personas distintas", "danger");
    const row = { amount: value, currency, occurred_on: date, concept: concept.trim() || "Depósito", paid_by: from, paid_to: to };
    try {
      if (entry) await update.mutateAsync({ entry, patch: row, linked: false });
      else await create.mutateAsync({ ...row, group_id: g.id });
      toast.show(entry ? "Cambios guardados" : "Pago guardado", "success");
      onClose();
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  return (
    <Modal open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-lg font-bold">{entry ? "Editar pago" : "Registrar pago"}</h2>
        <p className="text-sm text-muted">Baja lo que se deben. No cuenta como ingreso ni como gasto.</p>
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">Pagó</span>
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>{options}</Select>
          </label>
          <label>
            <span className="label">Le pagó a</span>
            <Select value={to} onChange={(e) => setTo(e.target.value)}>{options}</Select>
          </label>
        </div>
        <div className="flex gap-2">
          <label className="flex-1">
            <span className="label">Monto</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="amount text-lg" required />
          </label>
          <div>
            <span className="label">Moneda</span>
            <Segmented label="Moneda" value={currency} onChange={setCurrency} options={CURRENCY_OPTIONS} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">Concepto</span>
            <Input value={concept} onChange={(e) => setConcept(e.target.value)} placeholder="Depósito" />
          </label>
          <label>
            <span className="label">Fecha</span>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <Button type="submit" fullWidth disabled={create.isPending || update.isPending}>Guardar pago</Button>
      </form>
    </Modal>
  );
}

function EntrySheet({ group: g, entry, linked, onClose, onEdit }: { group: GroupView; entry: GroupEntry; linked: boolean; onClose: () => void; onEdit: () => void }) {
  const { data: history = [] } = useGroupHistory(entry.id);
  const update = useUpdateGroupEntry();
  const toast = useToast();
  const byUser = (uid: string | null) => (uid === g.me.user_id ? "Tú" : g.members.find((m) => m.user_id === uid)?.name ?? "Usuario eliminado");
  const name = (mid: string) => (mid === g.me.id ? "Yo" : g.members.find((m) => m.id === mid)?.name);

  async function setDeleted(deleted: boolean) {
    try {
      await update.mutateAsync({ entry, patch: { deleted_at: deleted ? new Date().toISOString() : null }, linked });
      toast.show(deleted ? "Eliminado" : "Restaurado", "success");
      onClose();
    } catch (e) {
      toast.show(errorMessage(e), "danger");
    }
  }

  return (
    <Modal open onClose={onClose} className="max-h-[90vh] overflow-y-auto">
      <p className="text-sm text-muted">{entry.type === "expense" ? "Gasto" : "Pago"} del {formatDay(entry.occurred_on)}</p>
      <h2 className="mt-1 text-xl font-bold">{entry.concept}</h2>
      <p className="amount mt-1 text-3xl">{formatMoney(entry.amount, entry.currency)}</p>
      {entry.note && <p className="mt-2 text-sm">{entry.note}</p>}
      <dl className="mt-4 divide-y divide-border text-sm">
        <div className="flex justify-between py-2"><dt className="text-muted">Pagó</dt><dd className="font-semibold">{name(entry.paid_by)}</dd></div>
        {entry.paid_to && <div className="flex justify-between py-2"><dt className="text-muted">Le pagó a</dt><dd className="font-semibold">{name(entry.paid_to)}</dd></div>}
        {g.members.filter((m) => (entry.shares[m.id] ?? 0) > 0).map((m) => (
          <div key={m.id} className="flex justify-between py-2">
            <dt className="text-muted">Le toca a {m.id === g.me.id ? "ti" : m.name}</dt>
            <dd className="amount">{formatMoney(entry.shares[m.id], entry.currency)}</dd>
          </div>
        ))}
        <div className="flex justify-between py-2"><dt className="text-muted">Lo anotó</dt><dd className="font-semibold">{byUser(entry.created_by)}</dd></div>
      </dl>
      {history.length > 0 && (
        <section className="mt-3">
          <h3 className="text-sm font-semibold text-muted">Cambios</h3>
          <ul className="mt-2 space-y-2 text-sm">
            {history.map((h) => (
              <li key={h.id} className="rounded-xl bg-surface-subtle px-3 py-2">
                <b>{byUser(h.changed_by)}</b> lo {h.action === "delete" ? "eliminó" : h.action === "restore" ? "restauró" : "editó"} el {formatDay(h.changed_at.slice(0, 10))}
                {h.action === "update" && (
                  <span className="block text-xs text-muted">
                    Antes: {h.old_row.concept}, {formatMoney(Number(h.old_row.amount), h.old_row.currency)}
                    {h.old_row.type === "expense" && `, ${forWhom(h.old_row.shares, g.members)}`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="mt-5 flex gap-2">
        {entry.deleted_at ? (
          <Button fullWidth variant="outline" onClick={() => setDeleted(false)}>Restaurar</Button>
        ) : (
          <>
            <Button fullWidth variant="outline" onClick={onEdit}>Editar</Button>
            <Button fullWidth variant="outline" className="text-deficit" onClick={() => setDeleted(true)}>Eliminar</Button>
          </>
        )}
      </div>
    </Modal>
  );
}

function StatementSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const toast = useToast();
  return (
    <Modal open onClose={onClose} className="max-h-[90vh] overflow-y-auto">
      <h2 className="text-lg font-bold">Resumen para enviar</h2>
      <pre className="mt-3 max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-surface-subtle p-3 font-sans text-sm">{text}</pre>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <a className="rounded-token bg-primary py-2.5 text-center font-semibold text-primary-contrast" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
          WhatsApp
        </a>
        <Button
          variant="outline"
          onClick={async () => {
            await copyToClipboard(text);
            toast.show("Resumen copiado", "success");
          }}
        >
          Copiar
        </Button>
      </div>
    </Modal>
  );
}
