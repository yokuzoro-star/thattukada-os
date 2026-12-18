# Thattukada OS — multi-business expansion (Lottery, Other Sales, Main Dashboard)

Date: 18-12-2026 · Status: **draft for owner review** · Baseline: v2.0.5 (git tag `pre-multibusiness-v2.0.5`)

## 1. Intent

Rameshannan's shop runs three businesses from one counter: the tea shop (Thattukada), lottery
ticket sales, and a small stationery / miscellaneous shelf ("Other Sales"). The owner wants each
business kept in its own books, plus one overview that shows how the whole shop is doing — on the
shop phones and the PC, offline first, synced through the existing cloud.

## 2. Goals, non-goals, anti-goals

**Goals**
- Lottery workspace: ticket stock, quick sales, commission (estimated and received), prizes, daily
  closing, reports.
- Other Sales workspace: products, sales, stock (optional per product), low-stock alerts, daily /
  monthly sales, estimated gross profit.
- Main Dashboard: three business cards + a consolidated overview with Today / Yesterday / This
  week / This month / This year / Custom filters.
- Backups and restore cover all three businesses.
- New records sync between devices through the existing sync system.

**Non-goals (this stage)**
- Google login / shared Gmail — a separate later stage. The design keeps today's email login and
  per-device identity, which Google login can slot into without changing data.
- Any change to the Thattukada screens, calculations, prices, bills, cash closing or reports.
- Any change to how sync works, any reset of live data, any upload of existing records.

**Anti-goals (would be a failure even if it "works")**
- Thattukada billing gets slower or behaves differently.
- Lottery gross ticket sales counted as income or profit.
- A sale silently lost, duplicated or overwritten when two devices sell at once.
- Lottery or other-sales money leaking into Thattukada reports or cash closing.

## 3. Constraints

- Zero dependencies, no build step, vanilla ES modules; GitHub Pages hosting; Supabase free tier.
- Money in integer paise; dates IST; DD-MM-YYYY display.
- Financial records append-only; corrections are reversal records; nothing financial deleted.
- No prices, rates or commission assumed: everything is entered by the owner.
- The sync engine (`src/sync/sync-engine.js`), Supabase adapter and existing SQL functions stay as
  they are, except the one additive cloud change in §6.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | New record types for each module; cloud allow-list extended by one additive SQL script | One SQL run in Supabase before deploy; full multi-device sync | **Chosen by owner** |
| B | New record types kept device-only for now | No cloud change; lottery/other data not shared between devices until later | Rejected |
| C | Store lottery/other records inside existing Thattukada tables (e.g. `expenses`) with a tag | No cloud change, but mixes modules and changes Thattukada totals | Rejected (breaks separation) |

Within A, the new modules compute stock and totals in their own code, reading only their own
records. The existing Thattukada stock cache (`stock-cache.js`) and reports (`reports.js`) are
reused read-only by the Main Dashboard and are not modified.

## 5. Data design

Every new record carries the standard fields the app already stamps (`id`, `shop_id`,
`created_at`, `updated_at`, `device_id`, `rev`, `sync_status`) plus **`business`**
(`'lottery'` or `'other'`). Thattukada records are identified by their existing tables; they are
not rewritten (rewriting would re-upload every record).

### 5.1 Lottery (all amounts in paise)

