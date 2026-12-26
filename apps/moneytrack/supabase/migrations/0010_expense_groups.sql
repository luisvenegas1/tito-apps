-- =====================================================================
-- Money Track — gastos compartidos entre dos o más personas.
-- Cada gasto dice quién lo pagó y cuánto le toca a cada quien (shares). El saldo sale de ahí:
--   lo que pagué − lo que me tocaba + pagos que hice − pagos que recibí.
-- RLS por MEMBRESÍA del grupo. Las tablas privadas no cambian.
-- =====================================================================

create type public.group_entry_type as enum ('expense', 'payment');

create table public.expense_groups (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid references auth.users(id) on delete set null,
  name             text not null check (length(trim(name)) > 0),
  default_payer_id uuid, -- quién paga normalmente (p. ej. el dueño de la tarjeta)
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);

-- user_id nulo: la persona aún no se une. Ya se le pueden anotar gastos y los verá al entrar.
create table public.group_members (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references public.expense_groups(id) on delete cascade,
  user_id    uuid references auth.users(id) on delete set null,
  name       text not null check (length(trim(name)) > 0),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (group_id, id),
  unique (group_id, user_id)
);
create index on public.group_members (user_id);
alter table public.expense_groups add constraint default_payer_is_member
  foreign key (id, default_payer_id) references public.group_members (group_id, id) deferrable initially deferred;

create table public.group_invites (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.expense_groups(id) on delete cascade,
  member_id   uuid not null references public.group_members(id) on delete cascade,
  email       text not null,
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  created_at  timestamptz not null default now()
);
create index on public.group_invites (group_id);
create index on public.group_invites (member_id);

create table public.group_entries (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.expense_groups(id) on delete cascade,
  type        public.group_entry_type not null,
  amount      numeric(14,2) not null check (amount > 0),
  currency    public.currency_code not null,
  occurred_on date not null,
  concept     text not null check (length(trim(concept)) > 0),
  note        text,
  paid_by     uuid not null,
  paid_to     uuid,                         -- solo pagos entre miembros
  shares      jsonb not null default '{}',  -- solo gastos: {member_id: monto que le toca}; suma = amount
  client_uuid uuid unique,
  created_by  uuid references auth.users(id) on delete set null,
  updated_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  foreign key (group_id, paid_by) references public.group_members (group_id, id),
  foreign key (group_id, paid_to) references public.group_members (group_id, id),
  check ((type = 'payment') = (paid_to is not null)),
  check (paid_to is null or paid_to <> paid_by)
);
create index on public.group_entries (group_id, occurred_on);

create table public.group_entry_history (
  id         bigint generated always as identity primary key,
  entry_id   uuid not null references public.group_entries(id) on delete cascade,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  action     text not null check (action in ('update', 'delete', 'restore')),
  old_row    jsonb not null
);
create index on public.group_entry_history (entry_id);

create function public.is_group_member(p_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.group_members m
                 where m.group_id = p_group and m.user_id = auth.uid() and m.is_active);
