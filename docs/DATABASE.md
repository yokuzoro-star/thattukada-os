# Database schema

There are two databases with the same records:

1. **On each device:** IndexedDB database `thattukada-os`. This is the working database, and
   the app is fully usable with only this.
2. **In the cloud (optional):** one Supabase Postgres table, `sync_records`, holding a JSON
   copy of every synced record. Typed views on top of it support SQL reporting.

The source of truth for the local structure is [`src/data/schema.js`](../src/data/schema.js);
for the cloud it is [`supabase/migrations/001_init.sql`](../supabase/migrations/001_init.sql).

## Common fields (every synced record)

| Field | Type | Meaning |
|---|---|---|
| `id` | text (UUID v4) | Primary key. Starter products / ingredients use deterministic ids such as `seed-product-chai`, so two devices agree |
| `shop_id` | text (UUID) | Owning shop |
| `created_at` / `updated_at` | text, UTC ISO-8601 | When created / last changed |
| `device_id` | text (UUID) | Device that wrote it |
| `business_date` | `YYYY-MM-DD` (IST) | On financial records: the Kolkata calendar day it belongs to |
| `rev` | integer | Last server revision this device has seen (0 = never uploaded). Local only |
| `sync_status` | `pending` / `synced` / `conflict` | Local only |

Money is integer **paise**. Quantities are in the item's stock unit. `rev`, `sync_status`
and `seed_untouched` are stripped before upload.

## Local stores

### Master data (mutable: edits sync with conflict detection)

| Store | Key fields |
|---|---|
| `shops` | name, currency `INR`, timezone `Asia/Kolkata` |
| `settings` (one per shop) | shop_name, receipt_footer, show_malayalam, expense_categories[], product_categories[], discount_requires_pin, refund_requires_pin, warn_negative_stock, negative_stock_requires_pin, pin_hash, pin_salt |
| `users` | name, role (`owner` / `staff`), active |
| `device_registry` | name, code (bill-number letter), platform, registered_at |
| `products` | name, ml_name, category, price (paise, **null until the owner sets it**), active, sort, stock_mode (`recipe` / `finished` / `none`), recipe_id |
| `ingredients` | name, ml_name, unit, min_stock, supplier_id, active, notes |
| `suppliers` | name, phone, notes, active |
| `customers` | name, phone (indexed), notes, active |
| `cash_sessions` (id `cash-YYYY-MM-DD`) | opening_cash, opened_at/by, closed, closed_at/by, expected_cash, actual_cash, difference, closing_note, summary{cash, upi, credit, other}, reopened_at |

### Recipes (append: every save is a new version)

| Store | Key fields |
|---|---|
| `recipes` | product_id, version, notes |
| `recipe_items` | recipe_id, ingredient_id, qty (stock unit), unit, entered_qty, entered_unit |

### Transactions (append-only: never edited or deleted)

| Store | Key fields |
|---|---|
| `bills` | bill_no (`P261212-001`), kind (`items` / `quick`), business_date, subtotal, discount, total, customer_id / name / phone, note, operator, payment_summary (`cash+upi`), stock_override, completed_at |
| `bill_items` | bill_id, line_no, product_id, name, category, unit_price, qty, line_total, stock_mode, recipe_id, **recipe_snapshot** [{ingredient_id, qty, unit, unit_cost}], cost_per_unit, cost_total, cost_complete |
| `payments` | bill_id, kind (`sale` / `refund` / `repayment`), method (`cash` / `upi` / `credit` / `other`), amount (negative for refunds), ref_id, customer_id |
| `refunds` | bill_id, bill_no, type (`cancel` / `refund`), amount, method, reason, restock |
| `purchases` | supplier_id, supplier_name, invoice_no, total, amount_paid, payment_status (`paid` / `unpaid` / `partial`), payment_method, notes |
| `purchase_items` | purchase_id, item_kind (`ingredient` / `product`), item_id, name, qty, unit, unit_cost, total, base_qty, base_unit |
| `supplier_payments` | purchase_id, supplier_id, amount, method |
| `inventory_movements` | item_kind, item_id, type (`opening` / `purchase` / `cancel_return` / `consumption` / `wastage` / `return` / `adjustment`), qty (+ in / − out), unit_cost, value, reason, override, counted |
| `expenses` | category, description, amount (negative = reversal), method, notes, receipt_image (compressed JPEG data URL), reversal_of |
| `customer_ledger` | customer_id, type (`credit_sale` / `repayment` / `reversal` / `opening`), amount (+ owes more / − owes less), method, bill_id, note |
| `cash_movements` | type (`in` / `out`), amount, reason |
| `audit_logs` | action, table, record_id, summary, user, device_id, created_at |

