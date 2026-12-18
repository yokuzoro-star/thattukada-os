# Multi-business (Lottery, Other Sales, Main Dashboard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add independent Lottery and Other Sales workspaces and a read-only Main Dashboard to Thattukada OS without changing any Thattukada behaviour or the sync engine.

**Architecture:** Nine new IndexedDB stores (schema v2) written through the existing `Repo`/`UnitOfWork`, so they queue and sync like bills. Each module has one domain file (pure functions over `repo`, all money in paise) and one view file with sub-routes. `app.js` gains a workspace registry; Thattukada's `NAV`, sidebar and bottom bar render exactly as before.

**Tech Stack:** Vanilla ES modules, IndexedDB, `node --test`, Supabase (plain fetch). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-18-multi-business-design.md`

## Global Constraints

- Zero new dependencies; no build step; files served as-is from GitHub Pages.
- Money: integer paise. Commission percent stored as basis points (1250 = 12.5 %). Dates: `business_date` = IST `YYYY-MM-DD`, displayed DD-MM-YYYY via `fmtDate`.
- New financial records are append-only; corrections are reversal records (`reversal_of`, negated qty/amount). `lottery_prizes` and `other_products` are the only new mutable stores.
- Every new record has `business: 'lottery' | 'other'`.
- No prices, costs or commission rates are pre-filled; commission defaults to `commission_type: 'none'`, `commission_value: null`.
- Do not edit: `src/sync/sync-engine.js`, `src/sync/supabase-adapter.js`, `src/data/stock-cache.js`, `src/domain/reports.js`, `src/domain/billing.js`, `src/domain/cash.js`, `supabase/migrations/001_init.sql`, any Thattukada view except the two additions named in Task 6.
- The existing 41 tests must pass unchanged after every task (`node --test tests/`).
- Payment methods for new modules: `cash`, `upi`, `other` (no credit/udhar).

## Review Focus

1. A device upgrading from v1 DB with real data: v2 migration must create only the new stores and leave every existing record and index intact — pinned in Task 1 (upgrade test on a populated MemoryAdapter + browser check in Task 9).
2. Lottery sale reversal then re-sale of the same ticket number must be allowed (reversed tickets are free again) — Task 2.
3. A lot with no commission rate must show "rate not set" and contribute 0 to estimate and outstanding, never NaN — Task 2.
4. Thattukada P&L / dashboard numbers identical with lottery and other-sales data present — Task 4.
5. Restoring a v1 backup into the v2 app works; an old app rejects a v2 backup with "update the app first" — Task 1.

---

### Task 1: Schema v2, module expenses, backup v2, one-time re-download flag

**Files:**
- Modify: `src/data/schema.js`, `src/domain/backup.js`
- Create: `src/domain/module-expenses.js`, `src/domain/upgrade.js`
- Test: `tests/multi-business.test.js` (new file; later tasks append to it)

**Interfaces:**
- Produces stores (sync kind, indexes): `lottery_lots` (append, `business_date`), `lottery_sales` (append, `business_date`, `lot_id`), `lottery_adjustments` (append, `business_date`, `lot_id`), `lottery_commissions` (append, `business_date`), `lottery_prizes` (mutable, `business_date`), `other_products` (mutable, none), `other_sales` (append, `business_date`), `other_stock_movements` (append, `business_date`, `product_id`), `module_expenses` (append, `business_date`, `business`).
- `MIGRATIONS[1](db, tx)` creates any missing store/index from `STORES` (same body shape as v1); `DB_VERSION` becomes 2.
- `addModuleExpense(repo, {business, business_date, category, description, amount, method}) -> record`; `reverseModuleExpense(repo, id, reason) -> record`; `moduleExpenses(repo, business, range) -> {total, by_category:[{category, amount}], rows}`.
- `BACKUP_VERSION = 2`.
- `runUpgrades(repo) -> {repull: boolean}` in `upgrade.js`: if meta `upgrade_v2_repull` is unset, sets meta `sync_cursor` to 0 and `upgrade_v2_repull` to now; returns whether it did. Never touches records.

- [ ] **Step 1: Write failing tests** in `tests/multi-business.test.js` (use `newDevice`, `at` from helpers):
  - `schema v2 has the nine new stores with the right sync kinds` — `isAppendOnly('lottery_sales') === true`, `isMutable('lottery_prizes') === true`, `isMutable('other_products') === true`, `DB_VERSION === 2`, `SYNCED_STORES` includes all nine.
  - `v2 migration on a v1 database keeps existing stores and adds new ones` — run `MIGRATIONS[0]` then `MIGRATIONS[1]` against a fake `db`/`tx` stub that records `createObjectStore`/`createIndex`; assert the second call creates exactly the nine new stores and no existing one.
  - `module expenses stay out of Thattukada expenses` — `addModuleExpense(repo, {business:'lottery', business_date:'2026-12-18', category:'Transport', description:'Agent trip', amount:5000, method:'cash'})`; `(await repo.all('expenses')).length === 0`; `moduleExpenses(repo,'lottery',{from:'2026-12-18',to:'2026-12-18'}).total === 5000`; after `reverseModuleExpense` total `=== 0`; `addModuleExpense` with `business:'thattukada'` throws `AppError` code `invalid`.
  - `backup round-trip includes new stores; v1 backup still restores; version 3 rejected` — export from a device with one module expense, restore into fresh device → expense present; a hand-built `{format, version:1, stores:{expenses:[]}}` validates; `version: 3` throws `/newer app version/`.
  - `runUpgrades resets the pull cursor once and keeps records` — set meta `sync_cursor` 42, add an expense; first `runUpgrades` → `{repull:true}`, cursor 0, expense still there; second call → `{repull:false}`, cursor untouched.
- [ ] **Step 2:** `node --test tests/multi-business.test.js` → FAIL (missing exports/stores).
- [ ] **Step 3:** Implement the interfaces above. `addModuleExpense` validates with `requireText`, `requirePaise`, `requireDate`, `requireMethod(m, ['cash','upi','other'])`, and `business ∈ {'lottery','other'}`; writes via `repo.insert` with audit `{action:'module_expense_added', summary}`. Reversal inserts a copy with negated `amount`, `reversal_of`, and refuses a second reversal (`AppError('invalid', 'Already reversed')`). `MemoryAdapter` needs no change (it opens all `STORES`).
- [ ] **Step 4:** `node --test tests/` → all 41 old + new tests PASS.
- [ ] **Step 5:** Commit `schema v2: lottery/other-sales stores, module expenses, backup v2`.

### Task 2: Lottery domain

**Files:**
- Create: `src/domain/lottery.js`
- Modify: `src/domain/setup.js` (export a shared `nextDocNo`) — only if done without changing `nextBillNo` behaviour; otherwise implement `nextDocNo` inside `lottery.js` and import it in Task 3.
- Test: `tests/multi-business.test.js`

**Interfaces:**
- `nextDocNo(repo, store, letter, date) -> string` — `<letter><device code><YYMMDD>-<seq3>`, e.g. `LA261218-001`; seq = max existing in that store/date with that prefix + 1.
- `receiveLot(repo, {business_date, lottery_name, draw_date, series, ticket_from, ticket_to, ticket_list, qty, unit_cost, unit_price, supplier, commission_type='none', commission_value=null, note}) -> lot` — `qty` positive int; `unit_cost`, `unit_price` paise ≥ 0 and `unit_price` > 0; `commission_type ∈ {'none','percent','per_ticket'}`; `percent` value in basis points 1–10000.
- `lotStock(repo) -> Map<lot_id, {lot, received, sold, adjusted, available}>`.
- `sellLottery(repo, {lot_id, qty, method, ticket_refs=[], business_date=todayIST()}) -> sale` — throws `AppError('oversell', …)` when `qty > available`; `AppError('duplicate_ticket', …)` when any ref (trimmed, upper-cased) is already in a non-reversed sale; `total = qty × lot.unit_price`.
- `reverseLotterySale(repo, sale_id, reason) -> reversal` (negated qty/total, same refs, `reversal_of`; second reversal refused).
- `adjustLotteryStock(repo, {lot_id, qty, type, reason, business_date}) -> adj` — `type ∈ {'returned_to_agent','unsold_expired','damaged','correction'}`; `qty` non-zero int; negative result below 0 available refused for non-`correction`.
- `recordCommission(repo, {business_date, amount, method, kind='sales_commission', lot_id=null, draw_date=null, note=''}) -> rec`; `reverseCommission(repo, id, reason)`.
- `savePrize(repo, prize) -> rec` (insert when no id, update otherwise; `status ∈ {'pending','paid'}`; `paid` requires `paid_date`).
- `duplicateTickets(repo) -> [{ticket, sales:[sale]}]` — refs appearing in ≥2 non-reversed sales.
- `lotterySummary(repo, range) -> {gross_sales, purchase_cost, ticket_margin, commission_estimate, commission_received, commission_outstanding, rate_missing_lots:[lot], unsold_loss, expenses, net_earnings, by_method:{cash,upi,other}, tickets:{opening, received, sold, adjusted, closing}, prizes:{pending_count, pending_amount, paid_amount}, sale_count}`.
  - `purchase_cost` = Σ sold qty × lot.unit_cost; `ticket_margin` = gross_sales − purchase_cost.
  - estimate per lot: percent → lot gross × bp / 10000 (rounded to paise); per_ticket → sold qty × value; none/null → 0 and lot listed in `rate_missing_lots` if it sold in range.
  - `commission_outstanding` = estimate − received, only over lots with a rate.
  - `unsold_loss` = Σ |qty| × unit_cost for `unsold_expired` and `damaged` adjustments in range.
  - `net_earnings` = ticket_margin + commission_received − unsold_loss − expenses (`moduleExpenses(repo,'lottery',range).total`).
  - `tickets.opening` = received − sold + adjusted strictly before `range.from`; `closing` = opening + received + adjusted − sold in range.

- [ ] **Step 1: Write failing tests** (test values only, e.g. lot of 10 tickets, `unit_cost` 3200, `unit_price` 4000):
  - `selling lottery tickets reduces stock and totals gross` — sell 3 cash + 2 upi → available 5; summary gross 20000, purchase_cost 16000, ticket_margin 4000, by_method cash 12000 upi 8000.
  - `overselling is refused until an adjustment adds stock` — sell 11 throws code `oversell`; `adjustLotteryStock(+1,'correction')` then sell 11 works.
  - `duplicate ticket number refused; allowed again after reversal` — sell with refs `['ab 123456']`, again `['AB 123456']` throws `duplicate_ticket`; reverse first sale; third sale with same ref succeeds.
  - `two offline devices selling the same lot add up and duplicates are reported` — two devices joined via `MemoryCloud` + `SyncEngine` (same pattern as `joinB` in `tests/sync-backup.test.js`), each sells 4 with ref `X1`; after both sync: available 2 on both, `duplicateTickets` returns one entry with 2 sales.
  - `commission: percent, per-ticket and missing rate` — lot A percent 500 bp, lot B per_ticket 100, lot C none; sell 2 of each; estimate = 400 + 200 = 600 (`gross` 8000×5 % = 400); `rate_missing_lots` contains C only; record 250 received → outstanding 350; no NaN anywhere (`Number.isFinite` on every numeric field).
  - `net earnings never include gross sales` — with sales 20000, cost 16000, commission received 300, one `unsold_expired` of 1 ticket (loss 3200), lottery expense 500: `net_earnings === 4000 + 300 - 3200 - 500`.
  - `ticket opening/closing across days` — receive 10 on 17th, sell 3 on 17th, sell 2 on 18th; summary for 18th: opening 7, sold 2, closing 5.
  - `prizes are kept apart` — pending prize 5000 and paid prize 1000 → prizes `{pending_count:1, pending_amount:5000, paid_amount:1000}`; `net_earnings` unchanged.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement `src/domain/lottery.js`; all writes through `repo.uow()` with one audit entry each (`lottery_lot_received`, `lottery_sale`, `lottery_sale_reversed`, `lottery_stock_adjusted`, `lottery_commission_received`, `lottery_prize_saved`).
- [ ] **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5:** Commit `lottery domain: stock, sales, commission, prizes, summary`.

### Task 3: Other Sales domain

**Files:**
- Create: `src/domain/other-sales.js`
- Test: `tests/multi-business.test.js`

**Interfaces:**
- Consumes `nextDocNo` (Task 2), `moduleExpenses` (Task 1).
- `OTHER_CATEGORIES = ['Pens','Pencils','Notebooks','Erasers','Other stationery','Miscellaneous']`.
- `saveOtherProduct(repo, {id?, name, category, purchase_price=null, selling_price=null, track_stock=false, low_stock_level=0, active=true}) -> rec`.
- `otherStock(repo) -> Map<product_id, qty>` (tracked products only; Σ movements − Σ sold qty incl. reversals).
- `sellOther(repo, {items:[{product_id, qty}], method, business_date=todayIST(), allowNegative=false}) -> sale` — refuses product with `selling_price == null` (`AppError('no_price')`); refuses tracked product going below 0 unless `allowNegative` (`AppError('oversell')`); line `unit_cost` = product `purchase_price ?? 0`, `cost_known` false when null; `sale_no` via `nextDocNo(repo,'other_sales','O',date)`.
- `reverseOtherSale(repo, id, reason) -> reversal`.
- `addOtherStock(repo, {product_id, qty, type, unit_cost=null, amount=0, method=null, reason='', business_date}) -> mov` — `type ∈ {'opening','purchase','adjustment','return'}`; purchase requires `amount` > 0 and a method.
- `lowStockOther(repo) -> [{product, qty}]` — tracked, active, qty ≤ `low_stock_level`.
- `otherSummary(repo, range) -> {revenue, cost, gross_profit, cost_missing_lines, sale_count, by_method:{cash,upi,other}, purchases_paid, expenses, net, by_product:[{product_id, name, qty, revenue, profit}], daily:[{date, revenue}]}` — `net = gross_profit − expenses`.

- [ ] **Step 1: Write failing tests:**
  - `other sales: price required, stock tracked, profit estimated` — pen (track, price 1000, cost 600, opening 10), notebook (no tracking, price 4000, cost null); sell 3 pens + 1 notebook cash → revenue 7000, cost 1800, gross_profit 5200, `cost_missing_lines` 1, pen stock 7.
  - `other sales oversell refused unless allowed` — sell 8 pens when 7 left throws `oversell`; with `allowNegative:true` stock becomes −1.
  - `reversal restores stock and revenue` — reverse the 3-pen sale → revenue back to 4000, pen stock +3.
  - `low stock alert` — `low_stock_level` 5 with stock 4 → listed; untracked products never listed.
  - `purchases add stock and count as money paid, not cost of sales` — purchase 20 pens amount 12000 upi → stock +20, `purchases_paid` 12000, `cost` unchanged.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (audits `other_product_saved`, `other_sale`, `other_sale_reversed`, `other_stock_added`). **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5:** Commit `other sales domain: products, sales, stock, summary`.

### Task 4: Combined overview domain

**Files:**
- Create: `src/domain/overview.js`
- Test: `tests/multi-business.test.js`

**Interfaces:**
- Consumes `profitAndLoss` (reports.js, read-only), `lotterySummary`, `otherSummary`, `moduleExpenses`.
- `overview(repo, range) -> {range, thattukada:{net_sales, operating_profit, expenses, cash, upi, is_estimate}, lottery:{gross_sales, net_earnings, commission_received, expenses, cash, upi}, other:{revenue, gross_profit, net, expenses, cash, upi}, combined:{result, expenses, cash, upi}}`
  - thattukada.cash = `sales.by_method.cash − sales.refunds_by_method.cash + sales.repayments.cash` (same for upi).
  - lottery.cash = `by_method.cash + ` cash commission received; other.cash = `by_method.cash`.
  - `combined.result = thattukada.operating_profit + lottery.net_earnings + other.net`; lottery gross sales never part of `result`.

- [ ] **Step 1: Write failing tests:**
  - `Thattukada figures are identical with and without other modules` — `standardShop` + one bill; snapshot `profitAndLoss` and `dashboard` (JSON) for today; add lottery lot/sale, other sale, module expenses; re-run → deep-equal to the snapshot.
  - `overview combines results but never adds lottery gross sales` — with the Task 2/3 fixtures: `combined.result === thattukada.operating_profit + lottery.net_earnings + other.net` and `combined.result` does not change when a second lottery sale with zero margin (unit_cost = unit_price lot) is added, while `lottery.gross_sales` grows.
  - `cash and UPI are reported per business and combined` — `combined.cash === sum of the three`.
- [ ] **Step 2–4:** fail → implement → `node --test tests/` PASS.
- [ ] **Step 5:** Commit `overview: combined business figures`.

### Task 5: Cloud allow-list migration

**Files:**
- Create: `supabase/migrations/002_multi_business.sql`
- Test: `tests/multi-business.test.js`

**Interfaces:** `public.table_kind(text)` returns `'mutable'` for the 001 list + `lottery_prizes`, `other_products`; `'append'` for the 001 list + `lottery_lots`, `lottery_sales`, `lottery_adjustments`, `lottery_commissions`, `other_sales`, `other_stock_movements`, `module_expenses`. File header: what it changes, run order (before deploying v2.1.0), and the undo (`001`'s definition).

- [ ] **Step 1: Write failing test** `SQL table_kind lists exactly the synced stores with matching kinds` — read both SQL files as text, parse the last `table_kind` definition's two `in (...)` lists, assert mutable list == stores with `sync:'mutable'` and append list == stores with `sync:'append'` (keeps SQL and `schema.js` in step forever).
- [ ] **Step 2:** FAIL. **Step 3:** write the SQL (`create or replace function` only, same signature, `immutable`). **Step 4:** PASS.
- [ ] **Step 5:** Commit `cloud: allow lottery and other-sales record types (002)`.

### Task 6: App shell — workspaces, Home, accents, upgrade hook

**Files:**
- Modify: `src/ui/app.js`, `src/ui/styles.css`, `index.html` (Home button in `.topbar`)

**Interfaces:**
- `WORKSPACES = { home: {label:'All businesses', accent:''}, lottery: {label:'Lottery', accent:'ws-lottery', nav:[…]}, other: {label:'Other Sales', accent:'ws-other', nav:[…]} }`.
- Routes: `#/home` → `views/home.js`; `#/lottery[/sub]` → `views/lottery.js`; `#/other[/sub]` → `views/other.js`; every Thattukada route unchanged; unknown route still → `#/billing`; default start still `#/billing`.
- `renderChrome()` branches only when `ctx.workspace` is `lottery`/`other`/`home`; for Thattukada routes it outputs byte-identical sidebar/bottom HTML except one added "🏠 All businesses" item in the More sheet. `#app` gets class `ws-lottery` / `ws-other` (maroon `#7a1f2b`, blue `#1d4e89` accents via CSS variables); Thattukada colours untouched.
- `startApp()` calls `runUpgrades(ctx.repo)` once before the first `runSync()`.