$$;
create function public.is_group_owner(p_group uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.expense_groups g where g.id = p_group and g.owner_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- Integridad y auditoría
-- ---------------------------------------------------------------------
create function public.group_entries_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare v_sum numeric;
begin
  -- Cambios del sistema (FK set null al borrar un usuario): no se validan ni se auditan.
  if auth.uid() is null and tg_op = 'UPDATE' then return new; end if;

  if new.type = 'payment' then
    new.shares := '{}';
  else
    if jsonb_typeof(new.shares) <> 'object'
       or exists (select 1 from jsonb_each(new.shares) s where jsonb_typeof(s.value) <> 'number') then
      raise exception 'Reparto inválido';
    end if;
    if exists (select 1 from jsonb_each_text(new.shares) s where s.value::numeric < 0)
       or exists (select 1 from jsonb_object_keys(new.shares) k
                  where not exists (select 1 from public.group_members m where m.group_id = new.group_id and m.id::text = k)) then
      raise exception 'Reparto inválido';
    end if;
    select coalesce(sum(s.value::numeric), 0) into v_sum from jsonb_each_text(new.shares) s;
    if v_sum <> new.amount then
      raise exception 'Las partes no suman el total del gasto';
    end if;
  end if;

  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.updated_by := null;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  if new.group_id <> old.group_id or new.created_by is distinct from old.created_by or new.created_at <> old.created_at then
    raise exception 'No se puede cambiar el grupo ni el autor de un movimiento';
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  insert into public.group_entry_history (entry_id, changed_by, action, old_row)
  values (old.id, auth.uid(),
          case when old.deleted_at is null and new.deleted_at is not null then 'delete'
               when old.deleted_at is not null and new.deleted_at is null then 'restore'
               else 'update' end,
          to_jsonb(old));
  return new;
end;
$$;
create trigger group_entries_guard before insert or update on public.group_entries
  for each row execute function public.group_entries_guard();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.expense_groups      enable row level security;
alter table public.group_members       enable row level security;
alter table public.group_invites       enable row level security;
alter table public.group_entries       enable row level security;
alter table public.group_entry_history enable row level security;

create policy groups_sel on public.expense_groups for select using (public.is_group_member(id));
create policy groups_upd on public.expense_groups for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy members_sel on public.group_members for select using (public.is_group_member(group_id));
create policy members_ins on public.group_members for insert with check (public.is_group_owner(group_id));
create policy members_upd on public.group_members for update using (public.is_group_owner(group_id)) with check (public.is_group_owner(group_id));

create policy group_invites_sel on public.group_invites for select using (public.is_group_owner(group_id));
create policy group_invites_del on public.group_invites for delete using (public.is_group_owner(group_id));

create policy group_entries_sel on public.group_entries for select using (public.is_group_member(group_id));
create policy group_entries_ins on public.group_entries for insert with check (public.is_group_member(group_id));
create policy group_entries_upd on public.group_entries for update using (public.is_group_member(group_id)) with check (public.is_group_member(group_id));

create policy group_history_sel on public.group_entry_history for select using (exists (
  select 1 from public.group_entries e where e.id = entry_id and public.is_group_member(e.group_id)));

-- Por columna: nadie se asigna a otro usuario ni cambia de dueño desde el cliente.
-- Los borrados no existen: is_active / deleted_at.
grant select on public.expense_groups, public.group_members, public.group_entry_history to authenticated;
grant update (name, default_payer_id, is_active) on public.expense_groups to authenticated;
grant insert (group_id, name), update (name, is_active) on public.group_members to authenticated;
grant select (id, group_id, member_id, email, expires_at, accepted_at), delete on public.group_invites to authenticated;
grant select, insert, update on public.group_entries to authenticated;
grant select, insert, update, delete on public.expense_groups, public.group_members, public.group_invites,
  public.group_entries, public.group_entry_history to service_role;

-- ---------------------------------------------------------------------
-- Mi parte en mis finanzas personales
-- ---------------------------------------------------------------------
alter table public.transactions
  add column group_entry_id uuid references public.group_entries(id) on delete set null,
  add constraint transactions_user_group_entry_key unique (user_id, group_entry_id);
create index on public.transactions (group_entry_id);

create function public.can_link_group_entry(p_entry uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select p_entry is null or exists (
    select 1 from public.group_entries e where e.id = p_entry and public.is_group_member(e.group_id));
$$;
-- Restrictivas: se suman (Y) a las políticas que ya existen.
create policy transactions_group_ins on public.transactions as restrictive for insert to authenticated
  with check (public.can_link_group_entry(group_entry_id));

create function public.create_group(p_name text, p_my_name text, p_others text[])
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_group uuid;
  v_me    uuid;
begin
  if auth.uid() is null then raise exception 'Inicia sesión'; end if;
  if coalesce(cardinality(p_others), 0) = 0 then raise exception 'Agrega al menos a otra persona'; end if;
  insert into public.expense_groups (owner_id, name) values (auth.uid(), trim(p_name)) returning id into v_group;
  insert into public.group_members (group_id, user_id, name) values (v_group, auth.uid(), trim(p_my_name)) returning id into v_me;
  insert into public.group_members (group_id, name, created_at)
  select v_group, trim(o.n), clock_timestamp() + o.i * interval '1 millisecond'
  from unnest(p_others) with ordinality as o(n, i);
  update public.expense_groups set default_payer_id = v_me where id = v_group;
  return v_group;
end;
$$;

-- Pone mis gastos personales al día con MI parte de los gastos del grupo (o de uno solo):
-- agrega los que faltan, corrige los que cambiaron y quita los eliminados. Devuelve cuántos tocó.
create function public.sync_group_expenses(p_group uuid, p_category uuid default null, p_entry uuid default null)
returns int language plpgsql set search_path = public
as $$
declare
  v_me  text := (select m.id::text from public.group_members m where m.group_id = p_group and m.user_id = auth.uid());
  v_n   int;
  v_all int := 0;
begin
  if v_me is null then raise exception 'No eres parte de este grupo'; end if;

  delete from public.transactions t using public.group_entries e
  where t.user_id = auth.uid() and t.group_entry_id = e.id and e.group_id = p_group and (p_entry is null or e.id = p_entry)
    and (e.deleted_at is not null or e.type <> 'expense' or coalesce((e.shares->>v_me)::numeric, 0) = 0);
  get diagnostics v_n = row_count; v_all := v_all + v_n;

  update public.transactions t
  set amount = (e.shares->>v_me)::numeric, currency = e.currency, occurred_on = e.occurred_on, note = e.concept,
      fx_rate = case when t.currency = e.currency and t.occurred_on = e.occurred_on then t.fx_rate end
  from public.group_entries e
  where t.user_id = auth.uid() and t.group_entry_id = e.id and e.group_id = p_group and (p_entry is null or e.id = p_entry)
    and (t.amount, t.currency, t.occurred_on) is distinct from ((e.shares->>v_me)::numeric, e.currency, e.occurred_on);
  get diagnostics v_n = row_count; v_all := v_all + v_n;

  insert into public.transactions (user_id, kind, amount, currency, occurred_on, category_id, note, group_entry_id)
  select auth.uid(), 'expense', (e.shares->>v_me)::numeric, e.currency, e.occurred_on, p_category, e.concept, e.id
  from public.group_entries e
  where e.group_id = p_group and (p_entry is null or e.id = p_entry)
    and e.type = 'expense' and e.deleted_at is null and coalesce((e.shares->>v_me)::numeric, 0) > 0
  on conflict (user_id, group_entry_id) do nothing;
  get diagnostics v_n = row_count;
  return v_all + v_n;
end;
$$;

-- Gasto del grupo + mi parte en mis gastos, en una sola operación (sirve sin conexión).
create function public.create_group_expense(
  p_group uuid, p_amount numeric, p_currency public.currency_code, p_date date, p_concept text, p_note text,
  p_paid_by uuid, p_shares jsonb, p_client_uuid uuid, p_add_mine boolean default false, p_category uuid default null
) returns uuid language plpgsql set search_path = public
as $$
declare v_id uuid;
begin
  insert into public.group_entries (group_id, type, amount, currency, occurred_on, concept, note, paid_by, shares, client_uuid)
  values (p_group, 'expense', p_amount, p_currency, p_date, p_concept, p_note, p_paid_by, p_shares, p_client_uuid)
  returning id into v_id;
  if p_add_mine then perform public.sync_group_expenses(p_group, p_category, v_id); end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Invitaciones (una por persona)
-- ---------------------------------------------------------------------
create function public.create_group_invite(p_member uuid, p_email text)
returns text language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_token text;
  v_m     public.group_members;
begin
  select * into v_m from public.group_members where id = p_member;
  if v_m.id is null or not public.is_group_owner(v_m.group_id) then raise exception 'Persona no encontrada'; end if;
  if v_m.user_id is not null then raise exception 'Esta persona ya se unió'; end if;
  if p_email is null or position('@' in p_email) = 0 then raise exception 'Correo inválido'; end if;
  delete from public.group_invites where member_id = p_member and accepted_at is null;
  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.group_invites (group_id, member_id, email, token_hash, expires_at)
  values (v_m.group_id, p_member, lower(trim(p_email)), encode(digest(v_token, 'sha256'), 'hex'), now() + interval '14 days');
  return v_token;
end;
$$;

create function public.group_invite_preview(p_token text)
returns table (group_name text, inviter text, email text, valid boolean)
language sql stable security definer set search_path = public, extensions
as $$
  select g.name, coalesce(o.name, 'Alguien'), i.email,
         (i.accepted_at is null and i.expires_at > now() and m.user_id is null and m.is_active and g.is_active)
  from public.group_invites i
  join public.expense_groups g on g.id = i.group_id
  join public.group_members m on m.id = i.member_id
  left join public.group_members o on o.group_id = g.id and o.user_id = g.owner_id
  where i.token_hash = encode(digest(p_token, 'sha256'), 'hex');
$$;

create function public.accept_group_invite(p_token text)
returns uuid language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_inv public.group_invites;
  v_m   public.group_members;
begin
  if auth.uid() is null then raise exception 'Inicia sesión para aceptar la invitación'; end if;
  select * into v_inv from public.group_invites where token_hash = encode(digest(p_token, 'sha256'), 'hex') for update;
  if v_inv.id is null then raise exception 'Invitación no válida'; end if;
  if v_inv.accepted_at is not null then raise exception 'Esta invitación ya fue usada'; end if;
  if v_inv.expires_at <= now() then raise exception 'La invitación venció; pide una nueva'; end if;
  if v_inv.email <> lower(coalesce(auth.jwt()->>'email', '')) then
    raise exception 'Esta invitación es para %; entra con ese correo', v_inv.email;
  end if;
  select * into v_m from public.group_members where id = v_inv.member_id for update;
  if v_m.user_id is not null or not v_m.is_active then raise exception 'Esta invitación ya no sirve'; end if;
  if exists (select 1 from public.group_members where group_id = v_inv.group_id and user_id = auth.uid()) then
    raise exception 'Ya eres parte de este grupo';
  end if;
  update public.group_members set user_id = auth.uid() where id = v_m.id;
  update public.group_invites set accepted_at = now() where id = v_inv.id;
  return v_inv.group_id;
end;
$$;

revoke all on function
  public.is_group_member(uuid), public.is_group_owner(uuid), public.can_link_group_entry(uuid), public.group_entries_guard(),
  public.create_group(text, text, text[]), public.sync_group_expenses(uuid, uuid, uuid),
  public.create_group_expense(uuid, numeric, public.currency_code, date, text, text, uuid, jsonb, uuid, boolean, uuid),
  public.create_group_invite(uuid, text), public.accept_group_invite(text), public.group_invite_preview(text)
from public, anon, authenticated;
grant execute on function
  public.is_group_member(uuid), public.is_group_owner(uuid), public.can_link_group_entry(uuid),
  public.create_group(text, text, text[]), public.sync_group_expenses(uuid, uuid, uuid),
  public.create_group_expense(uuid, numeric, public.currency_code, date, text, text, uuid, jsonb, uuid, boolean, uuid),
  public.create_group_invite(uuid, text), public.accept_group_invite(text)
to authenticated;
grant execute on function public.group_invite_preview(text) to anon, authenticated;
