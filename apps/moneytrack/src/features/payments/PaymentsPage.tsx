import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, Input, Modal, cn, useToast } from "@titoapps/ui";
import { formatDay, parseISODate, todayISO } from "@/lib/dates";
import { formatMoney, parseAmount, CURRENCY_SYMBOL } from "@/lib/money";
import { errorMessage } from "@/lib/errors";
import { paymentGroup, paymentState, paymentStateLabel } from "@/lib/payments";
import { PageHeader } from "@/components/PageHeader";
import { Empty, Loading } from "@/components/Empty";
import { usePayScheduled, useScheduledPayments, useTemplates, useUpdateScheduled } from "@/features/data/planning";
import type { ScheduledPayment } from "@/lib/supabase/types";

const GROUPS = [
  { key: "overdue", title: "Atrasados" },
  { key: "week", title: "Esta semana" },
  { key: "later", title: "Más adelante" },
  { key: "done", title: "Registrados u omitidos" },
] as const;

/** S7: próximos pagos e ingresos con estados y acciones. */
export function PaymentsPage() {
  const q = useScheduledPayments();
  const { data: templates = [] } = useTemplates();
  const update = useUpdateScheduled();
  const toast = useToast();
  const [paying, setPaying] = useState<ScheduledPayment | null>(null);
  const [changing, setChanging] = useState<ScheduledPayment | null>(null);
  const today = todayISO();
  const daysToSunday = 7 - (parseISODate(today).getDay() || 7);
  const tpl = new Map(templates.map((t) => [t.id, t]));

  const withState = (q.data ?? []).map((p) => ({ p, st: paymentState(p.due_date, p.status, today) }));
  const grouped = GROUPS.map((g) => ({
    ...g,
    items: withState.filter(({ st }) => paymentGroup(st, daysToSunday) === g.key),
  })).map((g) => (g.key === "done" ? { ...g, items: g.items.slice(-8).reverse() } : g));

  const skip = (p: ScheduledPayment, status: "skipped" | "pending") =>
    update.mutate({ id: p.id, status }, { onError: (e) => toast.show(errorMessage(e), "danger") });

  return (
    <div>
      <PageHeader title="Lo que viene" back action={<Link to="/recurrentes" className="px-3 text-sm font-semibold text-primary">Fijos</Link>} />
      {q.isLoading ? (
        <Loading />
      ) : withState.length === 0 ? (
        <Empty title="No hay nada programado" action={<Link to="/recurrentes" className="font-semibold text-primary">Agregar ingresos y pagos fijos</Link>}>
          Agrega lo que se repite (salario, préstamo, condominio) y aparecerá aquí cada mes.
        </Empty>
      ) : (
        <div className="px-4 pb-6">
          {grouped
            .filter((g) => g.items.length > 0)
            .map((g) => (
              <section key={g.key}>
                <h2 className="section-title">{g.title}</h2>
                <ul className="card divide-y divide-border p-0">
                  {g.items.map(({ p, st }) => {
                    const t = tpl.get(p.template_id);
                    const isIncome = t?.kind === "income";
                    return (
                    <li key={p.id} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          <span className="block font-semibold">{t?.name ?? "Pago"}</span>
                          <span
                            className={cn(
                              "text-sm",
                              st.kind === "overdue" ? "font-semibold text-deficit" : st.kind === "today" || st.kind === "tomorrow" ? "font-semibold text-amber-600" : "text-muted",
                            )}
                          >
                            {paymentStateLabel(st, isIncome)} · {formatDay(p.due_date)}
                          </span>
                        </span>
                        {p.amount_est !== null && (
                          <span className={cn("amount", isIncome && "text-emerald-700 dark:text-emerald-300")}>
                            {isIncome && "+"}
                            {formatMoney(p.amount_est, p.currency)}
                          </span>
                        )}
                      </div>
                      {p.status === "pending" && (t?.auto_post || p.customized) && (
                        <p className="mt-0.5 text-xs text-muted">
                          {[t?.auto_post ? "Se registra solo" : null, p.customized ? "Cambiado solo esta vez" : null].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {p.status === "pending" && (
                        <div className="mt-2 flex gap-2">
                          {!t?.auto_post && <Button size="sm" onClick={() => setPaying(p)}>{isIncome ? "Ya lo recibí" : "Marcar pagado"}</Button>}
                          <Button size="sm" variant="ghost" onClick={() => setChanging(p)}>Cambiar solo este</Button>
                          <Button size="sm" variant="ghost" onClick={() => skip(p, "skipped")}>Omitir</Button>
                        </div>
                      )}
                      {p.status === "skipped" && (
                        <button type="button" className="mt-1 text-sm font-semibold text-primary" onClick={() => skip(p, "pending")}>
                          Volver a pendiente
                        </button>
                      )}
                      {p.status === "paid" && p.transaction_id && (
                        <Link to={`/movimientos/${p.transaction_id}`} className="mt-1 inline-block text-sm font-semibold text-primary">
                          Cambiar el monto
                        </Link>
                      )}
                    </li>
                    );
                  })}
                </ul>
              </section>
            ))}
        </div>
      )}
      <PaySheet payment={paying} name={paying ? tpl.get(paying.template_id)?.name ?? "" : ""} isIncome={paying ? tpl.get(paying.template_id)?.kind === "income" : false} onClose={() => setPaying(null)} />
      <ChangeOneSheet payment={changing} name={changing ? tpl.get(changing.template_id)?.name ?? "" : ""} onClose={() => setChanging(null)} />
    </div>
  );
}

/** Cambia monto o fecha de una sola instancia (vacaciones, incapacidad); el fijo queda igual. */
function ChangeOneSheet({ payment, name, onClose }: { payment: ScheduledPayment | null; name: string; onClose: () => void }) {
  const update = useUpdateScheduled();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [ref, setRef] = useState<ScheduledPayment | null>(null);
  if (payment !== ref) {
    setRef(payment);
    if (payment) {
      setAmount(payment.amount_est !== null ? String(payment.amount_est).replace(".", ",") : "");
      setDate(payment.due_date);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = parseAmount(amount);
    if (!payment || !value) return toast.show("Escribe un monto mayor que cero", "danger");
    try {
      await update.mutateAsync({ id: payment.id, amount_est: value, due_date: date });
      toast.show("Cambiado solo esta vez", "success");
      onClose();
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  return (
    <Modal open={Boolean(payment)} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-lg font-bold">Cambiar solo este: {name}</h2>
        <p className="text-sm text-muted">Los demás siguen con el monto fijo de siempre.</p>
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">Monto ({CURRENCY_SYMBOL[payment?.currency ?? "CRC"]})</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="amount" required />
          </label>
          <label>
            <span className="label">Fecha</span>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <Button type="submit" fullWidth disabled={update.isPending}>Guardar cambio</Button>
      </form>
    </Modal>
  );
}

export function PaySheet({ payment, name, isIncome = false, onClose }: { payment: ScheduledPayment | null; name: string; isIncome?: boolean; onClose: () => void }) {
  const pay = usePayScheduled();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayISO());
  const [lastId, setLastId] = useState<string | null>(null);
  if (payment && payment.id !== lastId) {
    setLastId(payment.id);
    setAmount(payment.amount_est !== null ? String(payment.amount_est).replace(".", ",") : "");
    setDate(todayISO());
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = parseAmount(amount);
    if (!payment || !value) return;
    try {
      await pay.mutateAsync({ id: payment.id, amount: value, date });
      toast.show(isIncome ? "Ingreso registrado en tus movimientos" : "Pago registrado en tus movimientos", "success");
      onClose();
    } catch (err) {
      toast.show(errorMessage(err), "danger");
    }
  }

  return (
    <Modal open={Boolean(payment)} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <h2 className="text-lg font-bold">{isIncome ? `Recibí ${name}` : `Pagar ${name}`}</h2>
        <p className="text-sm text-muted">Se crea el movimiento con el monto real. Puedes ajustarlo si cambió este mes.</p>
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">Monto ({CURRENCY_SYMBOL[payment?.currency ?? "CRC"]})</span>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="amount" required />
          </label>
          <label>
            <span className="label">{isIncome ? "Fecha en que entró" : "Fecha de pago"}</span>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        <Button type="submit" fullWidth disabled={pay.isPending}>{isIncome ? "Registrar ingreso" : "Marcar pagado"}</Button>
      </form>
    </Modal>
  );
}
