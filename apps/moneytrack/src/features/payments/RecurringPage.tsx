import { useState, type FormEvent } from "react";
import { Button, Input, Modal, Select, useToast } from "@titoapps/ui";
import { formatMoney, parseAmount, CURRENCY_OPTIONS } from "@/lib/money";
import { todayISO } from "@/lib/dates";
import { errorMessage } from "@/lib/errors";
import { PageHeader } from "@/components/PageHeader";
import { Segmented } from "@/components/Segmented";
import { Empty, Loading } from "@/components/Empty";
import { useCategories, useCategoryMap } from "@/features/data/core";
import { useDeleteTemplate, useSaveTemplate, useTemplates } from "@/features/data/planning";
import type { Currency, PaidBy, RecurrenceFreq, RecurringTemplate, TxnScope } from "@/lib/supabase/types";

const FREQ: Record<RecurrenceFreq, string> = {
  monthly: "Mensual",
  semimonthly: "Quincenal",
  biweekly: "Cada 14 días",
  weekly: "Semanal",
  yearly: "Anual",
};

function schedule(t: RecurringTemplate): string {
  if (t.frequency === "semimonthly") return `Quincenal · días ${Math.min(t.due_day!, t.due_day_2!)} y ${Math.max(t.due_day!, t.due_day_2!)}`;
  if (t.due_day && (t.frequency === "monthly" || t.frequency === "yearly")) return `${FREQ[t.frequency]} · día ${t.due_day}`;
  return FREQ[t.frequency];
}

