# Thattukada OS — Version 1

An offline-first, installable web app prototype for a small thattukada.

## Included
- Fast item billing and quick-total sales
- Cash, UPI, credit and other payment labels
- Raw ingredient stock, purchases, adjustments and wastage
- Optional finished-goods stock
- Expenses
- Daily, monthly, yearly and all-time sales summaries
- Optional recipe costing and ingredient deduction
- JSON export/import backup
- PWA service worker for offline app shell

## Important limitations
1. Data is stored in the browser on the device using localStorage in this prototype. It does **not** automatically sync between Android and PC.
2. Use the same device/browser for live data until cloud sync is implemented. Export backups regularly.
3. Recipe costing is optional and only accurate after entering correct recipes, ingredient units and purchase costs.
4. The P&L is an estimate, not statutory bookkeeping. It does not yet calculate opening/closing stock valuation, depreciation, tax, owner drawings, or full cash reconciliation.
5. Prices are starter placeholders. Set actual menu prices before live use.
6. No printer integration, GST invoicing, staff login, supplier ledger, or audit log in V1.

## Run locally
PWA service workers require HTTPS or localhost. For a quick test:
- Install Python 3 if needed.
- Open a terminal in this folder.
- Run: `python -m http.server 8000`
- On the same PC open `http://localhost:8000`

To test on a phone on the same Wi-Fi, use your PC's local IP address and port 8000. Service worker installation on a phone generally requires HTTPS; localhost exception applies only on the same device. For actual installation on Android, deploy the files to a free HTTPS static host such as GitHub Pages.

## Suggested next version
- IndexedDB migration and transactional writes
- Firebase/Supabase cloud sync with authentication, conflict handling and per-device IDs
- Secure multi-device owner/cashier roles
- Supplier ledger and stock purchase invoice workflow
- Better inventory valuation and P&L
- Receipt print/share and daily closing report

## Data model
- products: id, name, price
- bills: id, date, items[], total, payment, customer, kind
- ingredients: id, name, unit, qty, low, costPerUnit
- movements: id, date, ingredientId, type, qty, cost
- finished: id, name, qty
- expenses: id, date, desc, category, amount, payment
- recipes: productId -> [{ingredientId, qty per serving}]