- [ ] **Step 1:** Record a Thattukada baseline in the browser preview (`.claude/launch.json` server "thattukada", `?nosw`): `document.querySelector('#sidebar').innerHTML` and `#bottomNav` HTML on `#/billing` saved to scratchpad.
- [ ] **Step 2:** Implement; stub `home.js`, `lottery.js`, `other.js` with a heading so routing can be checked.
- [ ] **Step 3:** Verify: baseline HTML identical on `#/billing` and `#/dashboard`; More sheet shows the extra item; Home button opens `#/home`; `#/lottery` shows maroon chrome with its own bottom bar at 375 px and sidebar at 1280 px; back to `#/billing` restores green chrome; no console errors; `node --test tests/` PASS.
- [ ] **Step 4:** Commit `app shell: business workspaces and Home navigation`.

### Task 7: Lottery screens

**Files:** Create `src/ui/views/lottery.js` (sub-routes `sell` default, `stock`, `commission`, `prizes`, `closing`, `reports`, `expenses`).

- Sell: lot picker (active lots with available > 0, shows name · draw date · series · available · ₹price), qty stepper, optional ticket numbers (one per line or comma), method buttons Cash / UPI / Other, big Save; `oversell` error offers "Record stock adjustment" (owner gate via `ownerGate`). Today's sales list with Reverse (owner gate + reason).
- Stock: lots with received / sold / adjusted / available; "Receive tickets" form (all §5.1 fields; commission type select, value input labelled % or ₹/ticket); adjustment form; red banner listing `duplicateTickets` and any negative `available`.
- Commission: estimate / received / outstanding per lot, "rate not set" lots, record-received form, received list with Reverse.
- Prizes: list pending/paid, add/edit, mark paid (date required).
- Closing: date picker (default today), every `lotterySummary` line from the spec §5.1 "Daily closing" list, gross ticket sales labelled "Ticket sales (not income)".
- Reports: `periodPicker`, KPI tiles from `lotterySummary`, daily bars (reuse `barChart` from `charts.js`), CSV export via `toCSV` + `download`.
- Expenses: same form/list pattern as `views/expenses.js`, backed by `addModuleExpense(…'lottery')`.
- [ ] **Step 1:** Build; **Step 2:** browser-verify each sub-route at 375 px and 1280 px with test data on a throwaway origin (`http://test-a.localhost:8080/?nosw`), including oversell → adjustment flow, duplicate ticket refusal, reversal; console clean; **Step 3:** commit `lottery screens`.

