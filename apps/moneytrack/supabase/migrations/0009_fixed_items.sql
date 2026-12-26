-- =====================================================================
-- Money Track — ingresos y pagos fijos que se registran solos.
--   * auto_post: al llegar la fecha se crea el movimiento sin confirmar.
--   * Cambiar el monto fijo actualiza los meses futuros; cambiar UNO solo
--     (vacaciones, incapacidad) no toca los demás.
-- =====================================================================

alter table public.recurring_templates
  add column auto_post boolean not null default false,
  add column due_day_2 int check (due_day_2 between 1 and 31);
alter table public.recurring_templates
  add constraint auto_post_needs_amount check (not auto_post or coalesce(amount_est, 0) > 0),
  add constraint semimonthly_needs_days check (
    frequency <> 'semimonthly' or (due_day is not null and due_day_2 is not null and due_day <> due_day_2));

-- occurrence_on: la fecha que le toca según la plantilla. due_date puede moverse (posponer) sin que
-- la instancia original se vuelva a generar. customized: el usuario la cambió solo para ese período.
alter table public.scheduled_payments
  add column occurrence_on date,
  add column customized boolean not null default false;
update public.scheduled_payments set occurrence_on = due_date;
alter table public.scheduled_payments
  alter column occurrence_on set not null,
  drop constraint scheduled_payments_template_id_due_date_key,
  add constraint scheduled_payments_occurrence_key unique (template_id, occurrence_on);

-- El servidor está en UTC: a las 6 p. m. en Costa Rica ya sería "mañana".
create or replace function public.today_cr()
returns date language sql stable set search_path = public
as $$ select (now() at time zone 'America/Costa_Rica')::date $$;

create or replace function public.day_in_month(p_month date, p_day int)
returns date language sql immutable set search_path = public
as $$
  select least(date_trunc('month', p_month)::date + (p_day - 1),
               (date_trunc('month', p_month) + interval '1 month - 1 day')::date)
$$;

drop function public.generate_scheduled_payments(date);
drop function public.occurrence_date(public.recurrence_freq, date, int, int);

create function public.occurrence_date(p_freq public.recurrence_freq, p_start date, p_day int, p_day_2 int, p_n int)
returns date language sql immutable set search_path = public
as $$
  select case p_freq
    when 'weekly'   then p_start + 7 * p_n
    when 'biweekly' then p_start + 14 * p_n
    when 'monthly'  then public.day_in_month((date_trunc('month', p_start) + make_interval(months => p_n))::date,
                                             coalesce(p_day, extract(day from p_start)::int))
    when 'yearly'   then public.day_in_month((date_trunc('month', p_start) + make_interval(years => p_n))::date,
                                             coalesce(p_day, extract(day from p_start)::int))
    when 'semimonthly' then public.day_in_month((date_trunc('month', p_start) + make_interval(months => p_n / 2))::date,
                                             case when p_n % 2 = 0 then least(p_day, p_day_2) else greatest(p_day, p_day_2) end)
  end
$$;

-- ---------------------------------------------------------------------
-- Registrar los automáticos vencidos (con su fecha, no la de hoy).
-- skip locked: si el cron y la app corren a la vez, cada uno se registra una sola vez.
-- ---------------------------------------------------------------------
create function public.post_due_recurring()
returns int language plpgsql set search_path = public
as $$
declare
  r record;
  v_tx uuid;
  v_count int := 0;
begin
  for r in
    select sp.id, sp.user_id, sp.amount_est, sp.currency, sp.due_date,
           t.id as template_id, t.kind, t.category_id, t.paid_by, t.scope, t.name
    from public.scheduled_payments sp
    join public.recurring_templates t on t.id = sp.template_id
    where sp.status = 'pending' and t.auto_post and t.is_active
      and coalesce(sp.amount_est, 0) > 0 and sp.due_date <= public.today_cr()
      and (auth.uid() is null or sp.user_id = auth.uid())
    order by sp.due_date
    for update of sp skip locked
  loop
    insert into public.transactions (user_id, kind, amount, currency, occurred_on, category_id, paid_by, scope, note, recurring_template_id)
    values (r.user_id, r.kind, r.amount_est, r.currency, r.due_date, r.category_id, r.paid_by, r.scope, r.name, r.template_id)
    returning id into v_tx;
    update public.scheduled_payments set status = 'paid', transaction_id = v_tx where id = r.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Genera las instancias hasta p_until y registra las automáticas que ya tocan. Idempotente.
