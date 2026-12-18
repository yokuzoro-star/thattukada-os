# Architecture

## Goals that shaped the design

1. **The shop must never stop billing.** No network, a dead server or an expired login
   must not block a sale.
2. **Financial history is permanent.** No bill, payment, refund, expense or stock movement
   is ever edited or deleted. Corrections are new records.
3. **Two devices, no silent overwrites.** The phone and the PC can both work offline and
   merge later. Edits that genuinely clash are shown to the user.
4. **₹0 and no build tooling.** Plain HTML/CSS/JavaScript ES modules served as static
   files, so it deploys to GitHub Pages as-is and has no dependencies to maintain.

## Layers

```
 UI (src/ui)            screens, DOM helpers, charts, owner-approval prompts
   │  calls
 Domain (src/domain)    business rules: billing, stock, recipes, purchases, expenses,
   │                    udhar, cash closing, reports, backup, setup, PIN
   │  reads/writes via
 Repository (src/data/repo.js)   get / list / byDate / Unit of Work (atomic commit)
   │  through an adapter interface
 Storage adapter        IdbAdapter (browser IndexedDB) | MemoryAdapter (tests)

 Sync (src/sync)        SyncEngine  ⇄  cloud adapter: SupabaseCloud (fetch) | MemoryCloud (tests)
```

- **Swappable backend.** The domain never touches IndexedDB or Supabase directly. Storage
  goes through the adapter interface (`open, get, getAll, getAllByIndex, count, write(ops)`)
  and the cloud through `push(shopId, records)` / `pull(shopId, sinceSeq, limit)`. A
  Firebase or self-hosted backend would be a new adapter of about 100 lines. The
  domain and UI would not change.
- **Unit of Work.** One business action (for example "complete bill") collects all its
  records: bill, items, payments, ledger entry, audit log. `commit()` writes them with
  their sync-queue entries and stock-cache updates in **one IndexedDB transaction**, so a
  crash can never leave half a bill.
- **The UI is thin.** Each screen in `src/ui/views/*.js` exports `render(root, ctx)` and is
  loaded on demand by the hash router (`#/billing`, `#/reports`, …).

## Money, time and units

- **Money** is stored as integer **paise** (₹12.50 → `1250`). Ingredient unit costs may be
  fractional paise (₹55/litre = 5.5 paise/ml); totals are rounded only at display.
- **Time.** Every timestamp is stored as UTC ISO-8601 (`created_at`). Every financial
  record also stores `business_date`, the **Asia/Kolkata** calendar date
  (`YYYY-MM-DD`), computed with a fixed +05:30 offset so it is correct even if a device's
  timezone is wrong. Display format is DD-MM-YYYY.
- **Units.** Each ingredient has a stock unit (kg, litre, piece…). Purchases and recipes
  can be entered in any compatible unit (g ↔ kg, ml ↔ litre, dozen ↔ piece) and are
  converted to the stock unit. Incompatible conversions are refused.

## Accounting rules (where double counting is prevented)

| Rule | How it is enforced |
|---|---|
| Purchases are inventory, not expenses | `createPurchase` writes `purchases`, `purchase_items` and a `purchase` stock movement, and never an expense. `addExpense` refuses categories like "ingredients" / "stock" / "purchase" |
| Cost of goods sold = stock actually used | COGS = recipe consumption at sale (snapshot cost) + wastage + own use + stock-count differences, valued at moving-average cost. Purchases affect P&L only when used |
| Recipe vs finished stock | A product's `stock_mode` is `recipe`, `finished` or `none`, never two at once. `saveRecipe` refuses finished-mode products |
| Recipe changes don't rewrite history | Recipes are versioned (new `recipes` + `recipe_items` on every save). Each `bill_item` stores `recipe_snapshot` and `cost_per_unit` at the time of sale |
| Udhar repayments are not revenue | A credit sale is revenue on the sale date. A repayment writes a negative `customer_ledger` entry and a `payments` row with `kind: 'repayment'`, which reports treat as a collection only |
| Quick total | Counted as sales (shown separately). No ingredient deduction. Its ingredient use shows up through physical stock counts, and reports flag the P&L as an **estimate** |
| No silent negative stock | A sale or movement that would take stock below zero throws `negative_stock`. The user can authorise an override (PIN optional), which is recorded on the bill / movement and in the audit log |
| Cancellations and refunds | Never delete. `refunds` rows plus negative `payments` rows. Cancel reverses methods in the order credit → cash → UPI → other, capped at the refundable amount. Optional restock via `cancel_return` movements |
| Expense mistakes | `reverseExpense` writes a negative entry with `reversal_of` |

**P&L** (`src/domain/reports.js → profitAndLoss`):
gross sales − discounts − refunds = **net sales**; net sales − COGS = **gross profit**;
gross profit − operating expenses = **operating profit**. Opening and closing inventory
value (from the ledger at period edges) reconcile with purchases − usage. Warnings mark
the result as an estimate (quick totals, products without recipes, missing costs,
overrides).

## Stock model

Stock is **derived**, never stored as an editable number:

```
on hand(item) = Σ inventory_movements.qty            (opening, purchase, wastage, count…)
              − Σ bill_items recipe_snapshot × qty   (recipe products)
              − Σ bill_items qty                     (finished products)
```

`stock_cache` is a device-local running total updated inside the same transaction as each
record, and rebuilt from the ledger on demand (`repo.rebuildStock()`). Deriving sale
consumption from `bill_items` instead of writing a movement per ingredient per sale keeps
the record count small, which suits the free-tier quotas, and makes concurrent sales on
two devices merge without conflicts: both bills simply exist.