/** S8: plantillas de ingresos y pagos fijos. */
export function RecurringPage() {
  const q = useTemplates();
  const catMap = useCategoryMap();
  const [editing, setEditing] = useState<Partial<RecurringTemplate> | null>(null);

  const groups = [
    { title: "Ingresos", items: (q.data ?? []).filter((t) => t.kind === "income") },
    { title: "Pagos", items: (q.data ?? []).filter((t) => t.kind !== "income") },
  ].filter((g) => g.items.length > 0);

  return (
    <div>
      <PageHeader title="Ingresos y pagos fijos" back action={<button type="button" className="px-3 text-sm font-semibold text-primary" onClick={() => setEditing({})}>Agregar</button>} />
      {q.isLoading ? (
        <Loading />
      ) : (q.data ?? []).length === 0 ? (
        <Empty title="Nada fijo todavía" action={<Button onClick={() => setEditing({})}>Agregar el primero</Button>}>
          Tu salario, el préstamo de la casa, el carro, los seguros… Los pones una vez y se registran solos cada mes.
        </Empty>
      ) : (
        <div className="px-4 pb-6">
        {groups.map((g) => (
        <section key={g.title}>
        <h2 className="section-title">{g.title}</h2>
        <ul className="card divide-y divide-border p-0">
          {g.items.map((t) => {
            const c = t.category_id ? catMap.get(t.category_id) : undefined;
            return (
              <li key={t.id}>
                <button type="button" className="row w-full text-left hover:bg-surface-subtle" onClick={() => setEditing(t)}>
                  <span className="text-xl" aria-hidden>{c?.icon ?? "🔁"}</span>
                  <span className="flex-1">
                    <span className="block font-semibold">{t.name}</span>
                    <span className="text-xs text-muted">
                      {schedule(t)}
                      {!t.is_active ? " · pausado" : t.auto_post ? " · se registra solo" : " · lo confirmas tú"}
                    </span>
                  </span>
                  {t.amount_est !== null && <span className="amount">{formatMoney(t.amount_est, t.currency)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        </section>
        ))}
        </div>
      )}
      <TemplateSheet template={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function TemplateSheet({ template, onClose }: { template: Partial<RecurringTemplate> | null; onClose: () => void }) {
  const { data: categories = [] } = useCategories();
  const save = useSaveTemplate();
  const del = useDeleteTemplate();
  const toast = useToast();
  const [form, setForm] = useState<Partial<RecurringTemplate>>({});
  const [amount, setAmount] = useState("");
  const [lastRef, setLastRef] = useState<Partial<RecurringTemplate> | null>(null);
  if (template !== lastRef) {
    setLastRef(template);
    if (template) {
      setForm({ frequency: "monthly", currency: "CRC", paid_by: "me", scope: "personal", kind: "expense", auto_post: true, is_active: true, start_on: todayISO(), due_day: new Date().getDate(), ...template });
      setAmount(template.amount_est != null ? String(template.amount_est).replace(".", ",") : "");
    }
  }
  const isIncome = form.kind === "income";
  const cats = categories.filter((c) => !c.is_archived && (isIncome ? c.kind_hint === "income" : c.kind_hint !== "income"));

  function setFrequency(frequency: RecurrenceFreq) {
    setForm((f) => (frequency === "semimonthly" ? { ...f, frequency, due_day: 15, due_day_2: 30 } : { ...f, frequency }));
  }

  const set = <K extends keyof RecurringTemplate>(k: K, v: RecurringTemplate[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = amount ? parseAmount(amount) : null;
    if (form.auto_post && !value) return toast.show("Escribe el monto para que se registre solo", "danger");
    if (form.frequency === "semimonthly" && form.due_day === form.due_day_2) return toast.show("Elige dos días distintos", "danger");
    try {
      await save.mutateAsync({
        id: form.id,
        kind: form.kind ?? "expense",
        name: (form.name ?? "").trim(),
        category_id: form.category_id || null,
        amount_est: value,
        auto_post: form.auto_post ?? false,
        currency: form.currency as Currency,
        paid_by: isIncome ? "me" : (form.paid_by as PaidBy),
        scope: isIncome ? "personal" : (form.scope as TxnScope),
        frequency: form.frequency as RecurrenceFreq,
        due_day: monthly || form.frequency === "semimonthly" ? Number(form.due_day) || null : null,
        due_day_2: form.frequency === "semimonthly" ? Number(form.due_day_2) || null : null,
        start_on: form.start_on ?? todayISO(),
        end_on: form.end_on || null,
        is_active: form.is_active ?? true,
      });
      toast.show(isIncome ? "Ingreso fijo guardado" : "Pago fijo guardado", "success");
      onClose();
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  const monthly = form.frequency === "monthly" || form.frequency === "yearly";
  return (
    <Modal open={Boolean(template)} onClose={onClose} className="max-h-[92vh] overflow-y-auto">
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-lg font-bold">{form.id ? "Editar" : "Nuevo"} {isIncome ? "ingreso fijo" : "pago fijo"}</h2>
        {!form.id && (
          <Segmented
            label="Tipo"
            className="w-full"
            value={isIncome ? "income" : "expense"}
            onChange={(kind) => {
              const salary = kind === "income" ? categories.find((c) => c.kind_hint === "income" && !c.is_archived) : undefined;
              setForm((f) => ({ ...f, kind, category_id: salary?.id ?? null }));
            }}
            options={[{ value: "expense", label: "Pago" }, { value: "income", label: "Ingreso" }]}
          />
        )}
        <label className="block">
          <span className="label">Nombre</span>
          <Input value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} placeholder={isIncome ? "Salario" : "Préstamo casa"} required />
        </label>
        <div className="flex gap-2">
          <label className="flex-1">
            <span className="label">Monto{form.frequency === "semimonthly" ? " de cada quincena" : ""}</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="amount" />
          </label>
          <div>
            <span className="label">Moneda</span>
            <Segmented label="Moneda" value={(form.currency ?? "CRC") as Currency} onChange={(v) => set("currency", v)} options={CURRENCY_OPTIONS} />
          </div>
        </div>
        {form.id && <p className="text-sm text-muted">Los cambios aplican de aquí en adelante. Lo que ya se registró no cambia. Para cambiar un solo mes, ve a Lo que viene.</p>}
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">Frecuencia</span>
            <Select value={form.frequency} onChange={(e) => setFrequency(e.target.value as RecurrenceFreq)}>
              {Object.entries(FREQ).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </label>
          {form.frequency === "semimonthly" ? (
            <div>
              <span className="label">Días del mes</span>
              <div className="flex items-center gap-2">
                <Input type="number" min={1} max={31} value={form.due_day ?? ""} onChange={(e) => set("due_day", Number(e.target.value))} aria-label="Primer día" required />
                <span className="text-muted">y</span>
                <Input type="number" min={1} max={31} value={form.due_day_2 ?? ""} onChange={(e) => set("due_day_2", Number(e.target.value))} aria-label="Segundo día" required />
              </div>
            </div>
          ) : monthly ? (
            <label>
              <span className="label">Día del mes</span>
              <Input type="number" min={1} max={31} value={form.due_day ?? ""} onChange={(e) => set("due_day", Number(e.target.value))} />
            </label>
          ) : (
            <label>
              <span className="label">{isIncome ? "Primer ingreso" : "Primer pago"}</span>
              <Input type="date" value={form.start_on ?? ""} onChange={(e) => set("start_on", e.target.value)} />
            </label>
          )}
        </div>
        <label className="block">
          <span className="label">Categoría</span>
          <Select value={form.category_id ?? ""} onChange={(e) => set("category_id", e.target.value || null)}>
            <option value="">Sin categoría</option>
            {cats.map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
          </Select>
        </label>
        <div>
          <span className="label">Cuando llegue la fecha</span>
          <Segmented
            label="Cuando llegue la fecha"
            className="w-full"
            value={form.auto_post ? "auto" : "manual"}
            onChange={(v) => set("auto_post", v === "auto")}
            options={[{ value: "auto", label: "Se registra solo" }, { value: "manual", label: "Yo lo confirmo" }]}
          />
          <p className="mt-1 text-xs text-muted">
            {form.auto_post ? "Aparece en tus movimientos sin que hagas nada. Si un mes cambia, corriges solo ese." : "Te lo recordamos y tú pones el monto real. Útil para la luz o el agua."}
          </p>
        </div>
        {!isIncome && <><div>
          <span className="label">¿Quién lo paga?</span>
          <Segmented
            label="Pagado por"
            className="w-full"
            value={(form.paid_by ?? "me") as PaidBy}
            onChange={(v) => setForm((f) => ({ ...f, paid_by: v, scope: v === "partner" ? "household" : f.scope }))}
            options={[{ value: "me", label: "Yo" }, { value: "partner", label: "Pareja" }, { value: "shared", label: "Compartido" }]}
          />
        </div>
        <div>
          <span className="label">Ámbito</span>
          <Segmented label="Ámbito" className="w-full" value={(form.scope ?? "personal") as TxnScope} onChange={(v) => set("scope", v)} options={[{ value: "personal", label: "Personal" }, { value: "household", label: "Hogar" }]} />
        </div></>}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => set("is_active", e.target.checked)} className="h-4 w-4 accent-emerald-600" />
          Activo (si lo apagas, se pausa)
        </label>
        <Button type="submit" fullWidth disabled={save.isPending}>Guardar</Button>
        {form.id && (
          <Button
            type="button"
            variant="outline"
            fullWidth
            className="text-deficit"
            onClick={async () => {
              await del.mutateAsync(form.id!);
              toast.show(isIncome ? "Ingreso fijo borrado" : "Pago fijo borrado");
              onClose();
            }}
          >
            Borrar (lo ya registrado se queda)
          </Button>
        )}
      </form>
    </Modal>
  );
}
