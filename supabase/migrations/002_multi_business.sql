-- Thattukada OS — 002: allow the Lottery and Other Sales record types (app v2.1.0)
--
-- WHAT IT CHANGES: only public.table_kind(), the server's list of record types that
-- sync_push() accepts. Nine new names are added; every existing name keeps its kind.
-- No table, row, policy, grant, trigger or other function is touched. Existing data is
-- not read or changed.
--
-- WHEN: run it once in Supabase (Dashboard → SQL Editor → paste → Run) BEFORE the
-- v2.1.0 app goes live. If the app goes live first, new lottery / other-sales records are
-- refused by the cloud, stay queued on the device and upload after this is run.
--
-- UNDO: re-run the table_kind definition from 001_init.sql. Rows already uploaded for the
-- new types stay in the cloud (append-only rows can never be deleted) and are simply no
-- longer accepted for new uploads.

create or replace function public.table_kind(p_table text)
returns text language sql immutable as $$
  select case
    when p_table in ('shops','settings','users','device_registry','products','ingredients','suppliers','customers','cash_sessions',
                     'lottery_prizes','other_products') then 'mutable'
    when p_table in ('recipes','recipe_items','bills','bill_items','payments','refunds','purchases','purchase_items',
                     'supplier_payments','inventory_movements','expenses','customer_ledger','cash_movements','audit_logs',
                     'lottery_lots','lottery_sales','lottery_adjustments','lottery_commissions',
                     'other_sales','other_stock_movements','module_expenses') then 'append'
    else null end;
$$;

-- Keep the hardening from 001: no direct calls by signed-out or public roles.
revoke all on function public.table_kind(text) from public, anon;