Sales consumption of ingredients is **not** stored as movements. It is derived from
`bill_items.recipe_snapshot × qty`; see [ARCHITECTURE.md](ARCHITECTURE.md#stock-model).

### Indexes

`business_date` on every transaction store (period reports); `bill_id` on bill_items /
payments / refunds; `customer_id` on bills / customer_ledger; `item_id` on movements /
purchase_items; `product_id` on recipes / bill_items; `recipe_id` on recipe_items;
`bill_no`; `customers.phone`; `products.category`; `audit_logs.created_at`.

### Device-local stores (never uploaded)

| Store | Purpose |
|---|---|
| `meta` | device_id, shop_id, current user, sync cursor, last sync time / error, cloud config and session |
| `sync_queue` | `store:id` keys waiting to upload (written in the same transaction as the record) |
| `sync_conflicts` | local vs cloud copies waiting for the owner's decision |
| `stock_cache` | running qty / value per item (rebuildable from the ledger) |
| `backups` | last 7 daily automatic snapshots |

### Lottery and Other Sales stores (v2.1, DB version 2)

| Store | Kind | Key fields |
|---|---|---|
| `lottery_lots` | append | `business_date` (received), `lottery_name`, `draw_date`, `series`, `ticket_from`/`ticket_to`/`ticket_list`, `qty`, `unit_cost`, `unit_price`, `supplier`, `commission_type` (`none`/`percent`/`per_ticket`), `commission_value` (basis points or paise, null when not set) |
| `lottery_sales` | append | `sale_no` (`LA261218-001`), `lot_id`, `qty`, `unit_price`, `unit_cost`, `total`, `method`, `ticket_refs[]`, `reversal_of` |
| `lottery_adjustments` | append | `lot_id`, `qty` (±), `type` (`returned_to_agent`/`unsold_expired`/`damaged`/`correction`), `loss`, `reason` |
| `lottery_commissions` | append | `amount`, `method`, `kind`, optional `lot_id` / `draw_date`, `reversal_of` |
| `lottery_prizes` | mutable | `ticket_ref`, `lottery_name`, `draw_date`, `amount`, `status` (`pending`/`paid`), `paid_date` |
| `other_products` | mutable | `name`, `category`, `purchase_price`, `selling_price` (null until entered), `track_stock`, `low_stock_level`, `active` |
| `other_sales` | append | `sale_no` (`OA261218-001`), `items[]` (product, qty, price, cost at sale time), `total`, `method`, `reversal_of` |
| `other_stock_movements` | append | `product_id`, `qty` (±), `type` (`opening`/`purchase`/`adjustment`/`return`), `unit_cost`, `amount` + `method` for purchases |
| `module_expenses` | append | `business` (`lottery`/`other`), `category`, `description`, `amount`, `method`, `reversal_of` |

Every one has `business` and the common fields above. Payment methods are `cash`, `upi`,
`other` (no udhar). Backups are format version 2 and include these stores; version-1
backups still restore.

### Migrations

`MIGRATIONS[]` in `schema.js` upgrades the IndexedDB version step by step. New stores
and indexes are added in new steps; nothing is dropped without a data-preserving step.
Version 2 (app v2.1) only creates the nine stores above and their indexes; a browser test
upgraded a v2.0.5 database with a bill, a purchase and an expense and found every old
record, index and stock value unchanged.

**Cloud allow-list.** `supabase/migrations/002_multi_business.sql` adds the nine names to
`public.table_kind()` (the list `sync_push` accepts). Nothing else in the cloud changes.
A test keeps that list equal to the stores in `schema.js`.

## Cloud schema (Supabase)

| Object | Purpose |
|---|---|
| `shops` (id, name, created_by, created_at) | One row per shop |
| `shop_members` (shop_id, user_id, role `owner`/`staff`) | Which logins may access a shop |
| `sync_records` (shop_id, table_name, id, rev, append_only, data jsonb, device_id, server_seq, created_at, updated_at), PK (shop_id, table_name, id) | Every synced record |
| sequence `sync_seq`, index (shop_id, server_seq) | Pull cursor |
| trigger `sync_records_protect` | Rejects UPDATE / DELETE of append-only rows, for everyone |
| RLS policies | Members can **select** their shop's rows. There are no insert / update / delete policies |
| `sync_push(shop_id, records)` (security definer) | The only write path. Per record returns `inserted`, `updated`, `duplicate`, `same`, `conflict` (with the server copy) or `rejected` |
| `create_shop`, `my_shops`, `add_shop_member` | Shop membership management |
| views `v_bills`, `v_bill_items`, `v_payments`, `v_expenses`, `v_inventory_movements` (security_invoker) | Typed columns for SQL reporting |

The cloud deliberately stores records as JSON in one table. The normalised structure
lives in the app and is enforced by the domain layer, while the server enforces the
safety rules (membership, append-only, revision checks). Adding a field therefore never
needs a cloud migration.
