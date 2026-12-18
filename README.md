# Thattukada OS

Offline-first billing and shop management for **Rameshannan's Thattukada**: a
mobile-first Progressive Web App (PWA) that runs on the shop's Android phone and on a
Windows PC, with optional free cloud sync between them.

- **Works without internet.** Every bill, purchase and expense is saved on the device
  first (IndexedDB) and uploaded later.
- **₹0 to run.** Static files on GitHub Pages; optional Supabase free tier for sync. There
  are no paid APIs, no build step and no runtime dependencies.
- **Honest accounting.** Bills, payments, refunds, expenses and stock movements are
  append-only, so nothing is silently edited or deleted. Mistakes are corrected with
  reversal records, and every action is audit-logged.
- **INR, Asia/Kolkata, DD-MM-YYYY.** Selling prices are entered by the owner, never built in.

## Features

| Area | What it does |
|---|---|
| Billing / POS | Tap-to-add product grid, quantities, discount (owner approval), Cash / UPI / Credit (Udhar) / Other / Cash + UPI split, change calculator, optional customer, offline-safe bill numbers (`P261212-001`), receipt print / share / WhatsApp, cancellation and partial refunds (never delete) |
| Quick total | Keypad sale without items. Shown separately in reports; ingredients are not deducted |
| Products & recipes | Owner-set prices, categories, recipes per serving with live costing (cost, contribution, margin %). Each recipe edit is a new version, so past bills keep their cost |
| Inventory | Raw materials in kg / g / litre / ml / piece / dozen / packet…, opening stock, purchases, automatic deduction by recipe, wastage, own use, returns, stock count adjustments, low-stock alerts, moving-average cost. Negative stock is blocked unless overridden, and overrides are audited |
| Finished products | Optional stock for bought-in items (biscuit packets, soda). A product uses either a recipe or finished stock, never both, so nothing is counted twice |
| Purchases | Supplier, invoice, lines in any compatible unit, paid / unpaid / part paid, supplier payments. Purchases are inventory, not expenses |
| Expenses | Category tiles, receipt photo (compressed), day / month / year breakdown, undo by reversal |
| Customers / Udhar | Outstanding balances, statements, repayments (collections, not revenue), old balances, WhatsApp reminder |
| Cash closing | Opening cash, expected cash calculation, cash in / out, denomination counter, difference, reopen, printable day report |
| Reports | P&L (net sales − COGS = gross profit − expenses = operating profit, with estimate warnings), cash vs revenue, inventory valuation, sales by product, daily / monthly / yearly analytics with charts, CSV exports, Print / Save as PDF |
| Backup & security | JSON backup / merge-restore, daily automatic snapshots on the device, V1 prototype import, owner PIN (salted PBKDF2), audit log, erase device (backup first) |
| Sync | Optional Supabase sync: queue, retries, idempotent uploads, conflict screen for edited master data, manual "Sync now", last sync time |
| Lottery (v2.1) | Ticket lots (lottery, draw date, series, ticket range, cost, selling price, optional commission rate), quick ticket sales with optional ticket numbers, stock per lot, returned / unsold / damaged adjustments, commission received vs estimated, prize payouts, day closing, reports. Ticket sales are shown as money taken, **never as income**; net earnings = ticket margin + commission received − unsold loss − lottery expenses |
| Other Sales (v2.1) | Stationery and other items: products without built-in prices, tap-to-sell, optional stock count with low-stock alert, purchases, estimated gross profit, reports, own expenses |
| All businesses (v2.1) | Home button in the top bar: one card per business with today's figure, and combined figures for any period (each links back to its source). Read-only; it never mixes records |

The interface is English with Malayalam labels (Settings → Shop to turn them off). The
phone layout uses a bottom navigation bar; the PC layout uses a sidebar.

The tea shop screens are unchanged and the app still opens on Billing. Lottery (maroon) and
Other Sales (blue) have their own screens, colours and navigation; their money is not part
of the Thattukada cash closing, P&L or expenses.

## Quick start (on this PC)

You need [Node.js](https://nodejs.org) 20 or newer, but only to run the local server and the tests.

```powershell
npm start
```

Open <http://localhost:8080> and choose **Start a new shop on this device**.

```powershell
npm test
```

All 41 automated tests currently pass (see [docs/TESTING.md](docs/TESTING.md)).

Tip: add `?nosw` to the URL while developing (`http://localhost:8080/?nosw`). It turns
the service worker off so edited files load immediately.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the app is built, the accounting rules and the sync design
- [docs/DATABASE.md](docs/DATABASE.md): local (IndexedDB) and cloud (Supabase) schema
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): GitHub Pages, installing on the phone, Supabase setup, updates
- [docs/TESTING.md](docs/TESTING.md): test results and the manual browser walkthrough
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md): what is not done or not verified, and the configuration you must provide

## Project layout

```
index.html, manifest.webmanifest, sw.js   PWA shell, install manifest, offline cache
src/core/      ids, IST time, money (integer paise), units
src/data/      schema, IndexedDB + in-memory adapters, repository / unit of work, stock cache
src/domain/    business rules: billing, inventory, products/recipes, purchases, expenses,
               customers, cash, reports, backup, setup, auth;
               lottery, other-sales, module-expenses, overview (v2.1)
src/sync/      sync engine, Supabase adapter (plain fetch), in-memory cloud for tests
src/ui/        app shell, DOM helpers, SVG charts, one module per screen in views/
supabase/      SQL migration for the cloud project
tests/         node:test suites (no dependencies)
tools/         static dev server, icon generator
legacy/        the original V1 prototype, kept unchanged
```
