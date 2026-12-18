# Limitations, incomplete features and required configuration

## Configuration you must provide

| What | Where | Needed for |
|---|---|---|
| Selling prices | First-run price screen or Products | Billing (unpriced items cannot be sold) |
| Owner PIN (recommended) | Settings → PIN & approvals | Discounts, refunds, cancellations and price edits require approval (without a PIN they ask for a simple confirmation) |
| Recipes and ingredient purchases / opening stock | Products → Recipe, Inventory, Purchases | Ingredient costing, automatic stock deduction, real gross profit (until then the P&L is marked as an estimate) |
| Minimum stock per ingredient | Inventory → Edit | Low-stock alerts |
| GitHub repository with Pages enabled | [DEPLOYMENT.md §2](DEPLOYMENT.md#2-publish-on-github-pages-https-free) | HTTPS address for the phone (offline mode and PIN need HTTPS) |
| Supabase project URL + Publishable (public) key + an email login | [DEPLOYMENT.md §5](DEPLOYMENT.md#5-cloud-sync-with-supabase-optional-free-tier) | Phone ↔ PC sync. No credentials are included, and none were invented |
| Bump `VERSION` in `sw.js` | every deploy | Devices picking up new versions |

## Not verified (implemented, but not proven in a real environment)

- **Cloud sync between a real phone and the PC.** Sync was tested against a real Supabase
  project, but with two browser profiles on one PC, not with the Android phone over mobile
  data. Make a few bills on each device and confirm they appear on the other before
  relying on it.
- **Supabase free-tier pausing.** Free projects pause after a period without activity;
  restoring a paused project was not tested. The app keeps working offline meanwhile.
- **Not run on a physical Android phone.** The phone layout was checked at 375 × 812 in a
  desktop Chromium engine; installing to the home screen and camera receipt photos were
  not exercised.
- **Only Chromium was used.** Firefox / Safari were not tested.

## Not implemented

- **Thermal / Bluetooth receipt printers.** Receipts use the browser print dialog
  (works with printers Android or Windows can print to) or Share / WhatsApp as text.
- **GST invoices** (GSTIN, HSN codes, tax breakup). Not needed for a small unregistered
  shop; prices are treated as final amounts.
- **Direct PDF generation.** PDF is produced with Print → "Save as PDF".
- **Native .xlsx files.** Exports are CSV (UTF-8 with BOM), which Excel and Google Sheets
  open directly.
- **UPI payment integration / QR generation.** UPI is recorded as a payment method; the
  money itself moves outside the app.
- **Per-user logins on the same device.** "Who is using this device" records the
  operator name on bills and audit entries. It is not authentication; the owner PIN is
  the approval control.
- **Automatic off-device backups without cloud sync.** Daily snapshots stay inside the
  browser. Without Supabase, download backups manually.
- **Full Malayalam interface.** Navigation, product names, payment methods and key
  labels have Malayalam; forms and reports are English.

## Lottery and Other Sales (v2.1)

- Lottery and Other Sales cash is **not** in the Thattukada Cash Closing (that screen is
  unchanged). If all cash goes into one drawer, compare it with the combined cash figure on
  the All businesses page.
- Two devices selling offline can oversell a lot or sell the same ticket number twice.
  This is not prevented; it is shown as a red warning after sync, for the owner to correct.
- With one shared login, records show which *device* did something, not which person.
- Commission is only estimated when you enter a rate on the lot; otherwise it shows
  "rate not set" and only commission actually received counts.
- Other Sales gross profit is an estimate when an item has no purchase price (a warning
  says how many lines).
- The Thattukada Expenses screen is wider than a 375 px phone screen (sideways scroll).
  This was already so in v2.0.5 and was left alone because tea shop screens were not to be
  changed.
- Google login is not implemented (postponed). Sign-in is still the existing
  email / password cloud login.

## Known limitations of the design

- **Quick-total sales have no ingredient cost.** Their ingredient use appears only via
  physical stock counts, and the P&L is flagged as an estimate when quick totals exist.
- **Products without a recipe** are costed at ₹0 (flagged as an estimate).
- **Costing uses moving-average purchase cost**, not FIFO. This suits a tea shop but
  differs from strict FIFO accounting.
- **Browser storage can be cleared** by the user or, under severe low-space pressure,
  by Android. Installing the app and persistent storage reduce the risk; cloud sync or
  regular backups remove it.
- **One tab per device is assumed.** Two open tabs of the app on the same device both
  write to the same database safely (transactions are atomic), but the second tab's
  screens do not refresh automatically until you navigate.
- **The owner PIN is a local control.** Someone with full access to the device's
  browser data could bypass it; it prevents casual mistakes, not a determined attacker.
  Cloud data is protected separately by Supabase login and Row Level Security.
- **Device clock.** Business dates come from the device clock (converted to IST). A
  phone with a wrong date will file bills on the wrong day; turn on automatic time.
- **Conflicts are resolved per record** (keep mine / use cloud), not field by field.
  Conflicts only affect master data (prices, settings…); bills never conflict.
- **The PC LAN address over plain HTTP** (`http://192.168.x.x`) does not support offline
  mode or the PIN. Use GitHub Pages (HTTPS) for the phone.
