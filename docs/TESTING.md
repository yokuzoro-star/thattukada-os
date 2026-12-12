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

## Not tested

- **Real Supabase.** No credentials or Postgres were available. The SQL migration has
  not been executed, and `SupabaseCloud` (auth, RPC, REST pull) has not made a real
  request. The sync engine logic is tested against `MemoryCloud`.
- A physical Android phone, installation from the home screen, and real printers. Layout
  was checked at phone size in a desktop Chromium engine.
- Browsers other than Chromium (Firefox, Safari).
- Downloads (backup JSON, CSV, Print / Save as PDF) were not clicked in the walkthrough.
  Their content builders are covered by unit tests (backup, CSV) or are the browser's own
  print dialog.
- Receipt photo capture on a phone camera.
