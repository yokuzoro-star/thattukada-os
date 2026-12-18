# Testing

## How to run

```powershell
npm test
```

This uses Node's built-in test runner (`node --test`), so there is nothing to install. Tests
run the real domain, repository and sync code against an in-memory storage adapter with
IndexedDB semantics and an in-memory cloud that follows the same rules as the Supabase
SQL function. The clock is fixed per test, so IST dates are deterministic.

## Result: 41 / 41 passing (12-12-2026, Node 26)

### The 20 required scenarios

| # | Scenario | Test |
|---|---|---|
| 1 | Individual product billing | `1. individual product billing creates bill, item and payment` |
| 2 | Multiple quantities | `2. multiple quantities multiply price and recipe` |
| 3 | Quick total billing | `3. quick-total sale is unitemised and does not touch stock` |
| 4–5 | Cash payment, UPI payment | `4. cash payment and 5. UPI payment are recorded by method` |
| 6 | Split payment | `6. split payment cash + UPI must add up to the total` |
| 7 | Credit sale + repayment | `7. credit sale and partial repayment: repayment is not revenue` |
| 8 | Ingredient deduction | `8. ingredient deduction follows the recipe × quantity` |
| 9 | Stock purchase | `9. stock purchase adds stock at weighted average cost and is not an expense` |
| 10 | Wastage | `10. wastage reduces stock at average cost; negative stock needs override` |
| 11 | Expense tracking | `11. expenses: tracking, purchase category blocked, reversal instead of delete` |
| 12 | Bill cancellation / refund | `12a. full cancellation reverses payments and credit, optionally restocks`; `12b. partial refund, then cancel never refunds more than the bill` |
| 13 | Daily report | `13. daily report + 16. profit calculation (known results)` |
| 14 | Monthly report | `14. monthly report: repayments are collections, not revenue` |
| 15 | Yearly report | `15. yearly report: month-by-month` |
| 16 | Profit calculation | same as 13: net ₹250, COGS ₹107, gross ₹143, operating −₹357 for the test day |
| 17 | Offline transactions | `17. offline transactions are saved locally, queued, and uploaded when back online` |
| 18 | Sync duplicate prevention | `18. duplicate prevention: a retry after a lost response never duplicates a bill` |
| 19 | Backup and restore | `19. backup and restore: merge adds missing records, never overwrites or duplicates` |
| 20 | Multi-device conflict | `20a. concurrent device sales merge`; `20b. simultaneous price edits are a conflict, never a silent overwrite`; `20c. remote edit arriving while a local edit is unsynced becomes a conflict on pull` |

### Additional tests

- negative stock is blocked unless an override is authorised, and the override is audited
- recipe change does not rewrite historical bill costs
- recipe costing shows cost, contribution and margin
- discount needs owner approval; PIN is verified from a salted hash
- products without a price cannot be billed; append-only records cannot be edited
- receipt text contains bill number, lines and total
- business date uses Asia/Kolkata regardless of device timezone
- period ranges (today / yesterday / week from Monday / month / year / custom)
- units and money (conversion, rounding, ₹ formatting with Indian grouping)
- UUIDs are unique v4
- stock count records adjustments; low stock alerts use minimum stock
- finished-product stock is reduced by sales and never double counted with recipes
- refunds reduce net sales on the day they happen
- cash closing: expected vs counted cash, UPI and credit kept separate
- dashboard figures come only from stored transactions
- second device joins and receives the full shop data
- a device set up separately can adopt the shop: its bills upload, starter records defer to the shop
- CSV export is Excel-friendly and safe (BOM, CRLF, formula-injection guard)
- V1 prototype data converts without double counting purchases
- sync pull catches an upload that commits late with a lower server number

## Manual browser walkthrough (12-12-2026)

Run in the Chromium-based browser pane of the Claude desktop app against `npm start`,
using a throwaway shop and made-up prices (Chai ₹12, Vada ₹10, Dosa ₹30, Appam ₹15, Bread
Omelette ₹40, Coffee ₹15, Porotta ₹12). The throwaway owner PIN used was `1234`. This
was test data in that browser profile only, not real shop data.