## Sync design

Each record type has a sync mode (`src/data/schema.js`):

- **append** (bills, bill_items, payments, refunds, purchases, movements, expenses,
  ledger, cash movements, recipes, audit logs). The cloud does **insert-if-absent**.
  Sending the same record again returns `duplicate`, so retries after a lost response can
  never create a second bill. A database trigger forbids UPDATE / DELETE of these rows.
- **mutable** (products, ingredients, suppliers, customers, settings, users, devices,
  cash sessions). Optimistic concurrency: each upload carries `base_rev`, the
  server revision the edit started from. The server applies it only if `base_rev` equals
  the current revision; otherwise it returns `conflict` with its copy. The app stores the
  pair in `sync_conflicts`, and the owner chooses **Keep mine** or **Use cloud** in
  Settings → Cloud sync. An identical edit returns `same`.
- **local** (meta, sync_queue, sync_conflicts, stock_cache, backups) is never uploaded.

Flow (`src/sync/sync-engine.js`):

1. Every committed record adds `store:id` to `sync_queue` in the same transaction.
2. `sync()` = **push** (queue in batches of 200, per-record results) then **pull**
   (rows with `server_seq` greater than the cursor, 500 per page).
3. The trigger is manual (**Sync now**), 4 s after a local change, every 2 minutes, and
   when the browser comes back online. If a sync is already running, the same promise
   is returned.
4. Pull applies new records, skips revisions it already has, and turns "remote changed
   while I have an unsynced edit" into an explicit conflict.
5. The saved pull cursor trails the newest rows by 5 minutes. Postgres hands out
   sequence numbers when a write starts, so a slow upload can appear later with a lower
   number. Re-reading recent rows is harmless and catches it.
6. Starter records created by setup (`seed_untouched`) give way to the shop's real data,
   so a second device never "conflicts" over default values.

**Bill numbers** are `<device letter><YYMMDD>-<n>` (for example `P261212-014` on the
phone and `D261212-003` on the PC). They are unique without coordination. Every record's
real identity is a UUID.

## Security

- **Cloud access** uses Supabase Auth (email + password) over HTTPS. All data access
  is restricted by Row Level Security to members of the shop. Writes go only through the
  `sync_push` function, which re-checks membership, validates each record's `shop_id`
  and decides append-only vs mutable on the server (it never trusts the client). The
  public (Publishable / anon) key in the app is public by design; signed-out callers have
  no table or function access at all. A secret / service-role key is refused by the app.
- **Owner PIN** (4–8 digits) is stored only as a salted PBKDF2-SHA256 hash (100,000
  iterations) and synced with settings. It gates discounts, refunds / cancellations,
  price / recipe edits, settings and erasing the device. Discounts, refunds and
  cancellations ask every time; price, recipe and settings screens stay unlocked for 5
  minutes after a correct PIN. It is a **local approval control**, not cloud
  authentication.
- **User text** is HTML-escaped by the `html` template helper. CSV exports neutralise
  spreadsheet formula injection.

## Offline shell (PWA)

`sw.js` precaches the app shell (HTML, CSS, every JS module, icons) under a versioned
cache name and serves it cache-first. Cross-origin requests (Supabase) are never cached.
Bump `VERSION` in `sw.js` on every deploy so phones fetch the new files. The manifest
provides install icons (including maskable) and shortcuts.

## Other businesses (v2.1): Lottery and Other Sales

- **Separate records.** Nine new stores (see DATABASE.md). Every record carries
  `business: 'lottery' | 'other'`. Thattukada tables, screens and calculations are not
  changed; Lottery and Other Sales expenses live in their own `module_expenses` store.
- **Same write path.** New records go through `Repo` / `UnitOfWork`, so they are queued,
  synced, audited and backed up exactly like bills. The sync engine was not modified.
- **Append-only money.** Sales, lots, adjustments, commissions, stock movements and
  expenses are never edited; a mistake is corrected with a reversal record
  (`reversal_of`, negated quantity / amount). Only `lottery_prizes` and `other_products`
  are editable (revision conflicts as for other master data).
- **Stock is derived**, never stored: lot stock = received + adjustments − sold;
  item stock = movements − sold. Two devices selling offline simply add up after sync.
  Overselling and duplicate ticket numbers are refused on one device and shown as red
  warnings when they arise between devices.
- **Lottery earnings** = ticket margin (selling price − purchase cost) + commission
  actually received − cost of unsold / damaged tickets − lottery expenses. Gross ticket
  sales, purchase cost and estimated commission are shown on their own lines and are never
  income. Prize payouts are listed apart.
- **Main Dashboard** (`src/domain/overview.js`) only reads the three modules' own
  summaries. Combined result = Thattukada operating profit + Lottery net earnings +
  Other Sales (gross profit − expenses).
- **Navigation.** `WORKSPACES` in `app.js`: `#/home`, `#/lottery/<screen>`,
  `#/other/<screen>`. Thattukada's sidebar and bottom bar HTML are byte-identical to v2.0.5
  (checked in the browser); additions are a Home button in the top bar and an
  "All businesses" item in More. Each business re-colours the shared palette via a class
  on `<body>`.
- **Upgrade.** `runUpgrades()` (`src/domain/upgrade.js`) resets the pull cursor once, so
  records an older app version skipped are downloaded again. Nothing local is changed.