| Store | Kind | Purpose / key fields |
|---|---|---|
| `lottery_lots` | append | Tickets received. `business_date` (date received), `lottery_name`, `draw_date`, `series`, `ticket_from`, `ticket_to` (optional range), `ticket_list` (optional text), `qty`, `unit_cost` (what the seller paid), `unit_price` (printed/selling price), `supplier`, `commission_type` (`none` / `percent` / `per_ticket`), `commission_value` (basis points or paise; **null until the owner enters it**), `note` |
| `lottery_sales` | append | `sale_no` (device letter + date, e.g. `LA261218-004`), `business_date`, `lot_id`, `qty` (negative for a reversal), `unit_price`, `total`, `method` (`cash` / `upi` / `other`), `ticket_refs` (optional list of ticket numbers), `reversal_of` |
| `lottery_adjustments` | append | Stock changes other than sales, owner-approved: `lot_id`, `qty` (+/−), `type` (`returned_to_agent` — cost recovered; `unsold_expired` — cost lost; `damaged`; `correction`), `reason` |
| `lottery_commissions` | append | Commission actually received: `business_date`, `amount`, `method`, `kind` (`sales_commission` / `prize_commission` / `other`), `lot_id` or `draw_date` (optional), `note`. Reversal by negative amount + `reversal_of` |
| `lottery_prizes` | mutable | Prize payouts kept apart from sales: `business_date`, `ticket_ref`, `lottery_name`, `draw_date`, `amount`, `status` (`pending` / `paid`), `paid_date`, `note`. Status edits use the existing revision/conflict rules |

**Earnings model (owner earns both ways):**
- *Ticket margin* = Σ sold qty × (`unit_price` − `unit_cost`) — the purchase discount.
- *Commission earned (estimate)* = per lot: `percent` → gross sales of that lot × rate;
  `per_ticket` → sold qty × amount; `none` or not set → 0 and shown as "rate not set".
- *Commission received* = Σ `lottery_commissions`.
- *Outstanding commission* = estimate − received (shown only where a rate is set).
- *Unsold loss* = qty × `unit_cost` of `unsold_expired` / `damaged` adjustments.
- **Lottery net earnings** = ticket margin + commission received − unsold loss − lottery expenses.
  (Estimated-but-not-received commission is shown next to it, not added in.)
- *Gross ticket sales* and *ticket purchase cost* are always shown as separate lines and are never
  income. Prize payouts are listed separately and do not enter earnings.

**Stock per lot** = `qty` + Σ adjustments − Σ sales qty. Computed from records each time (volumes
are small), so two devices selling the same lot simply add up after sync.

**Overselling:** a sale larger than the lot's available stock is refused on that device; the
screen offers "Record stock adjustment" (owner approval) instead. Two devices that sell offline
can still oversell between them; after sync the lot shows negative stock with a red warning. This
is detected, never hidden.

**Duplicate tickets:** when ticket numbers are entered on a sale, the app refuses a number already
sold (and not reversed) on this device. Duplicates created by two offline devices appear after sync
in a "Duplicate ticket numbers" warning listing both sales, for the owner to reverse one.

**Daily closing (display, computed):** opening stock, received, sold, unsold adjustments, closing
stock (tickets); gross ticket sales, purchase cost of tickets sold, ticket margin, commission
earned (estimate), commission received, cash / UPI / other received, lottery expenses, net
earnings.

**Reports:** daily, weekly, monthly, custom range (same period picker as Thattukada); stock by lot;
commission (estimated / received / outstanding); prizes pending.

### 5.2 Other Sales

| Store | Kind | Purpose / key fields |
|---|---|---|
| `other_products` | mutable | `name`, `category`, `purchase_price`, `selling_price` (null until entered), `track_stock` (bool), `low_stock_level`, `active` |
| `other_sales` | append | `sale_no` (e.g. `OA261218-002`), `business_date`, `items` [{`product_id`, `name`, `qty`, `unit_price`, `unit_cost`, `line_total`}], `total`, `method` (`cash` / `upi` / `other`), `reversal_of` (a reversal copies the lines with negative qty) |
| `other_stock_movements` | append | `product_id`, `qty` (+/−), `type` (`opening` / `purchase` / `adjustment` / `return`), `unit_cost`, `amount` + `method` for purchases (money paid), `reason` |

Stock = Σ movements − Σ sold qty (tracked products only). Estimated gross profit = Σ line totals
− Σ (qty × `unit_cost` captured at sale time). Low-stock alert when stock ≤ `low_stock_level`.
Starter categories: Pens, Pencils, Notebooks, Erasers, Other stationery, Miscellaneous — **no
starter products, no prices**.

### 5.3 Expenses for the new modules