| Step | Checked | Result |
|---|---|---|
| First run | Setup form → prices step → billing screen | OK |
| Itemised bill | 2 Chai + 1 Vada, Cash + UPI split ₹20 + ₹14, bill `D261212-001`, receipt | OK |
| Partial refund | ₹10 by cash with reason, owner approval | OK, "Refund" badge shown |
| Quick total | ₹40 by UPI, listed separately | OK |
| Credit bill | Dosa ₹30, ₹10 paid now, customer required | OK, Udhar ₹20 |
| Cancel after refund | Offered ₹24 (not ₹34), reversal recorded, day total ₹70 | OK |
| Dashboard | Gross ₹104 = cash 30 + UPI 54 + credit 20; net ₹70 | OK |
| Udhar repayment | ₹15 of ₹20, outstanding ₹5 | OK |
| Purchase | 10 litre milk ₹550 + 500 g tea ₹200 (gram → kg conversion), UPI | OK: tea 0.5 kg at ₹400/kg |
| Recipe | Chai = 100 ml milk + 5 g tea → cost ₹7.50, margin 37.5% | OK |
| Stock deduction | Sold 3 Chai → milk 9.7 L, tea 0.485 kg, stock value ₹727.50 | OK |
| Cash change | ₹50 received for ₹36 → change ₹14 | OK |
| Expense | Gas ₹20 cash | OK |
| Cash closing | Expected ₹41 (66 + 15 − 20 − 20), counted ₹40 → −₹1 short | OK, matches hand calculation |
| P&L | Net ₹106, COGS ₹22.50, gross ₹83.50, opex ₹20, operating ₹63.50, inventory ₹0 + 750 − 22.50 = ₹727.50 | OK |
| Analytics | Daily / monthly / yearly render | OK |
| PIN | Set PIN; wrong PIN rejected; correct PIN allows discount | OK |
| Settings | Cloud, backup, audit log screens render; audit log lists every action | OK |
| Phone layout (375 × 812) | Bottom nav, cart bar, bottom-sheet checkout, More menu | OK after fixes below |
| Offline | Service worker active (45 files cached). Dev server **stopped**, page reloaded, opened from cache, new bill `D261212-005` saved | OK |
| Console | No errors except the deliberate probe request made while the server was stopped | OK |

### Problems found in the walkthrough and fixed

- Split payment: the UPI part only updated after leaving the cash field. Now live.
- Receipt lines appeared out of order. Bill items now store `line_no`.
- Bill lists showed raw `cash+upi`. Now "Cash + UPI".
- Dashboard per-method tiles now show refunded amounts.
- Purchases: the "cash drawer" hint showed for UPI payments.
- Recipe editor: the first tap on "+ Add ingredient" after typing a quantity was lost (the
  layout shifted). Costing now updates while typing.
- Amounts with paise displayed as "₹727.5". Now "₹727.50".
- Expenses and Cash Closing were cramped on tablet widths. They now use a single column
  below 1180 px; expense category tiles are compact.
- Estimate warnings counted items on cancelled bills.
- Audit messages showed raw paise for price changes.
- The header shop name overlapped the sync pill on phones.
- Payment-method buttons were uneven and cut off Malayalam labels on phones. They now
  wrap 3 + 2.
- Navigation was visible (but unusable) during first-run setup. Now hidden.
- Sync pull cursor could, in theory, skip a late-committing upload. The cursor now trails
  recent rows (new test added).

## Live cloud sync test (14-12-2026)

Against a real free-tier Supabase project (Mumbai), with `001_init.sql` run in the SQL
editor. Two separate browser profiles (`test-a.localhost`, `test-b.localhost`) acted as two
devices, using a throwaway shop "SYNC TEST (not real)" and test prices.