-- La llaman la app (solo lo del usuario) y el cron notify-due (todos).
create function public.generate_scheduled_payments(p_until date default null)
returns int language plpgsql set search_path = public
as $$
declare
  t       public.recurring_templates;
  d       date;
  n       int;
  v_until date := coalesce(p_until, public.today_cr() + 45);
  v_from  date := (date_trunc('month', public.today_cr()) - interval '1 month')::date;
  v_count int := 0;
  v_rows  int;
begin
  for t in
    select * from public.recurring_templates
    where is_active and (auth.uid() is null or user_id = auth.uid())
  loop
    n := 0;
    loop
      d := public.occurrence_date(t.frequency, t.start_on, t.due_day, t.due_day_2, n);
      exit when d > v_until or (t.end_on is not null and d > t.end_on) or n > 2000;
      if d >= v_from and d >= t.start_on then
        insert into public.scheduled_payments (user_id, template_id, occurrence_on, due_date, amount_est, currency)
        values (t.user_id, t.id, d, d, t.amount_est, t.currency)
        on conflict (template_id, occurrence_on) do nothing;
        get diagnostics v_rows = row_count;
        v_count := v_count + v_rows;
      end if;
      n := n + 1;
    end loop;
  end loop;
  return v_count + public.post_due_recurring();
end;
$$;

-- ---------------------------------------------------------------------
-- "Solo este mes": cambiar monto o fecha de una instancia la marca como personalizada.
-- ---------------------------------------------------------------------
create function public.scheduled_payment_customized()
returns trigger language plpgsql set search_path = public
as $$
begin
  if auth.uid() is not null and new.status = 'pending'
     and (new.amount_est is distinct from old.amount_est or new.due_date <> old.due_date) then
    new.customized := true;
  end if;
  return new;
end;
$$;
create trigger scheduled_payment_customized before update on public.scheduled_payments
  for each row execute function public.scheduled_payment_customized();

-- "De aquí en adelante": cambiar la plantilla rehace lo futuro sin registrar. Lo ya registrado no
-- se toca. Lo personalizado se respeta, salvo que cambien las fechas o se pause.
create function public.recurring_template_changed()
returns trigger language plpgsql set search_path = public
as $$
declare
  v_all boolean := not new.is_active
    or (new.frequency, new.due_day, new.due_day_2, new.start_on, new.end_on)
       is distinct from (old.frequency, old.due_day, old.due_day_2, old.start_on, old.end_on);
begin
  delete from public.scheduled_payments
  where template_id = new.id and status = 'pending' and occurrence_on >= public.today_cr()
    and (v_all or not customized);
  return new;
end;
$$;
create trigger recurring_template_changed after update on public.recurring_templates
  for each row execute function public.recurring_template_changed();

-- ---------------------------------------------------------------------
-- Avisos: los ingresos no "vencen", y los que se registran solos no se avisan.
-- ---------------------------------------------------------------------
create or replace function public.build_due_notifications()
returns int language plpgsql security definer set search_path = public
as $$
declare
  v_rows  int;
  v_today date := public.today_cr();
begin
  insert into public.notifications (user_id, type, title, body, url, ref_id)
  select sp.user_id,
         case when sp.due_date < v_today then 'payment_overdue' else 'payment_due' end,
         case when t.kind = 'income' then '¿Ya recibiste este ingreso? ' || t.name
              when sp.due_date < v_today then 'Pago atrasado: ' || t.name
              when sp.due_date = v_today then 'Vence hoy: ' || t.name
              when sp.due_date = v_today + 1 then 'Vence mañana: ' || t.name
              else 'Vence el ' || to_char(sp.due_date, 'DD/MM') || ': ' || t.name end,
         case when sp.amount_est is null then null
              when sp.currency = 'CRC' then '₡' || replace(to_char(round(sp.amount_est), 'FM999,999,999,999'), ',', '.')
              else (case sp.currency when 'USD' then '$' else '€' end)
                   || translate(to_char(sp.amount_est, 'FM999,999,999,990.00'), ',.', '.,') end,
         '/pagos',
         sp.id
  from public.scheduled_payments sp
  join public.recurring_templates t on t.id = sp.template_id
  join public.profiles p on p.id = sp.user_id
  where sp.status = 'pending'
    and case when t.kind = 'income' then not t.auto_post and sp.due_date <= v_today
             else sp.due_date <= v_today + p.reminder_days_before end
  on conflict (user_id, type, ref_id) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.post_due_recurring() from public, anon;
revoke all on function public.generate_scheduled_payments(date) from public, anon;
grant execute on function public.post_due_recurring(), public.generate_scheduled_payments(date) to authenticated, service_role;
revoke all on function public.scheduled_payment_customized(), public.recurring_template_changed() from public, anon, authenticated;