`module_expenses` (append): `business` (`lottery` / `other`), `business_date`, `category`,
`description`, `amount`, `method`, `reversal_of`. Thattukada keeps its own `expenses` table, so its
expense totals, P&L and cash closing do not change.

## 6. Cloud (the one additive change)

`supabase/migrations/002_multi_business.sql` replaces only `public.table_kind()` with a version that
also lists the nine new tables (mutable: `lottery_prizes`, `other_products`; append: the rest).
No table, row, policy, grant or other function changes. Run it in Supabase **before** the new app
version goes live. Undo = re-run the old `table_kind` definition from `001_init.sql`.
Until it is run, new records are refused by the cloud, stay queued on the device and are retried
— never lost.

**One-time re-download after upgrade:** a device still on the old app version skips record types
it does not know and moves its pull cursor past them. So the new version, on its first start, sets
the pull cursor back to 0 once (meta flag). Records already on the device are skipped by the
existing pull logic; nothing local is changed or deleted.

## 7. Local database

IndexedDB version 1 → 2: a new migration creates the nine new empty stores. Existing stores and
records are untouched. Backups: `exportBackup` already includes every synced store, so new modules
are included automatically; `BACKUP_VERSION` becomes 2 so an old app version shows "update the
app first" instead of a confusing error. Old backups restore unchanged. Restore stays a merge.

## 8. Screens and navigation

- **Thattukada:** unchanged screens, sidebar, bottom bar and start page (Billing). Additions only:
  a **Home** button in the top bar and an **All businesses** entry in the "More" list.
- **Main Dashboard** (`#/home`): three coloured cards (Thattukada green — current colour; Lottery
  maroon; Other Sales blue), each with today's key figure and an "Open" / quick-sale button.
  Below: the consolidated overview for the chosen period —
  Thattukada net sales · Lottery gross ticket sales (labelled "not income") · Lottery net earnings ·
  Other Sales revenue · expenses by business · cash and UPI received per business and combined ·
  combined result = Thattukada operating profit + Lottery net earnings + Other Sales gross profit
  − their expenses. Every figure links to the module it came from.
- **Lottery workspace** (`#/lottery/…`): Sell (quick entry: pick lot, qty, optional ticket numbers,
  method) · Stock (lots, receive tickets, adjustments) · Commission · Prizes · Closing · Reports ·
  Expenses. Own bottom bar on phones, own sidebar on PC, maroon accent.
- **Other Sales workspace** (`#/other/…`): Sell · Products · Stock · Reports · Expenses. Blue accent.
- Sync pill, settings, backup stay shared (one shop, one sync).

## 9. Testing

- Existing 41 automated tests must stay green and unchanged.
- New automated tests: lottery stock / oversell refusal / reversal / duplicate-ticket detection;
  commission maths for none / percent / per-ticket and received vs outstanding; earnings never
  include gross sales; other-sales stock, profit, low-stock; module expenses kept apart; backup
  round-trip of all modules; two simulated devices selling the same lot offline add up correctly;
  one-time re-download keeps local records; Thattukada reports give identical numbers with and
  without lottery/other data present.
- Browser checks at phone (375 px) and PC widths: every new screen, plus a Thattukada regression
  pass (bill, quick total, products, stock, purchase, expense, cash closing, reports, backup).
- Live cloud check after running `002`: two test devices, lottery and other sales sync both ways,
  no duplicates on resend. Needs the owner to sign in on the test devices (password typed by the
  owner). Real phone check by the owner.

## 10. Known limits (stated up front)

- Lottery and other-sales cash is **not** in Thattukada Cash Closing (kept unchanged). If all cash
  goes into one drawer, compare the drawer with the Main Dashboard's combined cash figure.
- Offline overselling and duplicate tickets between devices are detected after sync, not
  prevented.
- With one shared login, records show which *device* did something, not which person.

## 11. Left to the builder

Exact screen layouts within the existing visual style, wording, chart choice, and sale-number
prefixes (L / O + device letter) — consistent with the current app.
