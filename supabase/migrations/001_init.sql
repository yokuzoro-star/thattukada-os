-- Thattukada OS — Supabase cloud schema (free tier compatible)
-- Run once in Supabase: Dashboard → SQL Editor → paste → Run.
--
-- Design: the app keeps a normalised offline database (IndexedDB) on each device. The
-- cloud stores one row per synced record in public.sync_records, keyed by
-- (shop_id, table_name, id), with a server revision number and a monotonically increasing
-- server_seq used as the pull cursor. Typed read-only views are provided at the end for
-- reporting/SQL access.
--
-- Rules enforced here, on the server:
--   * only signed-in members of a shop can read or write its rows (RLS + checks)
--   * append-only tables (bills, payments, refunds, expenses, movements, ledger…) are
--     insert-if-absent: re-sending is a no-op ('duplicate'), they can never be changed
--     or deleted (trigger)
--   * mutable tables (products, ingredients, settings…) accept an update only when the
--     client's base revision equals the current revision; otherwise 'conflict' is returned
--     with the server's copy, and the app asks the user what to keep.

-- ---------------------------------------------------------------- tables
create table if not exists public.shops (
  id          text primary key,
  name        text not null,
  created_by  uuid not null default auth.uid() references auth.users(id),
  created_at  timestamptz not null default now()
);

