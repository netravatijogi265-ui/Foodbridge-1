# FoodBridge v2 – Surplus Food Rescue Web App

FoodBridge connects **donors** (canteens, hostels, event halls) who have surplus food with **approved NGOs and volunteers** who claim and pick it up before it spoils.

Built with **HTML, CSS, and vanilla JavaScript ES modules** (no framework, no build step) on the **Firebase free Spark plan** (Google Authentication, Cloud Firestore, and Hosting — no Cloud Functions, Cloud Storage, or paid APIs).

---

## What’s New in Version 2

1. **Admin approval page** — Admins approve or reject registered NGOs right inside the app (admin identity is created manually in Firebase Console).
2. **Cancel & Release** — Donors can cancel unclaimed posts; NGOs can release a claim before pickup (atomic transaction).
3. **Food type & cooked-at time** — Veg / Non-veg tag + FSSAI-style dot indicator, cooked-at timestamp, and a food-type filter.
4. **Open in Maps** — One-tap Google Maps link for every pickup address.
5. **History page & weekly impact chart** — Per-user history tab plus a pure vanilla SVG bar chart of meals rescued per week (last 8 weeks).
6. **English & Kannada switch** — Instant bilingual UI toggle persisted in `localStorage`.
7. **Installable PWA (offline-safe)** — App-shell service worker + manifest + PNG icons. Cached donations are **never** shown as live.

### Existing Features Kept
- Google sign-in with permanent roles (`donor` or `ngo`).
- NGO approval required before reading/claiming food.
- Donor post & edit (meals `1–1000`, expiry up to `72` hours, address, phone).
- Atomic `runTransaction` claim so two NGOs cannot claim the same food.
- Phone numbers stored separately in `contacts/{id}` — readable only by the donor and the NGO that claimed that food.
- Search, status & urgency filters, impact stat cards, toast messages, dark mode (auto + manual toggle), visible focus outlines, loading/empty/error states.

---

## File Structure

| File | Purpose |
| --- | --- |
| `index.html` | Semantic HTML shell, auth/setup/pending screens, tabs, donor form, filters, PWA tags |
| `style.css` | Mobile-first green theme with yellow accent (`--sun`), dark mode, prominent time-left badge, focus rings |
| `app.js` | Firebase Auth/Firestore logic, live snapshot check, transactions, rendering, SVG chart, admin panel |
| `i18n.js` | English (`en`) and Kannada (`kn`) translation dictionary |
| `firestore.rules` | Strict server-side security rules (default deny, type/length/state validation) |
| `firestore.rules.test.js` | Automated emulator security tests (allowed + denied cases) |
| `manifest.webmanifest` | PWA install metadata |
| `sw.js` | Service worker caching **only** the static app shell (never Firestore data) |
| `icons/` | App icons (`icon.svg`, `icon-192.png`, `icon-512.png`, `icon-512-maskable.png`) |
| `firebase.json` / `.firebaserc` | Firebase Hosting, Firestore rules, and Emulator configuration |
| `package.json` | Dev dependencies for running Firestore rules tests |

---

## Database Structure (Firestore)

| Collection | Document ID | Fields | Who can access |
| --- | --- | --- | --- |
| `users` | `{uid}` | `name`, `role` (`"donor"` \| `"ngo"`), `createdAt` | Owner or admin can `get`; admin can `list`; owner can `create` once (no `update`/`delete`). |
| `admins` | `{uid}` | `{ note: "Owner" }` *(manual in Console)* | Owner can `get` only. No client `list`/`create`/`update`/`delete`. |
| `approvals` | `{uid}` | `status` (`"approved"` \| `"rejected"`), `reviewedBy`, `reviewedAt` | Owner or admin can `get`; admin can `list`/`create`/`update` for NGO users only. |
| `donations` | auto ID | `donorId`, `name`, `food`, `foodType`, `qty`, `cookedAt`, `addr`, `exp`, `status`, `claimedBy`, `by`, `created`, optional `pickedAt` / `cancelledAt` | Donor, approved NGO, or admin can `read`; state transitions enforced by rules; no `delete`. |
| `contacts` | same as donation ID | `donorId`, `phone` (`10–15` digits) | Only owning donor or claiming approved NGO can `get`; no `list`/`delete`. |