### Task 8: Other Sales screens and Main Dashboard

**Files:** Create `src/ui/views/other.js` (sub-routes `sell` default, `products`, `stock`, `reports`, `expenses`), `src/ui/views/home.js`.

- Other Sell: product grid (tap adds 1, like Billing), cart with qty ±, total, method buttons, Save; `oversell` → confirm "Sell anyway (stock goes negative)?" passing `allowNegative`. Products: add/edit (category from `OTHER_CATEGORIES`), stock toggle, low-stock level. Stock: levels, low-stock list, opening/purchase/adjustment form. Reports: period picker, KPIs, by-product table, daily/monthly bars, CSV. Expenses: as lottery, `business:'other'`.
- Home: three cards (green Thattukada → `#/billing` "New bill" + `#/dashboard`; maroon Lottery → `#/lottery`; blue Other Sales → `#/other`) each with today's headline figure; below, `periodPicker` + overview tiles exactly as spec §8 lists, each tile linking to its module; lottery gross labelled "Ticket sales (not income)"; `is_estimate` warning shown when Thattukada's P&L is an estimate.
- [ ] **Step 1:** Build; **Step 2:** browser-verify at 375 px and 1280 px, check every Home figure against the module screens for the same period; console clean; **Step 3:** commit `other sales screens and main dashboard`.

### Task 9: Offline shell, version, docs, full regression

**Files:** Modify `sw.js` (add the 8 new files to `SHELL`, `VERSION = 'v2.1.0'`), `package.json` (`"version": "2.1.0"`), `README.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/DEPLOYMENT.md` (run 002 before deploy), `docs/TESTING.md` (results), `docs/LIMITATIONS.md` (§10 limits).

- [ ] **Step 1:** Upgrade check: in a browser origin set up on the **v2.0.5 tag** build with a bill, a purchase and an expense, load the new build → DB version 2, old records and stock unchanged, new stores empty, `upgrade_v2_repull` set.
- [ ] **Step 2:** Thattukada regression at 375 px and 1280 px: item bill, quick total, cancel/refund, product price edit, recipe, purchase, expense, stock count, cash closing, reports, backup download + restore. Offline: SW serves all files (`caches` lists 54 entries), app opens with network off.
- [ ] **Step 3:** `node --test tests/` PASS; update docs with real results only.
- [ ] **Step 4:** Commit `v2.1.0: offline shell, docs and test results`. **Do not push** — deployment waits for the owner to run 002 in Supabase and approve.
