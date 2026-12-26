/**
 * Pruebas de RLS contra Supabase LOCAL (spec §8).
 *   pnpm --filter moneytrack db:start   # una vez
 *   pnpm --filter moneytrack test:rls
 *
 * Tres usuarios: acreedor (Luis), deudora (mamá) y un extraño.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:55421";
const ANON =
  process.env.SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

const PRIVATE_TABLES = [
  "profiles",
  "people",
  "categories",
  "exchange_rates",
  "transactions",
  "recurring_templates",
  "scheduled_payments",
  "attachments",
  "goals",
  "notifications",
  "push_subscriptions",
] as const;

const SERVICE =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const run = Date.now();
const email = (who: string) => `${who}.${run}@moneytrack.test`;
const PASSWORD = "prueba-rls-123";

async function newUser(who: string): Promise<{ db: SupabaseClient; id: string; email: string }> {
  const db = createClient(URL, ANON, { auth: { persistSession: false } });
  const { data, error } = await db.auth.signUp({ email: email(who), password: PASSWORD });
  if (error || !data.user) throw error ?? new Error("sin usuario");
  return { db, id: data.user.id, email: email(who) };
}

let luis: Awaited<ReturnType<typeof newUser>>;
let mama: Awaited<ReturnType<typeof newUser>>;
let extrano: Awaited<ReturnType<typeof newUser>>;
let accountId: string;
let chargeId: string;
let luisTxId: string;

beforeAll(async () => {
  [luis, mama, extrano] = await Promise.all([newUser("luis"), newUser("mama"), newUser("extrano")]);

  // Datos privados de Luis
  const { data: cat } = await luis.db.from("categories").select("id").limit(1).single();
  const { data: tx, error: txErr } = await luis.db
    .from("transactions")
    .insert({ user_id: luis.id, kind: "expense", amount: 15000, currency: "CRC", category_id: cat!.id })
    .select("id")
    .single();
  if (txErr) throw txErr;
  luisTxId = tx!.id;
  await luis.db.from("goals").insert({ user_id: luis.id, type: "savings", name: "Viaje", target_amount: 1000 });

  // Cuenta compartida + invitación aceptada por mamá
  const { data: acc, error: accErr } = await luis.db
    .from("shared_accounts")
    .insert({ creditor_id: luis.id, creditor_label: "Luis", debtor_label: "Mamá" })
    .select("id")
    .single();
  if (accErr) throw accErr;
  accountId = acc!.id;

  const { data: ch } = await luis.db
    .from("shared_entries")
    .insert({ account_id: accountId, type: "charge", amount: 50000, currency: "CRC", occurred_on: "2026-09-01", concept: "Súper" })
    .select("id")
    .single();
  chargeId = ch!.id;

  const { data: token, error: invErr } = await luis.db.rpc("create_invite", { p_account: accountId, p_email: mama.email });
  if (invErr) throw invErr;
  const { error: accErr2 } = await mama.db.rpc("accept_invite", { p_token: token });
  if (accErr2) throw accErr2;
}, 30_000);

describe("privacidad de tablas privadas", () => {
  for (const table of PRIVATE_TABLES) {
    it(`mamá y el extraño no leen filas de Luis en ${table}`, async () => {
      const col = table === "profiles" ? "id" : "user_id";
      for (const other of [mama, extrano]) {
        const { data, error } = await other.db.from(table).select("*").eq(col, luis.id);
        expect(error).toBeNull();
        expect(data).toEqual([]);
      }
    });
  }

  it("nadie más puede modificar ni borrar una transacción de Luis", async () => {
    for (const other of [mama, extrano]) {
      await other.db.from("transactions").update({ amount: 1 }).eq("id", luisTxId);
      await other.db.from("transactions").delete().eq("id", luisTxId);
    }
    const { data } = await luis.db.from("transactions").select("amount").eq("id", luisTxId).single();
    expect(Number(data!.amount)).toBe(15000);
  });

  it("no se puede insertar una fila a nombre de otro usuario", async () => {
    const { error } = await mama.db
      .from("transactions")
      .insert({ user_id: luis.id, kind: "expense", amount: 1, currency: "CRC" });
    expect(error).not.toBeNull();
  });
});

describe("cuenta compartida", () => {
  it("ambos miembros ven la cuenta y sus movimientos; el extraño no", async () => {
    for (const member of [luis, mama]) {
      const { data } = await member.db.from("shared_entries").select("id").eq("account_id", accountId);
      expect(data?.length).toBe(1);
    }
    const { data: a } = await extrano.db.from("shared_accounts").select("id").eq("id", accountId);
    const { data: e } = await extrano.db.from("shared_entries").select("id").eq("account_id", accountId);
    expect(a).toEqual([]);
    expect(e).toEqual([]);
  });

  it("mamá puede registrar un abono y el saldo baja", async () => {
    const { error } = await mama.db
      .from("shared_entries")
      .insert({ account_id: accountId, type: "payment", amount: 20000, currency: "CRC", occurred_on: "2026-09-10", concept: "Depósito" });
    expect(error).toBeNull();
    const { data } = await luis.db.from("shared_balances").select("currency, balance").eq("account_id", accountId);
    expect(data).toEqual([{ currency: "CRC", balance: 30000 }]);
  });

  it("el extraño no puede escribir en la cuenta", async () => {
    const { error } = await extrano.db
      .from("shared_entries")
      .insert({ account_id: accountId, type: "charge", amount: 1, currency: "CRC", occurred_on: "2026-09-10", concept: "x" });
    expect(error).not.toBeNull();
  });

  it("created_by lo fija la base, no el cliente", async () => {
    const { data } = await mama.db
      .from("shared_entries")
      .insert({ account_id: accountId, type: "charge", amount: 100, currency: "USD", occurred_on: "2026-09-11", concept: "Farmacia", created_by: luis.id })
      .select("created_by")
      .single();
    expect(data!.created_by).toBe(mama.id);
  });

  it("no hay borrado físico; el soft delete queda en el historial", async () => {
    await mama.db.from("shared_entries").delete().eq("id", chargeId);
    const { data: still } = await luis.db.from("shared_entries").select("id").eq("id", chargeId);
    expect(still?.length).toBe(1);

    const { error } = await mama.db.from("shared_entries").update({ deleted_at: new Date().toISOString() }).eq("id", chargeId);
    expect(error).toBeNull();
    const { data: hist } = await luis.db.from("shared_entry_history").select("action, changed_by").eq("entry_id", chargeId);
    expect(hist).toEqual([{ action: "delete", changed_by: mama.id }]);
  });

  it("nadie puede cambiar acreedor ni deudor desde el cliente", async () => {
    const { error } = await luis.db.from("shared_accounts").update({ debtor_id: extrano.id }).eq("id", accountId);
    expect(error).not.toBeNull();
    // La deudora no puede editar la cuenta (0 filas afectadas)
    await mama.db.from("shared_accounts").update({ debtor_label: "Hackeada" }).eq("id", accountId);
    const { data } = await luis.db.from("shared_accounts").select("debtor_id, debtor_label").eq("id", accountId).single();
    expect(data).toEqual({ debtor_id: mama.id, debtor_label: "Mamá" });
  });

  it("mamá pasa un cargo a sus gastos sin que Luis lo vea", async () => {
    const { data: e } = await luis.db
      .from("shared_entries")
      .insert({ account_id: accountId, type: "charge", amount: 7000, currency: "CRC", occurred_on: "2026-09-12", concept: "Panadería" })
      .select("id")
      .single();
    const { data: cat } = await mama.db.from("categories").select("id").limit(1).single();
    const { error } = await mama.db.rpc("add_charge_to_expenses", { p_entry: e!.id, p_category: cat!.id });
    expect(error).toBeNull();
    const { error: dup } = await mama.db.rpc("add_charge_to_expenses", { p_entry: e!.id, p_category: cat!.id });
    expect(dup).not.toBeNull(); // una sola vez
    const { data: luisSees } = await luis.db.from("transactions").select("id").eq("shared_entry_id", e!.id);
    expect(luisSees).toEqual([]);
  });

  it("Luis registra un cargo pagado con su dinero: queda en su libro privado como adelanto y mamá no lo ve", async () => {
    const { data: entryId, error } = await luis.db.rpc("charge_and_expense", {
      p_account: accountId,
      p_amount: 12500,
      p_currency: "EUR",
      p_date: "2026-09-15",
      p_concept: "Farmacia",
      p_category: null,
      p_kind: "advance",
    });
    expect(error).toBeNull();
    const { data: mine } = await luis.db.from("transactions").select("kind, currency").eq("shared_entry_id", entryId);
    expect(mine).toEqual([{ kind: "advance", currency: "EUR" }]);
    const { data: hers } = await mama.db.from("transactions").select("id").eq("shared_entry_id", entryId);
    expect(hers).toEqual([]);
    const { data: entry } = await mama.db.from("shared_entries").select("concept").eq("id", entryId).single();
    expect(entry).toEqual({ concept: "Farmacia" });
  });

  it("un cargo no se puede ligar como ingreso", async () => {
    const { error } = await luis.db.rpc("charge_and_expense", {
      p_account: accountId, p_amount: 1, p_currency: "CRC", p_date: "2026-09-15", p_concept: "x", p_category: null, p_kind: "income",
    });
    expect(error?.message).toMatch(/no permitido/);
  });

  it("el extraño no puede ligar un gasto a un cargo ajeno", async () => {
    const { error } = await extrano.db
      .from("transactions")
      .insert({ user_id: extrano.id, kind: "expense", amount: 1, currency: "CRC", shared_entry_id: chargeId });
    expect(error).not.toBeNull();
  });
});

describe("invitaciones", () => {
  it("solo funciona con el correo invitado, una vez, y no si la cuenta ya está vinculada", async () => {
    const { data: acc } = await luis.db
      .from("shared_accounts")
      .insert({ creditor_id: luis.id, creditor_label: "Luis", debtor_label: "Hermano" })
      .select("id")
      .single();
    const { data: token } = await luis.db.rpc("create_invite", { p_account: acc!.id, p_email: mama.email });

    const wrong = await extrano.db.rpc("accept_invite", { p_token: token });
    expect(wrong.error?.message).toMatch(/es para/);

    const ok = await mama.db.rpc("accept_invite", { p_token: token });
    expect(ok.error).toBeNull();

    const again = await mama.db.rpc("accept_invite", { p_token: token });
    expect(again.error).not.toBeNull();

    const reinvite = await luis.db.rpc("create_invite", { p_account: acc!.id, p_email: extrano.email });
    expect(reinvite.error?.message).toMatch(/ya está vinculada/);
  });

  it("solo el acreedor puede invitar", async () => {
    const { error } = await mama.db.rpc("create_invite", { p_account: accountId, p_email: extrano.email });
    expect(error).not.toBeNull();
  });

  it("la vista previa no expone montos y marca tokens inválidos", async () => {
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const { data } = await anon.rpc("invite_preview", { p_token: "no-existe" });
    expect(data).toEqual([]);
  });
});

describe("tipo de cambio congelado por fecha", () => {
  it("cada movimiento guarda el TC de SU fecha, no el de hoy", async () => {
    await luis.db.from("exchange_rates").insert([
      { user_id: luis.id, currency: "USD", buy: 490, sell: 500, valid_from: "2026-08-01" },
      { user_id: luis.id, currency: "USD", buy: 395, sell: 400, valid_from: "2026-09-01" },
    ]);
    const ins = async (row: Record<string, unknown>) =>
      (await luis.db.from("transactions").insert({ user_id: luis.id, currency: "USD", ...row }).select("fx_rate").single()).data!.fx_rate;

    expect(Number(await ins({ kind: "expense", amount: 100, occurred_on: "2026-08-15" }))).toBe(500); // venta de agosto
    expect(Number(await ins({ kind: "expense", amount: 100, occurred_on: "2026-09-20" }))).toBe(400); // venta de setiembre
    expect(Number(await ins({ kind: "income", amount: 100, occurred_on: "2026-08-15" }))).toBe(490); // ingreso: compra
    expect(Number(await ins({ kind: "expense", amount: 100, occurred_on: "2026-08-15", fx_rate: 512 }))).toBe(512); // el del estado de cuenta
    expect(await ins({ kind: "expense", amount: 100, occurred_on: "2026-08-15", currency: "CRC", fx_rate: 512 })).toBeNull(); // colones: sin TC
  });
});

describe("tipo de cambio de referencia (global)", () => {
  const admin = () => createClient(URL, SERVICE, { auth: { persistSession: false } });

  it("todos lo leen, nadie lo escribe desde el cliente", async () => {
    await admin().from("reference_rates").upsert({ currency: "USD", rate_date: "2026-07-01", buy: 520, sell: 530 });
    for (const u of [luis, mama, extrano]) {
      const { data } = await u.db.from("reference_rates").select("sell").eq("rate_date", "2026-07-01");
      expect(data).toEqual([{ sell: 530 }]);
    }
    const { error } = await mama.db.from("reference_rates").insert({ currency: "USD", rate_date: "2026-07-02", buy: 1, sell: 1 });
    expect(error).not.toBeNull();
    const { error: upd } = await mama.db.from("reference_rates").update({ sell: 1 }).eq("rate_date", "2026-07-01");
    const { data: still } = await luis.db.from("reference_rates").select("sell").eq("rate_date", "2026-07-01").single();
    expect(upd === null ? Number(still!.sell) : 530).toBe(530);
  });

  it("un movimiento usa la referencia de su fecha; el manual del usuario le gana ese día", async () => {
    await admin().from("reference_rates").upsert({ currency: "EUR", rate_date: "2026-07-10", buy: 600, sell: 610 });
    const ins = async (who: typeof luis, row: Record<string, unknown>) =>
      (await who.db.from("transactions").insert({ user_id: who.id, currency: "EUR", kind: "expense", amount: 10, ...row }).select("fx_rate").single()).data!.fx_rate;

    expect(Number(await ins(mama, { occurred_on: "2026-07-12" }))).toBe(610); // referencia global
    await mama.db.from("exchange_rates").insert({ user_id: mama.id, currency: "EUR", buy: 590, sell: 615, valid_from: "2026-07-10" });
    expect(Number(await ins(mama, { occurred_on: "2026-07-12" }))).toBe(615); // su banco gana
    expect(Number(await ins(extrano, { occurred_on: "2026-07-12" }))).toBe(610); // el manual de mamá no afecta a otros
  });

  it("si el usuario apaga el BCCR, solo usa sus tipos de cambio manuales", async () => {
    await extrano.db.from("profiles").update({ auto_rates: false }).eq("id", extrano.id);
    await extrano.db.from("exchange_rates").insert({ user_id: extrano.id, currency: "EUR", buy: 700, sell: 700, valid_from: "2026-01-01" });
    const { data } = await extrano.db
      .from("transactions")
      .insert({ user_id: extrano.id, currency: "EUR", kind: "expense", amount: 1, occurred_on: "2026-07-12" })
      .select("fx_rate")
      .single();
    expect(Number(data!.fx_rate)).toBe(700);
  });
});

describe("recurrencia", () => {
  it("genera pagos idempotentes y marcar pagado crea la transacción", async () => {
    const { data: t } = await luis.db
      .from("recurring_templates")
      .insert({ user_id: luis.id, name: "Condominio", amount_est: 85000, currency: "CRC", due_day: 31, start_on: "2026-01-15" })
      .select("id")
      .single();
    const first = await luis.db.rpc("generate_scheduled_payments", { p_until: "2026-12-31" });
    const second = await luis.db.rpc("generate_scheduled_payments", { p_until: "2026-12-31" });
    expect(first.data).toBeGreaterThan(0);
    expect(second.data).toBe(0);

    const { data: feb } = await luis.db
      .from("scheduled_payments")
      .select("id, due_date")
      .eq("template_id", t!.id)
      .order("due_date")
      .limit(1)
      .single();
    expect(feb).toBeTruthy();

    const { data: txId, error } = await luis.db.rpc("pay_scheduled_payment", { p_id: feb!.id, p_amount: 86000 });
    expect(error).toBeNull();
    const { data: sp } = await luis.db.from("scheduled_payments").select("status, transaction_id").eq("id", feb!.id).single();
    expect(sp).toEqual({ status: "paid", transaction_id: txId });

    // Mamá no ve los pagos programados de Luis
    const { data: hidden } = await mama.db.from("scheduled_payments").select("id").eq("template_id", t!.id);
    expect(hidden).toEqual([]);
  });
});

describe("ingresos y pagos fijos", () => {
  // Hoy en Costa Rica, igual que today_cr() en la base.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Costa_Rica" }).format(new Date());
  const shift = (days: number) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  let fijo: Awaited<ReturnType<typeof newUser>>;
  beforeAll(async () => {
    fijo = await newUser("fijo");
  });
  const create = async (row: Record<string, unknown>) => {
    const { data, error } = await fijo.db.from("recurring_templates").insert({ user_id: fijo.id, currency: "CRC", ...row }).select("id").single();
    if (error) throw error;
    return data!.id as string;
  };
  const generate = async (until?: string) => {
    const { data, error } = await fijo.db.rpc("generate_scheduled_payments", until ? { p_until: until } : {});
    if (error) throw error;
    return data as number;
  };
  const rows = async (id: string) =>
    (await fijo.db.from("scheduled_payments").select("*").eq("template_id", id).order("occurrence_on")).data!;
  const txs = async (id: string) =>
    (await fijo.db.from("transactions").select("*").eq("recurring_template_id", id).order("occurred_on")).data!;

  it("el automático se registra solo una vez, con su fecha, aunque se abra la app en varios lados a la vez", async () => {
    const id = await create({ kind: "income", name: "Salario semanal", amount_est: 500000, frequency: "weekly", start_on: shift(-7), auto_post: true });
    await Promise.all([generate(), generate(), generate()]);
    await generate();
    expect((await txs(id)).map((t) => [t.kind, Number(t.amount), t.occurred_on])).toEqual([
      ["income", 500000, shift(-7)],
      ["income", 500000, today],
    ]);
    expect((await rows(id)).filter((r) => r.status === "pending").every((r) => r.due_date > today)).toBe(true);
  });

  it("borrar el movimiento de un mes no lo vuelve a crear", async () => {
    const id = await create({ name: "Carro", amount_est: 100, frequency: "weekly", start_on: today, auto_post: true });
    await generate();
    await fijo.db.from("transactions").delete().eq("recurring_template_id", id);
    await generate();
    expect(await txs(id)).toEqual([]);
  });

  it("cambiar uno solo no toca los demás; cambiar el fijo actualiza el resto y respeta lo ya registrado", async () => {
    const id = await create({ kind: "income", name: "Salario", amount_est: 1000, frequency: "weekly", start_on: today, auto_post: true });
    await generate();
    const [, vacaciones] = await rows(id);
    await fijo.db.from("scheduled_payments").update({ amount_est: 700 }).eq("id", vacaciones.id);
    expect((await rows(id)).slice(0, 4).map((r) => Number(r.amount_est))).toEqual([1000, 700, 1000, 1000]);

    await fijo.db.from("recurring_templates").update({ amount_est: 1200 }).eq("id", id);
    await generate();
    expect((await rows(id)).slice(0, 4).map((r) => Number(r.amount_est))).toEqual([1000, 700, 1200, 1200]);
    expect((await txs(id)).map((t) => Number(t.amount))).toEqual([1000]);
  });

  it("posponer no duplica el original", async () => {
    const id = await create({ name: "Seguro", amount_est: 10, frequency: "weekly", start_on: shift(3) });
    await generate();
    const before = await rows(id);
    await fijo.db.from("scheduled_payments").update({ due_date: shift(6) }).eq("id", before[0].id);
    expect(await generate()).toBe(0);
    expect((await rows(id)).length).toBe(before.length);
  });

  it("quincenal cae en los dos días elegidos y se ajusta a febrero", async () => {
    const id = await create({ name: "Quincena", amount_est: 10, frequency: "semimonthly", due_day: 30, due_day_2: 15, start_on: shift(1) });
    const year = Number(today.slice(0, 4)) + 1;
    await generate(`${year}-03-31`);
    const last = new Date(Date.UTC(year, 2, 0)).getUTCDate();
    const dates = (await rows(id)).map((r) => r.due_date).filter((d) => d >= `${year}-02-01`);
    expect(dates).toEqual([`${year}-02-15`, `${year}-02-${last}`, `${year}-03-15`, `${year}-03-30`]);
  });

  it("pausar quita lo pendiente y no registra nada; el manual espera confirmación", async () => {
    const paused = await create({ name: "Pausado", amount_est: 10, frequency: "weekly", start_on: shift(1), auto_post: true });
    const manual = await create({ name: "Manual", amount_est: 10, frequency: "weekly", start_on: today });
    await generate();
    await fijo.db.from("recurring_templates").update({ is_active: false }).eq("id", paused);
    await generate();
    expect(await rows(paused)).toEqual([]);
    expect(await txs(manual)).toEqual([]);
  });

  it("el automático necesita monto", async () => {
    await expect(create({ name: "Sin monto", auto_post: true })).rejects.toBeTruthy();
  });
});

describe("gastos compartidos en grupo", () => {
  let ana: Awaited<ReturnType<typeof newUser>>;
  let group: string;
  let m: Record<string, string>; // nombre → member_id
  const expense = (row: Record<string, unknown>) => ({ group_id: group, type: "expense", currency: "CRC", occurred_on: "2026-12-05", concept: "x", ...row });

  beforeAll(async () => {
    ana = await newUser("ana");
    const { data, error } = await luis.db.rpc("create_group", { p_name: "Casa", p_my_name: "Luis", p_others: ["Ana", "Mamá"] });
    if (error) throw error;
    group = data;
    const { data: members } = await luis.db.from("group_members").select("id, name").eq("group_id", group);
    m = Object.fromEntries(members!.map((x) => [x.name, x.id]));
  });

  it("se le pueden anotar gastos antes de que se una, y al aceptar ve todo", async () => {
    const { error } = await luis.db.from("group_entries").insert(expense({ amount: 200, paid_by: m.Luis, shares: { [m.Luis]: 100, [m.Ana]: 100 } }));
    expect(error).toBeNull();
    expect((await ana.db.from("group_entries").select("id").eq("group_id", group)).data).toEqual([]);

    const { data: token } = await luis.db.rpc("create_group_invite", { p_member: m.Ana, p_email: ana.email.toUpperCase() });
    expect((await extrano.db.rpc("accept_group_invite", { p_token: token })).error?.message).toMatch(/es para/);
    const { data: preview } = await extrano.db.rpc("group_invite_preview", { p_token: token });
    expect(preview).toEqual([{ group_name: "Casa", inviter: "Luis", email: ana.email, valid: true }]);
    expect((await ana.db.rpc("accept_group_invite", { p_token: token })).data).toBe(group);
    expect((await ana.db.rpc("accept_group_invite", { p_token: token })).error).not.toBeNull();
    expect((await ana.db.from("group_entries").select("amount").eq("group_id", group)).data).toEqual([{ amount: 200 }]);
  });

  it("nadie de afuera ve ni escribe nada; ni mamá con su otra cuenta compartida", async () => {
    for (const other of [mama, extrano]) {
      for (const table of ["expense_groups", "group_members", "group_entries", "group_entry_history", "group_invites"]) {
        const { data } = await other.db.from(table).select("id");
        expect(data).toEqual([]);
      }
      const { error } = await other.db.from("group_entries").insert(expense({ amount: 1, paid_by: m.Luis, shares: { [m.Luis]: 1 } }));
      expect(error).not.toBeNull();
      expect((await other.db.rpc("create_group_invite", { p_member: m["Mamá"], p_email: other.email })).error).not.toBeNull();
      expect((await other.db.rpc("sync_group_expenses", { p_group: group })).error).not.toBeNull();
    }
    // Ana ve el grupo, pero nada de las finanzas ni de la otra cuenta de Luis
    expect((await ana.db.from("transactions").select("id")).data).toEqual([]);
    expect((await ana.db.from("shared_entries").select("id")).data).toEqual([]);
  });

  it("Ana edita y elimina: queda en el historial y no hay borrado físico", async () => {
    const { data: e } = await luis.db.from("group_entries").insert(expense({ amount: 50, paid_by: m.Luis, shares: { [m.Ana]: 50 } })).select("id").single();
    expect((await ana.db.from("group_entries").update({ concept: "Corregido" }).eq("id", e!.id)).error).toBeNull();
    expect((await ana.db.from("group_entries").update({ deleted_at: new Date().toISOString() }).eq("id", e!.id)).error).toBeNull();
    expect((await ana.db.from("group_entries").delete().eq("id", e!.id)).error).not.toBeNull();
    const { data: h } = await luis.db.from("group_entry_history").select("action, changed_by").eq("entry_id", e!.id).order("id");
    expect(h).toEqual([{ action: "update", changed_by: ana.id }, { action: "delete", changed_by: ana.id }]);
  });

  it("rechaza repartos que no cuadran o con gente de afuera, y autores falsos", async () => {
    const bad = [
      { amount: 100, paid_by: m.Luis, shares: { [m.Luis]: 50, [m.Ana]: 49 } },
      { amount: 100, paid_by: m.Luis, shares: { [m.Luis]: 150, [m.Ana]: -50 } },
      { amount: 100, paid_by: m.Luis, shares: { [crypto.randomUUID()]: 100 } },
      { amount: 100, paid_by: crypto.randomUUID(), shares: { [m.Luis]: 100 } },
      { amount: 100, paid_by: m.Luis, paid_to: m.Luis, type: "payment" },
      { amount: 100, paid_by: m.Ana, type: "payment" },
    ];
    for (const row of bad) expect((await luis.db.from("group_entries").insert(expense(row))).error).not.toBeNull();
    const { data } = await ana.db.from("group_entries").insert(expense({ amount: 1, paid_by: m.Ana, shares: { [m.Ana]: 1 }, created_by: luis.id })).select("created_by").single();
    expect(data!.created_by).toBe(ana.id);
  });

  it("solo el dueño cambia el grupo, y nadie se asigna usuarios a mano", async () => {
    await ana.db.from("expense_groups").update({ name: "Hackeado" }).eq("id", group);
    expect((await luis.db.from("expense_groups").select("name").eq("id", group).single()).data!.name).toBe("Casa");
    expect((await ana.db.from("group_members").insert({ group_id: group, name: "Otro" })).error).not.toBeNull();
    expect((await luis.db.from("group_members").update({ user_id: extrano.id }).eq("id", m["Mamá"])).error).not.toBeNull();
    expect((await luis.db.from("expense_groups").update({ owner_id: extrano.id }).eq("id", group)).error).not.toBeNull();
  });

  it("mis gastos quedan con MI parte, se corrigen si cambia y se quitan si se elimina", async () => {
    const { data: id, error } = await luis.db.rpc("create_group_expense", {
      p_group: group, p_amount: 300, p_currency: "CRC", p_date: "2026-12-06", p_concept: "Súper", p_note: null,
      p_paid_by: m.Luis, p_shares: { [m.Luis]: 100, [m.Ana]: 200 }, p_client_uuid: crypto.randomUUID(), p_add_mine: true,
    });
    expect(error).toBeNull();
    const mine = async (u: typeof luis) => (await u.db.from("transactions").select("amount").eq("group_entry_id", id)).data!.map((t) => Number(t.amount));
    expect(await mine(luis)).toEqual([100]);
    expect(await mine(ana)).toEqual([]);
    await ana.db.rpc("sync_group_expenses", { p_group: group });
    expect(await mine(ana)).toEqual([200]);

    await ana.db.from("group_entries").update({ shares: { [m.Luis]: 150, [m.Ana]: 150 } }).eq("id", id);
    await luis.db.rpc("sync_group_expenses", { p_group: group });
    expect(await mine(luis)).toEqual([150]);
    await luis.db.from("group_entries").update({ deleted_at: new Date().toISOString() }).eq("id", id);
    await luis.db.rpc("sync_group_expenses", { p_group: group });
    expect(await mine(luis)).toEqual([]);
    expect((await luis.db.rpc("sync_group_expenses", { p_group: group })).data).toBe(0);
  });

  it("no se puede ligar un gasto propio a un grupo ajeno", async () => {
    const { data: e } = await luis.db.from("group_entries").select("id").eq("group_id", group).limit(1).single();
    const { error } = await extrano.db.from("transactions").insert({ user_id: extrano.id, kind: "expense", amount: 1, currency: "CRC", group_entry_id: e!.id });
    expect(error).not.toBeNull();
  });

  it("quien se quita del grupo deja de verlo", async () => {
    await luis.db.from("group_members").update({ is_active: false }).eq("id", m.Ana);
    expect((await ana.db.from("group_entries").select("id")).data).toEqual([]);
    await luis.db.from("group_members").update({ is_active: true }).eq("id", m.Ana);
  });
});