---

## Setup Instructions

### 1. Firebase Console Setup (Spark Plan)
1. Open your Firebase project (`food-bridge-91fac`) in the [Firebase Console](https://console.firebase.google.com/).
2. Enable **Authentication → Sign-in method → Email/Password** and/or **Google**. *(You can also click **Explore Demo (no login needed)** or open `?demo=1` to preview the full app with local sample data.)*
3. Ensure **Cloud Firestore** is created.
4. Go to **Authentication → Users** and copy your own **User UID** (after signing into FoodBridge once).
5. Create your **Admin account manually** in Firestore:
   - Collection: `admins`
   - Document ID: `<your exact User UID>`
   - Field: `note` (string) = `"Owner"`
6. **Upgrading from v1:** If you previously created any document in `approvals/{uid}` without a `status` field, add field `status` (string) = `"approved"` so v2 rules recognize that NGO as approved.
7. Publish `firestore.rules` (via Console Rules tab or CLI deploy below — only when you are ready).

### 2. Local Preview (No Build Step)
ES modules and service workers require `http://localhost` (not `file://`):
```bash
npx --yes serve .
```
Open the URL printed in the terminal (e.g. `http://localhost:3000`).

---

## Testing

### Automated Firestore Rules Tests (Emulator)
The Firestore Emulator requires **Java (JDK 11+, recommended JDK 21)** and **`firebase-tools`**.

1. Install JDK 21 (e.g. Eclipse Temurin) and verify:
   ```bash
   java -version
   ```
2. Install Firebase CLI (once):
   ```bash
   npm install -g firebase-tools
   ```
3. Install test packages in this folder:
   ```bash
   npm install
   ```
4. Run all rules tests:
   ```bash
   npm run test:rules
   ```
   On Windows PowerShell if `npm` script policy blocks `npm.ps1`, use `npm.cmd install` and `npm.cmd run test:rules`.

### What the Rules Tests Cover
- Unauthenticated users denied everywhere (default deny).
- User cannot register as `admin`, add extra fields, change role later, or delete profile.
- Nobody (not even an admin) can add/modify/delete `admins/{uid}` from the client.
- Pending/rejected NGOs cannot self-approve, list users, or read/claim donations.
- Admin can approve/reject NGOs, but cannot approve a donor account.
- Donor must create `donations/{id}` + `contacts/{id}` together in a batch.
- Invalid meal counts (`0`, `1001`, floats, strings), invalid `foodType`, future `cookedAt`, `exp > 72h`, and bad phone numbers are all rejected.
- Donor can edit/cancel only their own **unclaimed** post.
- Double-claim, expired claim, and releasing/picking up someone else's claim are all rejected.
- Claiming NGO can read donor phone while claimed/picked, and **immediately loses access** after releasing the claim.

### Manual Browser Checklist
- Toggle **English ↔ ಕನ್ನಡ** and confirm all labels switch cleanly and persist after reload.
- Toggle **Light ↔ Dark mode** and check readability and yellow keyboard focus ring (`Tab` key).
- Sign in as **Donor**: post veg and non-veg food, edit an unclaimed post, cancel one, open Google Maps link.
- Sign in as **Pending NGO**: verify blocked screen shows User ID + Copy button.
- Sign in as **Admin**: approve the NGO, verify it disappears from pending count.
- Sign in as **Approved NGO**: claim food, verify WhatsApp/Call links appear, release claim and verify links disappear, re-claim and mark picked up.
- Check **History** tab and **Impact** tab (weekly SVG chart updates after pickup).
- Open DevTools → **Network → Offline**: verify the warning banner appears and stale donations are not shown as live.
- On Android Chrome / Desktop Chrome, check **Install app** prompt / PWA icon.

---

## Deployment (Ask / Run Manually When Ready)

FoodBridge deploys to **Firebase Hosting** and updates **Firestore rules** without Cloud Functions or billing:

```bash
firebase login
firebase deploy --only firestore:rules,hosting
```

> Do not commit private keys or service-account JSON files. The client `firebaseConfig` in `app.js` is intentionally public — **Firestore Security Rules** are what actually protect your data.

---

## Viva Questions & Simple Answers

**Q1. Why didn’t you use React, Node backend, or Cloud Functions?**  
FoodBridge is designed to run on the **Firebase free Spark plan** with no billing card. Vanilla HTML, CSS, and ES modules have zero build step, load fast on phones, and connect directly to Firebase Auth and Firestore.

**Q2. If `firebaseConfig` is visible in `app.js`, how is the app secure?**  
`firebaseConfig` only identifies the project — it is not a secret password. Real security is enforced on Google’s servers by `firestore.rules`, which check who is signed in (`request.auth`), their role, field types, lengths, and allowed state changes.

**Q3. How do you stop two NGOs from claiming the same food at the same time?**  
We use a **Firestore Transaction (`runTransaction`)**. It reads the donation document, checks `status == "available"` and `exp > now`, and updates it atomically. If two NGOs click Claim at the exact same millisecond, Firestore retries the second transaction, sees `status == "claimed"`, and rejects it.

**Q4. How are donor phone numbers kept private?**  
Phone numbers are stored in a separate `contacts/{id}` collection instead of inside `donations/{id}`. The rules allow `get` on `contacts/{id}` only if the requester is the donor OR the approved NGO whose `uid` equals `donations/{id}.claimedBy`. If the NGO releases the claim, `claimedBy` resets to `""`, so they immediately lose access.

**Q5. How do you prevent someone from making themselves an Admin or approving their own NGO?**  
There is no `"admin"` role allowed in `users/{uid}` (`role in ['donor', 'ngo']`). Admin privileges come only from a document in `admins/{uid}`, which rules completely block clients from writing (`no create/update/delete`). Admins are added manually in the Firebase Console. Likewise, only `isAdmin()` can write to `approvals/{uid}`.

**Q6. What prevents a user from changing their role from Donor to NGO later?**  
The `users/{uid}` rule allows `create` once and has **no `update` or `delete` permission**. So once a profile is created, the role is permanent.

**Q7. Why use `writeBatch` when posting food?**  
Posting food writes two documents: `donations/{id}` and `contacts/{id}`. A `writeBatch` makes them succeed or fail **together** (atomically), and the rules check `existsAfter(...)` so a donation can never exist without a valid contact record.

**Q8. How do you stop Cross-Site Scripting (XSS)?**  
Every piece of user-entered text (food name, address, donor/NGO name) passes through our `esc()` function before being put into HTML, converting `<`, `>`, `"`, `'`, and `&` into safe HTML entities.

**Q9. Why doesn’t the PWA show cached donations offline?**  
Old food posts can mislead NGOs into travelling for food that is already claimed or expired. Our service worker (`sw.js`) caches **only** static UI files (`index.html`, `style.css`, `app.js`, `i18n.js`, icons) and ignores Firestore/Auth traffic. `app.js` also uses `includeMetadataChanges: true` and checks `snap.metadata.fromCache` and `navigator.onLine` to hide stale data when offline.

**Q10. How does the weekly impact chart work without Chart.js?**  
It groups completed donations (`status === "picked"`) into the last 8 Monday-to-Sunday buckets using `pickedAt` (falling back to `created` for v1 docs) and generates a clean, accessible **SVG bar chart** directly in JavaScript.

**Q11. How do the English and Kannada translations work?**  
`i18n.js` stores key-value dictionaries for `en` and `kn`. HTML elements carry `data-i18n` attributes, and switching languages updates all UI text immediately, updates `<html lang>`, re-renders dynamic cards/charts, and saves the choice in `localStorage`.

**Q12. How do you validate food data so nobody sends garbage?**  
Validation happens **twice**: once in `app.js` for fast user feedback, and again in `firestore.rules` (which cannot be bypassed). Rules check exact allowed keys, string lengths (`food <= 80`, `addr <= 200`), integer meals (`1..1000`), `foodType in ['veg', 'non-veg']`, `cookedAt` within the past 72h and not in the future, and `exp` in the future within 72h.