create table if not exists public.shop_members (
  shop_id     text not null references public.shops(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'staff' check (role in ('owner', 'staff')),
  created_at  timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create sequence if not exists public.sync_seq;

create table if not exists public.sync_records (
  shop_id      text        not null references public.shops(id) on delete restrict,
  table_name   text        not null,
  id           text        not null,
  rev          integer     not null default 1,
  append_only  boolean     not null,
  data         jsonb       not null,
  device_id    text,
  server_seq   bigint      not null default nextval('public.sync_seq'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (shop_id, table_name, id)
);

create index if not exists sync_records_pull_idx on public.sync_records (shop_id, server_seq);
create index if not exists sync_records_date_idx on public.sync_records (shop_id, table_name, (data->>'business_date'));

-- ---------------------------------------------------------------- helpers
create or replace function public.is_shop_member(p_shop_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shop_members where shop_id = p_shop_id and user_id = auth.uid());
$$;

create or replace function public.table_kind(p_table text)
returns text language sql immutable as $$
  select case
    when p_table in ('shops','settings','users','device_registry','products','ingredients','suppliers','customers','cash_sessions') then 'mutable'
    when p_table in ('recipes','recipe_items','bills','bill_items','payments','refunds','purchases','purchase_items',
                     'supplier_payments','inventory_movements','expenses','customer_ledger','cash_movements','audit_logs') then 'append'
    else null end;
$$;

-- Financial history is immutable: block UPDATE/DELETE of append-only rows for everyone.
create or replace function public.protect_append_only()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and old.append_only then
    raise exception 'Append-only record %.% cannot be deleted', old.table_name, old.id;
  end if;
  if tg_op = 'UPDATE' and old.append_only then
    raise exception 'Append-only record %.% cannot be modified', old.table_name, old.id;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists sync_records_protect on public.sync_records;
create trigger sync_records_protect before update or delete on public.sync_records
for each row execute function public.protect_append_only();

-- ---------------------------------------------------------------- RLS
alter table public.shops enable row level security;
alter table public.shop_members enable row level security;
alter table public.sync_records enable row level security;

drop policy if exists shops_read on public.shops;
create policy shops_read on public.shops for select using (public.is_shop_member(id));

drop policy if exists members_read on public.shop_members;
create policy members_read on public.shop_members for select using (user_id = auth.uid() or public.is_shop_member(shop_id));

drop policy if exists records_read on public.sync_records;
create policy records_read on public.sync_records for select using (public.is_shop_member(shop_id));
-- No insert/update/delete policies: writes happen only through sync_push() below.

-- ---------------------------------------------------------------- RPCs
create or replace function public.create_shop(p_shop_id text, p_name text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  insert into public.shops (id, name, created_by) values (p_shop_id, p_name, auth.uid()) on conflict (id) do nothing;
  if (select created_by from public.shops where id = p_shop_id) <> auth.uid() and not public.is_shop_member(p_shop_id) then
    raise exception 'Shop % belongs to another account', p_shop_id using errcode = '42501';
  end if;
  insert into public.shop_members (shop_id, user_id, role) values (p_shop_id, auth.uid(), 'owner') on conflict do nothing;
  return p_shop_id;
end $$;

create or replace function public.my_shops()
returns table (id text, name text, role text) language sql stable security definer set search_path = public as $$
  select s.id, s.name, m.role from public.shops s join public.shop_members m on m.shop_id = s.id where m.user_id = auth.uid() order by s.created_at;
$$;

-- Owner adds another existing account (e.g. a separate login for the shop phone).
create or replace function public.add_shop_member(p_shop_id text, p_email text, p_role text default 'staff')
returns void language plpgsql security definer set search_path = public, auth as $$
declare v_uid uuid;
begin
  if not exists (select 1 from public.shop_members where shop_id = p_shop_id and user_id = auth.uid() and role = 'owner') then
    raise exception 'Only the shop owner can add members' using errcode = '42501';
  end if;
  select u.id into v_uid from auth.users u where lower(u.email) = lower(p_email);
  if v_uid is null then raise exception 'No account with email % — sign up in the app first', p_email; end if;
  insert into public.shop_members (shop_id, user_id, role) values (p_shop_id, v_uid, coalesce(p_role, 'staff'))
  on conflict (shop_id, user_id) do update set role = excluded.role;
end $$;

-- Idempotent batch upload. Returns one result per record:
--   {table, id, status: inserted|updated|duplicate|same|conflict|rejected, rev, server_data?, error?}
create or replace function public.sync_push(p_shop_id text, p_records jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r       jsonb;
  ex      public.sync_records%rowtype;
  v_kind  text;
  v_rev   integer;
  v_out   jsonb := '[]'::jsonb;
  v_tbl   text;
  v_id    text;
begin
  if auth.uid() is null or not public.is_shop_member(p_shop_id) then
    raise exception 'Not a member of shop %', p_shop_id using errcode = '42501';
  end if;
  if jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) > 500 then
    raise exception 'p_records must be an array of at most 500 records';
  end if;

  for r in select value from jsonb_array_elements(p_records) loop
    v_tbl := r->>'table';
    v_id := r->>'id';
    v_kind := public.table_kind(v_tbl);
    if v_kind is null or v_id is null or (r->'data'->>'id') is distinct from v_id or (r->'data'->>'shop_id') is distinct from p_shop_id then
      v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'rejected', 'error', 'invalid record'));
      continue;
    end if;

    select * into ex from public.sync_records where shop_id = p_shop_id and table_name = v_tbl and id = v_id for update;
    if not found then
      v_rev := null;
      insert into public.sync_records (shop_id, table_name, id, rev, append_only, data, device_id)
      values (p_shop_id, v_tbl, v_id, 1, v_kind = 'append', r->'data', r->'data'->>'device_id')
      on conflict (shop_id, table_name, id) do nothing
      returning rev into v_rev;
      if v_rev is not null then
        v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'inserted', 'rev', 1));
        continue;
      end if;
      -- lost a race with a concurrent insert: treat like an existing row
      select * into ex from public.sync_records where shop_id = p_shop_id and table_name = v_tbl and id = v_id for update;
    end if;

    if ex.append_only then
      v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'duplicate', 'rev', ex.rev));
    elsif ex.rev = coalesce((r->>'base_rev')::integer, 0) then
      update public.sync_records
         set data = r->'data', rev = ex.rev + 1, device_id = r->'data'->>'device_id',
             server_seq = nextval('public.sync_seq'), updated_at = now()
       where shop_id = p_shop_id and table_name = v_tbl and id = v_id;
      v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'updated', 'rev', ex.rev + 1));
    elsif (ex.data - 'updated_at' - 'device_id') = ((r->'data') - 'updated_at' - 'device_id') then
      v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'same', 'rev', ex.rev));
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_id, 'status', 'conflict', 'rev', ex.rev, 'server_data', ex.data));
    end if;
  end loop;
  return v_out;
