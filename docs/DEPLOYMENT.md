# Installation and deployment

Everything here is free. You need a GitHub account. A Supabase account is needed only if
you want the phone and the PC to share data.

## 1. Run locally (development / trying it out)

```powershell
npm start
```

Open <http://localhost:8080>. Node.js is used only for this tiny static server and for
`npm test`; the app itself has no dependencies and no build step. Any static server
works, for example `python -m http.server 8080`.

Notes:
- `http://localhost` counts as a secure context, so the service worker (offline mode) and
  the owner PIN work. **Opening the PC's LAN address (http://192.168.x.x:8080) on the phone
  does not**: browsers disable service workers and WebCrypto on plain-HTTP non-localhost
  addresses. Use the GitHub Pages HTTPS address for the phone.
- Add `?nosw` while editing code (`http://localhost:8080/?nosw`). It unregisters the
  service worker and clears its cache so you always load the latest files. Business data
  in IndexedDB is not touched.

## 2. Publish on GitHub Pages (HTTPS, free)

1. Create a repository on GitHub, for example `thattukada-os`. A public repository is free
   for Pages; for a private repository Pages needs a paid plan. The code contains **no
   secrets and no shop data**, because all business data stays on the devices and in your
   own Supabase project.
2. Push this folder to it:

   ```powershell
   git init
   ```

   ```powershell
   git add .
   ```

   ```powershell
   git commit -m "Thattukada OS"
   ```

   ```powershell
   git branch -M main
   ```

   ```powershell
   git remote add origin https://github.com/<your-user>/thattukada-os.git
   ```

   ```powershell
   git push -u origin main
   ```

3. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch →
   Branch: `main` / `(root)` → Save.**
4. After a minute the app is at `https://<your-user>.github.io/thattukada-os/`. All paths
   in the app are relative, so it works from that sub-folder. The empty `.nojekyll` file
   tells Pages to serve the files as they are.

### Updating to v2.1 (Lottery and Other Sales)

Do these in order:

1. **Download a backup on every device that has real sales** (Settings → Backup →
   Download backup).
2. If you use cloud sync: open Supabase → SQL Editor, paste the whole of
   `supabase/migrations/002_multi_business.sql` and press **Run**. It only adds the new
   record types to the list the cloud accepts; no data is read or changed. If you skip it,
   lottery and other-sales records stay queued on the device ("N to sync") until it is run.
3. Publish the new files (push to GitHub). `sw.js` is already at `v2.1.0`.
4. On each device, close the app fully and open it again. On first start it downloads all
   cloud records once more (records already on the device are skipped).

### Updating the app later

1. Change the files.
2. **Bump `VERSION` in `sw.js`** (for example `v2.0.2` → `v2.0.3`). Without this, installed
   phones keep using the cached old files.
3. Commit and push. Devices download the new version in the background and show
   "App updated — reopen the app". It takes effect after the app is fully closed (swipe it
   away from recent apps) and opened again.

## 3. Install on the shop phone (Android)

1. Open the GitHub Pages address in **Chrome**.
2. Menu ⋮ → **Add to Home screen / Install app**.
3. Open it from the home-screen icon (it runs full screen and works offline).
4. First run: **Start a new shop on this device**. Enter the shop name, owner name, device
   name and device letter (for example `P` for phone; it prefixes bill numbers), and
   optionally an owner PIN. Then enter your selling prices; items without a price cannot
   be billed until the owner sets one.
5. Recommended: Settings → PIN & approvals → set an owner PIN, so discounts, refunds,
   cancellations and price changes need it.

Android may clear a website's storage when the phone is very low on space. Installing the
app and allowing "persistent storage" (requested automatically) reduces this risk. Still,
**turn on cloud sync, or download a backup regularly** (Settings → Backup).

## 4. Install on the Windows PC

Open the same address in Chrome or Edge → address-bar install icon (or Menu → Apps →
Install). Without cloud sync the PC has its own separate data. To see the phone's data,
set up section 5 and then choose **Join my shop from the cloud** on the PC.

## 5. Cloud sync with Supabase (optional, free tier)

Cloud sync was tested on 14-12-2026 against a real free-tier Supabase project (Mumbai)
with two separate browser profiles acting as two devices: uploads, downloads, joining,
duplicate protection and price conflicts all worked (details in [TESTING.md](TESTING.md)).
It has not yet been tested between a real phone and the PC, so make a few bills on each
before relying on it.