| Check | Result |
|---|---|
| Schema: 3 tables with RLS on, 3 read policies, 5 views, append-only trigger | Present |
| Signed-out caller (public key only): read / insert tables, views, every RPC | All refused (401) |
| Device A: create account, connect shop, 2 bills | Uploaded automatically within seconds (35 records) |
| Re-send the same bill (lost-response retry) | `duplicate`, no second bill |
| Re-upload a bill with a changed total | `duplicate`, cloud total unchanged |
| Direct REST delete / update / insert with the signed-in token | Refused (403) |
| Record for another shop, unknown table | `rejected` |
| Push to / pull from a shop the login is not a member of | Refused / 0 rows |
| Device B: Join from the cloud | Downloaded shop, prices and both bills |
| Bill made on B through the billing screen | Uploaded; appeared on A after Sync now |
| Chai price changed on B while offline and on A online | Conflict shown on B; nothing overwritten |
| Resolve "Keep this device's" / "Keep other device's" | Both work; A follows; audit entry synced |
| Final totals: cloud, A and B | Identical: 3 bills, ₹56 sales, ₹56 payments, Chai ₹14 |

Found and fixed during this test:
- The conflict table showed money in paise ("1500"); it now shows "₹15".
- New Supabase projects no longer grant API access to new objects automatically; the SQL
  now grants exactly what the app needs and revokes the defaults given to signed-out users.
- Key field relabelled for Supabase's new "Publishable" keys; a secret / service_role key
  is refused.

## v2.1 multi-business (18-12-2026)

Automated: **64 / 64 passing** (`node --test tests/`): the 41 earlier tests unchanged, plus
23 in `tests/multi-business.test.js` (schema v2 migration on a v1 database, module expenses
kept out of Thattukada expenses, backup v2 round trip and v1 restore, one-time re-download,
lottery stock / oversell refusal / duplicate ticket refusal and re-sale after reversal,
two offline devices selling the same lot through a simulated cloud, commission for none /
percent / per-ticket, earnings never including gross ticket sales, opening / closing ticket
stock, prizes kept apart, other-sales price / stock / reversal / low stock / purchases,
Thattukada P&L and dashboard identical with the other businesses present, combined
overview, SQL allow-list equal to the app's stores, offline file list complete).

Browser checks (Chromium in the app's preview pane, throwaway test origins, test data only):

- Tea shop sidebar and bottom bar HTML on Billing and Dashboard identical before and after;
  More shows the extra "All businesses" item; colours return to green when leaving Lottery.
- Lottery at 1280 px: received a lot (ticket count filled from the number range), sold,
  duplicate ticket refused, oversell → owner approval → stock correction → sale, undo,
  commission recorded (estimate ₹18, received ₹15, outstanding ₹3), prizes added and marked
  paid, expense, day closing: net ₹67 = margin ₹72 + commission ₹15 − expense ₹20.
- Other Sales at 1280 px: products without price, tap-to-sell, "sell anyway" below zero,
  undo, stock purchase, expense; reports net ₹47 = ₹70 − cost ₹18 − expense ₹5.
- All businesses: every figure equal to its module screen (combined ₹162 = 48 + 67 + 47;
  cash ₹481 = 36 + 375 + 70; tea shop ₹48 / cash ₹36 / UPI ₹12 equal its Dashboard).
- Phone width 375 px: all 14 new screens fit (no sideways scrolling).
- Upgrade: a shop made with the v2.0.5 tag (bill, purchase, expense) opened with v2.1 →
  database version 2, every old record and stock value unchanged, new stores empty,
  re-download flag set; all 10 tea shop screens open without errors; a new bill saved as
  `A261218-002`.
- Offline: the service worker cached 55 files (`thattukada-os-v2.1.0`); with the server
  stopped the app opened, including Lottery, Other Sales and All businesses.

Not tested for v2.1: the live Supabase project (002 has not been run yet), a real phone,
and the two-device sync of lottery records against the real cloud (covered only by the
simulated cloud test).

## Not tested

- **Sync between the real phone and the PC.** The live Supabase test used two browser
  profiles on one PC (see "Live cloud sync test" above).
- A physical Android phone, installation from the home screen, and real printers. Layout
  was checked at phone size in a desktop Chromium engine.
- Browsers other than Chromium (Firefox, Safari).
- Downloads (backup JSON, CSV, Print / Save as PDF) were not clicked in the walkthrough.
  Their content builders are covered by unit tests (backup, CSV) or are the browser's own
  print dialog.
- Receipt photo capture on a phone camera.