end $$;

revoke all on function public.sync_push(text, jsonb) from public, anon;
grant execute on function public.sync_push(text, jsonb) to authenticated;
revoke all on function public.create_shop(text, text) from public, anon;
grant execute on function public.create_shop(text, text) to authenticated;
revoke all on function public.add_shop_member(text, text, text) from public, anon;
grant execute on function public.add_shop_member(text, text, text) to authenticated;
grant execute on function public.my_shops() to authenticated;
grant execute on function public.is_shop_member(text) to authenticated; -- used by the read policies
grant select on public.sync_records, public.shops, public.shop_members to authenticated;

-- ---------------------------------------------------------------- typed reporting views
-- (security_invoker so RLS of the caller applies)
create or replace view public.v_bills with (security_invoker = true) as
select shop_id, id, data->>'bill_no' as bill_no, data->>'kind' as kind, (data->>'business_date')::date as business_date,
       (data->>'subtotal')::bigint / 100.0 as subtotal_rs, (data->>'discount')::bigint / 100.0 as discount_rs,
       (data->>'total')::bigint / 100.0 as total_rs, data->>'customer_name' as customer_name,
       (data->>'created_at')::timestamptz as created_at, data->>'device_id' as device_id
from public.sync_records where table_name = 'bills';

create or replace view public.v_bill_items with (security_invoker = true) as
select shop_id, id, data->>'bill_id' as bill_id, (data->>'business_date')::date as business_date, data->>'product_id' as product_id,
       data->>'name' as name, (data->>'qty')::numeric as qty, (data->>'line_total')::bigint / 100.0 as line_total_rs,
       (data->>'cost_total')::bigint / 100.0 as cost_total_rs
from public.sync_records where table_name = 'bill_items';

create or replace view public.v_payments with (security_invoker = true) as
select shop_id, id, data->>'bill_id' as bill_id, (data->>'business_date')::date as business_date, data->>'kind' as kind,
       data->>'method' as method, (data->>'amount')::bigint / 100.0 as amount_rs
from public.sync_records where table_name = 'payments';

create or replace view public.v_expenses with (security_invoker = true) as
select shop_id, id, (data->>'business_date')::date as business_date, data->>'category' as category, data->>'description' as description,
       (data->>'amount')::bigint / 100.0 as amount_rs, data->>'method' as method
from public.sync_records where table_name = 'expenses';

create or replace view public.v_inventory_movements with (security_invoker = true) as
select shop_id, id, (data->>'business_date')::date as business_date, data->>'item_id' as item_id, data->>'type' as type,
       (data->>'qty')::numeric as qty, (data->>'value')::numeric / 100.0 as value_rs
from public.sync_records where table_name = 'inventory_movements';

grant select on public.v_bills, public.v_bill_items, public.v_payments, public.v_expenses, public.v_inventory_movements to authenticated;

-- ---------------------------------------------------------------- hardening
-- Signed-out (anon) callers get nothing; signed-in users may only read (RLS) and write via sync_push.
revoke all on public.sync_records, public.shops, public.shop_members,
  public.v_bills, public.v_bill_items, public.v_payments, public.v_expenses, public.v_inventory_movements from anon;
revoke insert, update, delete, truncate, references, trigger on public.sync_records, public.shops, public.shop_members from authenticated;
revoke all on function public.my_shops(), public.is_shop_member(text), public.table_kind(text), public.protect_append_only() from public, anon;
grant execute on function public.my_shops(), public.is_shop_member(text) to authenticated;