### 5.1 Create the project

1. Sign up at <https://supabase.com> → **New project** (free plan). Choose the region
   closest to Kerala, for example Mumbai (`ap-south-1`), and save the database password
   somewhere safe (the app never needs it).
2. **SQL Editor → New query** → paste the whole of
   [`supabase/migrations/001_init.sql`](../supabase/migrations/001_init.sql) → **Run**.
   It should finish with "Success. No rows returned". (Supabase warns about "destructive
   operations" because of the `drop trigger if exists` / `revoke` lines; on a new project
   that is safe.) The script grants all access it needs itself, so it works whether or not
   *Grant API access to new tables automatically* was ticked when creating the project.
3. **Authentication → Providers → Email**: leave enabled.
   - Either keep **Confirm email** on and set **Authentication → URL Configuration → Site
     URL** to your GitHub Pages address, so the confirmation link opens correctly;
   - or turn **Confirm email** off (simplest when only the family uses the shop logins).
4. **Project Settings → API Keys**: copy the **Publishable key** (`sb_publishable_…`) and the
   Project URL (`https://<project-ref>.supabase.co`, shown on the project home page). Older
   projects show a legacy **anon** key instead, which also works. Never put the **secret** /
   `service_role` key into the app: the app refuses it.
5. After every device has its login, you can turn off **Authentication → Sign In /
   Providers → Allow new users to sign up**, so nobody else can create accounts in your
   project. Existing logins keep working.

### 5.2 Connect the first device (normally the shop phone)

Settings → **Cloud sync**:
1. Paste the Project URL and Publishable key → **Save project**.
2. Enter an email and password → **Create account** (confirm the email if required), then **Sign in**.
3. **Connect "<shop name>" to the cloud.** This creates the shop in the cloud and uploads
   all existing records.
4. The pill at the top shows the sync state. **Sync now** forces a sync. Settings → Cloud
   sync shows the last sync time, records waiting and any errors.

### 5.3 Join from the second device (the PC)

On a fresh install choose **Join my shop from the cloud**. Enter the same Project URL,
Publishable key, email and password, your name and a **different device letter** (for example
`D`), then **Sign in & download data**.

To use a separate login for the second device, create it with **Create account** on
that device, then on the first device add its email under Settings → Cloud sync → *Add
another login to this shop*.

If the second device was already set up on its own before joining, sign in under
Settings → Cloud sync. The app offers to join the existing shop: its own bills are
uploaded into that shop and its starter settings give way to the shop's.

### 5.4 How it behaves

- Sales, purchases and expenses are saved instantly on the device and uploaded within a
  few seconds when online (or at the next connection).
- Uploads are idempotent: a retry after a lost response never creates a duplicate bill.
- Bills from both devices always merge. If the same product price or setting was edited
  on both devices before syncing, nothing is overwritten: Settings → Cloud sync lists the
  conflict and the owner chooses which version to keep.
- Free-tier limits (when this was written: 500 MB database; free projects pause after
  about a week without activity; check Supabase's current pricing page) are far above a
  tea shop's volume, because a bill is only a few records. Daily syncing from the shop
  keeps the project active. If it is paused, restore it from the Supabase dashboard. The
  app keeps working offline meanwhile and catches up afterwards.

## 6. Moving data from the old prototype

If this browser was used with the V1 prototype (its data is in `localStorage`), Settings →
Backup shows **Old version data found** with an import button. Old bills come in as
quick-total sales and old running expenses as expenses. The prototype's "stock purchase"
expenses are skipped so they are not counted as both stock and expense; enter current
stock with Inventory → opening stock instead. The prototype itself is kept unchanged in
`legacy/v1-prototype/`.

## 7. Backups

- **Settings → Backup → Download backup now** saves one JSON file with every record. Keep
  copies off the phone (Google Drive, email, PC).
- **Restore** merges a backup into the current device: missing records are added and nothing
  is overwritten or deleted, so it is safe to run twice. A backup from a different shop
  is refused.
- The app also keeps one automatic snapshot per day for the last 7 days inside the
  browser. These are lost if the browser's site data is cleared, so they do not replace
  real backups.
