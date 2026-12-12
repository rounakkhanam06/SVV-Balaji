# SVV Balaji — Development Log

Chronological record of work on this project. **Append an entry at the end of every working
session** — newest at the top. Two developers work here with separate agent sessions; this log is
how each side learns what the other did.

**Entry format:**

```
## YYYY-MM-DD — Name
**Did:** what changed
**Contract changes:** any new/changed API route, DTO or enum (or "none")
**Other developer needs to know:** the one thing that affects them
**Next:** what you're picking up next
```

---

## 2026-10-03 — Raunak (via agent) — Broadcast rider dispatch (nearest riders at once, first accept wins)

**Did:** In-house delivery used to offer a task to one rider at a time (timeout, then the next). It now offers each
round to the best **N riders at once** (`DeliverySettings.broadcastSize`, default 3; 1 = old behaviour). The first to
accept gets it; the others' offers close as the new `TAKEN` status. A round ends when every rider in it has answered or
its timeout passes, then the next round goes out; after `maxOfferRounds` rounds the task waits for staff. Ranking is a
pure, unit-tested function (`src/delivery/dispatch/rider-ranking.ts`), and the dispatcher and the admin screens share
it, so staff see exactly the reasons the dispatcher used. A rider is offered work only if they are: ACTIVE, ONLINE, signed
in (live session), seen recently (`lastSeenAt` within `riderHeartbeatMinutes`; the app beats every 30 s, with or
without GPS), at the task's outlet, under their order limit (held tasks plus open offers < `maxActiveTasks`), under the
cash limit, on a vehicle that can carry the order weight, and within `maxPickupDistanceKm` (optional). Order: nearest in
0.5 km bands, then fewer orders in hand, then longest wait since their last assignment.
- **Atomic accept:** lock the task row, then the rider row; the offer must still be PENDING; capacity is rechecked under
  the rider lock; the task update is conditional on `riderId IS NULL`. Losers get 409 `OFFER_TAKEN`; a rider at their
  limit gets 409 `AT_CAPACITY`. Offer expiry in the sweep takes the same task lock. Riders who rejected or let an offer
  expire are not asked again; withdrawn (staff) and taken (someone faster) do not count against them.
- **Staff override kept and extended:** manual assign still works with auto-offer on, off or paused, and withdraws open
  offers. New per-task pause/resume (`POST /delivery/tasks/:id/auto-dispatch`); "Offer to riders again" also resumes.
- **Vehicle vs weight:** new `Product.packWeightKg` (Add/Edit Product -> Basics). Task weight = sum of quantity x pack
  weight, frozen on the task; if any item has no weight, no vehicle limit applies. Limits per vehicle type in Delivery
  Settings (`vehicleMaxKg`).
- **Notifications:** offers and assignments now also go to the rider's phone as an FCM push
  (`NotificationsService.pushToRiders`, best-effort; it used to be inbox + socket only). New socket event
  `task:assigned`.
- **Rider app:** a global pop-up for a new request plays `public/sounds/new-order.wav` on a loop until the rider accepts,
  rejects, closes it, it expires or another rider takes it ("Another rider accepted that order first"). A second pop-up,
  "Order assigned to you", rings once when they accept or the store assigns them. Browsers block sound until the first
  tap, so the first tap anywhere unlocks it. With the app in the background the phone's own notification sound plays
  (web push cannot pick a sound); the notification stays on screen and vibrates.
- **Admin:** the Delivery Board has a "Riders right now" panel (available / busy / not responding / offline per
  outlet). The task drawer has an auto-offer switch and a ranked list of the outlet's riders with the reason each is
  skipped, plus Assign per row; the Assign modal warns but does not block for a rider the dispatcher would skip. Delivery
  Settings has the new fields.
- **Race fixed:** the legacy order-screen "assign rider" to an outside driver could run alongside an app rider
  accepting the same task, and both "won". It now goes through `DispatchService.handOverToExternalDriver` under the task
  lock, and riders get `offer:closed` for the withdrawn offers.

**Verified:** new `e2e-broadcast-dispatch-flow.py` **68/68** on a fresh local throwaway DB: 3 riders accept at the
same instant x5 -> exactly one winner each time (winners varied), two 409 `OFFER_TAKEN`, offers ACCEPTED + 2 TAKEN; the
bicycle, the 8 km rider and the offline rider skipped with the right reasons; rejections keep the round open; timeout
moves to the next riders; pause withdraws offers and the sweep leaves the task; resume re-offers; an assignment the
dispatcher would skip still works; order limit; outside driver vs app accept (one wins). `e2e-rider-flow.py` 64/64 (now
pinned to `broadcastSize: 1` because it asserts the one-at-a-time order), `e2e-quick-delivery-flow.py` all pass. New
ranking unit tests (20) pass; full jest 715/717. `tsc` is clean for backend/admin/rider/customer/field; rider and admin
`vite build` OK. **Not click-tested in a browser; the sound/pop-up and FCM delivery to a real phone are untested**
(no Firebase service account here).

**Pre-existing failures, not from this work (checked against an untouched HEAD build):** `e2e-returns-flow.py` stops at
C1 (`ORDER_NOT_ELIGIBLE` - the courier order never reaches DELIVERED); `storefront-auth.service.spec.ts` "a pending
retailer cannot sign in" fails on assertion (`pending` undefined), not a timeout.

**Contract changes:**
- Migration `20261003120000_broadcast_dispatch` (additive): enum `DeliveryOfferStatus` + `TAKEN`; `products.packWeightKg`;
  `riders.lastSeenAt`; `delivery_tasks.autoDispatchPaused`, `.weightKg`; `delivery_settings.broadcastSize` (default 3),
  `.maxPickupDistanceKm`, `.riderHeartbeatMinutes` (default 30), `.vehicleMaxKg` (json, default `{}`).
- New routes: `GET /delivery/availability`, `GET /delivery/tasks/:id/candidates`, `POST /delivery/tasks/:id/auto-dispatch`
  `{ paused }`. `POST /delivery/tasks/:id/redispatch` now also clears a pause.
- `PATCH /delivery/settings` accepts `broadcastSize`, `maxPickupDistanceKm`, `riderHeartbeatMinutes`, `vehicleMaxKg`.
  Product create/update accepts `packWeightKg`.
- `POST /rider/offers/:id/accept` can return 409 `OFFER_TAKEN` / `AT_CAPACITY`. Rider socket: new `task:assigned`
  `{ taskId, by }`, `offer:closed` can carry `status: 'TAKEN'`, new client message `heartbeat`.
- Rider FCM data adds `kind` (`OFFER`, `TASK_ASSIGNED`, ...) and `taskId`.

**Other developer needs to know:**
- **Deploy:** `prisma migrate deploy` + `prisma generate` + API restart, then redeploy the rider app (new sound file
  and service worker) and admin. **The hosted Render DB was migrated on 2026-10-03** (`migrate status`: up to date);
  the API build/restart and app redeploys are still to do. **Behaviour changes on deploy:** existing installs get `broadcastSize = 3`; set it to 1
  in Delivery Settings to keep one-at-a-time.
- Riders are now skipped if their app has been silent for 30 min while ONLINE (the app closed without going offline).
  Tune with "Skip online riders not seen for".
- Products have no pack weight until someone enters it, so vehicle limits only bite once weights are filled in.
- Local dev: `prisma generate` hit a locked query-engine DLL (the running API). I renamed it to
  `node_modules/.prisma/client/query_engine-windows.dll.node.locked-*` and regenerated. Safe to delete once the old API is
  stopped. Throwaway DB `svv_broadcast_e2e` left on local Postgres; safe to drop.

**Next:** browser and phone click-through of the pop-up, sound and push; decide with the client whether 3 riders at a
time and 30 s or 120 s timeouts suit their outlets.

---

## 2026-10-02 (latest) — Raunak (via agent) — Retailer (B2B) orders routed zone-wise, like customers

**Did:** Retailer checkout used to skip zones entirely and always route to the central depot by Shiprocket, so a
retailer next to an outlet was quoted the courier "3-6 days" window. Now customers and retailers use the same routing:
Quick zone check -> nearest outlet within radius that can supply every item -> LOCAL (rider), otherwise depot ->
SHIPROCKET. Changes are in `checkout.service.ts` (zone `quickDecision` for both channels) and
`fulfillment-router.service.ts` (the outlet branch no longer excludes B2B). B2B pricing, MOQ, credit terms/limit and
B2B delivery fees are unchanged; Quick uses the zone's fee as for customers. A bulk quantity an outlet cannot cover still
falls through to the depot. No admin change was needed: the existing Pack & Deliver panel already follows the order's
route, so a LOCAL retailer order is FIFO-allocated at the outlet, scanned, auto-offered to the outlet's riders and closed
with the doorstep OTP, and stock/reservations/allocations sync exactly as for customers.

**Verified:** new `e2e-retailer-routing-flow.py` 21/21 (local -> LOCAL with minutes ETA, Quick offered and selectable,
bulk beyond outlet stock -> depot/courier, far -> courier, credit order at the outlet, held stock steers the next
order to the depot, FIFO across two outlet batches, reservations, rider + OTP delivery, outlet stock -20 with matching
STOCK_OUT rows, depot untouched, traceability). quick-delivery, rider and returns e2e pass; checkout/delivery unit tests
58/58. Not click-tested in a browser.

**Contract changes:** none in shape. Behaviour: B2B quotes can now return `method: LOCAL` and a `deliveryOptions.quick`
block. `e2e-checkout-flow.py` B2B assertion updated to expect LOCAL for a local address; the returns e2e retailer now
uses a far address to keep covering the courier + credit-note path.

**Other developer needs to know:** staff-placed B2B orders (source STAFF, Order form modal) are not routed - staff still
pick the warehouse - unchanged here. Retailer LOCAL orders now appear on the Delivery Board and go to riders.

**Next:** -

---

## 2026-10-02 — Raunak (via agent) — Returns & Exchanges (order-item level) + rupee Refund Wallet

**Did:** Built the return/exchange workflow end to end — backend, admin, customer/retailer storefront and rider app.
Customers (B2C) and retailers (B2B) have **separate queues, permissions and policies**.
- **New module `src/returns`** (`returns.logic.ts` pure, 17 tests). Requests are per **order item + quantity** (partial
  returns, several requests per line). Path comes from how the order was delivered, never chosen by the customer:
  `QUICK_DELIVERY` (LOCAL → in-house rider) or `SHIPROCKET` (courier).
  - Return: `REQUESTED → APPROVED → PICKUP_SCHEDULED → PICKED_UP → QC → REFUND_INITIATED → COMPLETED`
    (+ `REJECTED`, `PICKUP_FAILED`, `QC_FAILED`, `CANCELLED`).
  - Exchange: `… → QC → REPLACEMENT_PROCESSING → SHIPPED → DELIVERED → COMPLETED` (+ `DELIVERY_FAILED`).
    `QC` = received at the warehouse, inspection pending. A transition table refuses skipped steps; every move is a
    conditional update (`WHERE status = expected`), so concurrent staff actions get a 409, never a double move.
  - **Eligibility** from the order's actual `deliveredAt`; cancelled / not-delivered orders refused; per-channel
    return/exchange on-off, windows, non-returnable/non-exchangeable product + category lists; reasons (company-fault
    reasons waive fees, some require photos). Duplicates blocked by locking the `order_items` row while checking the
    remaining quantity, plus an `Idempotency-Key`.
  - **Money** frozen at request from what was actually paid (`lineTotal`, i.e. after coupon/coin discounts, incl. GST);
    optional return-shipping fee + restocking % on non-fault returns; redeemed coins pro-rated back on completion
    (never more than spent minus already returned). Loyalty points earned are reversed through the **existing**
    `OrderReturn` + `LoyaltyService.reverseForReturn` (OrderReturn gained `returnRequestId` so legacy staff returns and
    requests are never double counted).
  - **Refund methods:** Refund Wallet (instant), manual UPI / manual bank (UPI id / account + **reference required**),
    and for B2B credit bills a **credit note** — a `CreditReceipt` (method OTHER, ref = request no.) applied to the
    order through Receivables; excess goes to the wallet. An unpaid credit bill can only be refunded by credit note.
  - **Exchange:** replacement stock is reserved **atomically at approval** (`lockStockRows` + `availableByProduct` +
    FIFO batch pick into `ReturnReplacementAllocation`, bumping `reservedQuantity`), so the same unit cannot go to two
    exchanges or to an exchange and an order. Same product = no price difference; a different product is priced today
    vs what was paid. Dearer: customer pays (Refund Wallet and/or online gateway, or staff record/waive) **before** it
    ships. Cheaper: credited to the wallet on delivery (or not, per policy). Failed replacement → back in stock (still
    reserved) → re-send or **convert to refund**.
  - **Inventory:** QC splits returned packs into good (back to sellable stock) and damaged (new
    `FinishedGoodsStock.damagedQuantity`, never sellable), on the **same FG batches the line shipped** (`ReturnBatchLine`)
    — traceability back to the farmer still resolves. New ledger types `RETURN_INWARD` / `RETURN_DAMAGED`.
  - **Rider path:** new task kinds `RETURN_PICKUP` (customer → store; customer reads a pickup code) and
    `REPLACEMENT_DELIVERY` (store → customer; stock leaves at pickup; customer reads a delivery code). Same offers,
    pay rules and board as orders; tasks carry `returnRequestId` and `orderId = null`, so no order hook fires.
    Rider actions at `/rider/return-tasks/:id/*`; the order-delivery actions now refuse these kinds (409).
  - **Shiprocket path:** `ShippingProvider.createReturnShipment` (reverse pickup, `is_return: 1`); forward shipment for
    replacements. Courier status is stored separately in `ReturnShipment.externalStatus` + event log; our status
    only moves on recognised events. The single Shiprocket webhook routes non-order AWBs through a new
    `ShipmentWebhookRouter` (CommonModule) — no CheckoutModule ↔ ReturnsModule cycle. Lost-in-transit settles without receipt.
- **Rupee Refund Wallet** (`RefundWalletService`, `Customer.refundWalletBalance` + `RefundWalletTransaction` ledger,
  conditional debit so it never goes negative). **Spendable at checkout** (`useRefundWallet`): a payment, not a
  discount — invoice `total` unchanged, `Order.refundWalletPaidInr` recorded, gateway/COD collect only `amountDue`;
  fully covered orders are paid ONLINE; not combinable with CREDIT; cancelling the order gives it back.
- **Admin:** new menu group *Returns & Exchanges* — Customer Returns, Retailer Returns (same screen, separate data),
  Return & Exchange Settings (per-channel policy tabs + reasons). Stock Movements shows the two new types.
- **Customer app:** order detail shows per-item eligibility + "Return / Exchange"; request form (qty, reason,
  photos/videos, replacement picker with live stock, refund method + UPI/bank); *My returns* with Refund Wallet
  balance/history, request detail (codes, rider, courier tracking, cancel, pay difference); checkout wallet toggle.
- **Rider app:** task screen, OTP screen, fail screen and offer cards are kind-aware.

**Verified:** backend `tsc` clean; unit tests green (returns logic 17; sales/checkout/notifications/permissions suites
pass — one auth `beforeEach` 5 s timeout under load, passes alone). **New `e2e-returns-flow.py`: 79/79 pass** against a
real API + a throwaway local Postgres DB (all migrations applied fresh, then dropped): rider return with codes, QC
good/damaged on the shipped batch + trace to farmer, wallet refund → spent at checkout → returned on cancel, race of two
requests (one wins), race of two exchange approvals on the last 2 units (one reserves, other 409), difference paid
online, rider replacement delivery, Shiprocket return with separate courier status + UPI refund needing a reference,
pickup exception → rebook → cancel, Shiprocket exchange RTO → back in stock → convert to refund, retailer credit note
reducing the bill, QC reject. Existing `e2e-rider-flow.py` and `e2e-quick-delivery-flow.py` still pass. Admin,
customer, rider and field apps typecheck. **Not click-tested in a browser.** Shiprocket return API and Razorpay are
still unverified against live accounts (mock providers only, same as before).

**Contract changes:**
- Migration `20261002120000_returns_exchanges_refund_wallet` (additive only).
- New routes: `/storefront/returns/*`, `/returns/customers/*`, `/returns/retailers/*`, `/return-settings/*`,
  `/rider/return-tasks/:id/*`, `GET /storefront/wallet/refund`, `GET /wallet/customers/:id/refund-wallet`,
  `POST /wallet/customers/:id/refund-wallet/adjust`.
- Checkout: request `useRefundWallet`; quote `totals.refundWalletApplied`, `totals.amountDue`, `refundWallet`;
  storefront order `totals.refundWalletPaid`; `GET /storefront/wallet` adds `refundWalletBalance`.
- Rider task/offer payloads add `kind` and `returnRequest`; `/rider/tasks/:id/<step>` returns 409
  `USE_RETURN_TASK_ACTIONS` for return trips.
- Enums: `StockMovementType` + `RETURN_INWARD`, `RETURN_DAMAGED`; `DeliveryTaskKind` + `REPLACEMENT_DELIVERY`.
- Permission keys: `returns.b2c.view/manage`, `returns.b2b.view/manage`, `returns.qc`, `returns.refund`,
  `returnSettings.view/manage`, `refundWallet.adjust`. Order event type `RETURN_UPDATE` (customer push copy added).

**Other developer needs to know:**
- **Deploy:** `prisma migrate deploy` + `prisma generate` + API restart. Default reasons are seeded on first boot; the
  per-channel policy rows are created with defaults on first read (B2B defaults to credit-note refunds).
- `e2e-checkout-flow.py` has 2 **pre-existing** failures unrelated to this work: since `ad83f3c` (28 Sep) the delivery
  OTP is only shown while DISPATCHED, and an address with no pin can now route LOCAL — the script was never updated.
- Pre-existing race seen while testing: staff "assign rider" to an *external* driver can run alongside the dispatcher
  offering the same order to an app rider, leaving a stale PENDING offer that blocks that rider from new offers until
  it expires. Not changed here.
- Customer media uploads go to the new `return-media` Cloudinary folder.

**Next:** browser click-through of the three apps; Shiprocket sandbox run for reverse pickups once credentials exist.

---

## 2026-09-29 — Ujjawal — POS counters for company stores + Outlets saved in the database

**Did:** The POS pages (New Sale, POS Orders, POS Reports) and Outlets had full UIs on hard-coded arrays and
`localStorage`; they now run on the database. **Franchise module untouched** (client: future scope).
- **New module `src/pos`** (`pos.logic.ts` pure, 12 tests):
  - **Stores** (`PosOutlet`) are saved centrally, so they sync across devices. Registering a store also creates its own
    stock location, a warehouse of the new kind **`STORE`**. Checkout routing, riders and the QA auto-inward select
    `CENTRAL`/`OUTLET` explicitly, so a store never becomes a delivery node. Stock reaches a store through the existing
    Finished Goods transfer.
  - **Shifts:** a cashier opens a shift with opening cash, sells against it, and closes it by counting the drawer.
    Expected cash (opening + cash sales - cash refunds) and the discrepancy are frozen at close.
  - **Sales:** priced by the server from the B2C price list (terminal prices are rejected); the counter discount is
    spread before GST (same calculator as checkout); stock is taken FEFO from QA-released ACTIVE unexpired batches under
    the same row locks and online holds as checkout/allocation, so the counter and the website can never oversell each
    other. The exact batches are stored per line (`PosSaleAllocation`), with a `STOCK_OUT` ledger row per batch.
    Idempotent by `clientRequestId`. **A GST invoice is issued per sale** (place of supply = the store; B2B when the
    buyer's GSTIN validates).
  - **Refunds:** the whole bill is refunded; stock goes back to its batches (`STOCK_IN`), the invoice is cancelled, and
    cash comes out of the refunding cashier's open drawer. Refused for a B2B IRN older than 24h (needs a credit note).
  - **Reports:** over IST days - net sales (completed bills), refunds on the day the money went back, payment split,
    daily, top items, by store. Store screen figures (today's takings, counter open/closed, stock, low stock,
    valuation, last reconciliation) are all computed, never stored.
- **Invoices** can now bill a POS sale: `Invoice.orderId` and `customerId` are nullable, `posSaleId` added, with a
  DB CHECK that exactly one of order/sale is set. `issueForPosSale` + `onPosSale`; the sweep also covers POS sales.
  Numbering/saving is shared (`persist`). Fixed: the invoice list's branch filter and search were both `OR` keys in one
  object (search replaced branch scoping); now ANDed. The invoice date filter now uses IST days.
- **Admin:** all four pages rewritten on the API, keeping their layout. Removed the fake GSTIN `10AAACS8812F1Z9` and
  mock cashier/outlets from New Sale. The trace screen accepts `?batch=FG-…` (linked from sold batches). New shared
  `toIsoDay` for day filters: `toIsoDate` returns a full UTC timestamp, which day-based endpoints reject.

**Contract changes:**
- Migration `20260929120000_pos_outlets_sales`: enum value `WarehouseKind.STORE`; enums `PosShiftStatus`,
  `PosPaymentMode` (CASH/UPI/CARD), `PosSaleStatus`, `PosCustomerType`; tables `pos_outlets`, `pos_shifts`,
  `pos_sales`, `pos_sale_lines`, `pos_sale_allocations`; `invoices.posSaleId`, `orderId`/`customerId` nullable,
  CHECK `invoices_one_source_chk`.
- Routes: `GET/POST /pos/outlets`, `GET/PATCH/DELETE /pos/outlets/:id`, `PATCH /pos/outlets/:id/status`,
  `GET /pos/outlets/:id/catalogue`, `POST /pos/shifts`, `GET /pos/shifts/mine`, `GET /pos/shifts`,
  `POST /pos/shifts/:id/close`, `POST/GET /pos/sales`, `GET /pos/sales/:id`, `POST /pos/sales/:id/refund`,
  `GET /pos/reports`. Invoice list rows now also carry `posSale` and `buyer`; `order`/`customer` may be null.
- Permissions: `posOutlets.view` (BM, ST, WM), `posOutlets.manage` (BM), `pos.sell` (BM, ST), `pos.view` (BM, ST),
  `pos.refund` (BM), `pos.reconcile` (BM). The POS nav items used to use `orders.view` / `stock.view`.

**Other developer needs to know:**
- **Deploy:** `prisma migrate deploy && prisma generate`, API restart. Old localStorage outlets were mock data;
  nothing to migrate.
- **"Store credit" was removed from the counter** (CASH/UPI/CARD only): credit needs to tie into Receivables, which
  are order-based. Decide with the client before adding it back.
- A store in a different state from the company GSTIN will invoice IGST; legally that store needs its own state
  registration - raise with the client if they open stores outside the GSTIN state.
- `pages/finance/EarningsFinancePage.tsx` still has the fake GSTIN `10AAACS9981P1Z5` (not touched).

**Verified:** backend `tsc` clean; unit tests 677/678 in the full run - the one failure was `storefront-auth` timing
out under load, and it passes alone (36/36). New `e2e-pos-flow.py` passes against a live API on a throwaway DB,
including 3 concurrent sales racing for the last packs (exactly one wins, stock ends at 0). Stock ledger rows were
checked in SQL. Real headless-Chrome walkthrough of Outlets, the store drawer, open shift, a cash sale (UI estimate
= server total, GST invoice issued), POS Orders, the sale drawer, Reports and Invoices: no API errors, figures
reconcile across screens. Admin `tsc` 0 errors, `vite build` ok.
**Test DB left in place:** `svv_pos_e2e` (local Postgres), safe to drop.

**Next:** credit notes (POS refunds of old B2B IRNs, order returns), GSTR-1 export.

---

## 2026-09-29 — Ujjawal — Customer order lifecycle push notifications

**Did:**
- Connected committed `OrderEvent` rows to the customer notification inbox and Firebase Cloud Messaging. Customer
  alerts now cover placement, seller acceptance, packing, rider assignment, courier booking/updates, dispatch,
  out-for-delivery, rider arrival, delivery failure, return-to-store, re-attempt, delivery, cancellation and returns.
  Internal scan/OTP noise remains silent.
- Notifications deep-link to the real order tracking page. An inbox row is written before FCM, so signed-out/offline
  customers see it later; push delivery remains limited to devices with a live customer session.
- Delivery is idempotent per order-event and restart-safe: `AppNotification.orderEventId` prevents duplicate alerts,
  while `OrderEvent.customerNotificationHandledAt` plus a 30-second recovery sweep retries events missed during a
  process restart. Existing timeline rows are marked handled by the migration to avoid sending historical alerts.
- Customer foreground and service-worker notifications request the browser/OS default sound (`silent: false`), with
  background vibration where supported. Web Push cannot select or force an audio file; device settings remain final.
- Hardened customer FCM token persistence after tracing it end-to-end: the storefront now uses its own
  `svv.customer.pushToken` localStorage key (the old generic key collided with admin/field on the shared production
  origin), automatically retries a transient registration failure after 30 seconds, and the API transaction removes a
  superseded token for the same customer session when FCM rotates it. Sign-out still removes the local and database row.
- Extended `e2e-rider-flow.py` to assert the customer inbox through a successful rider trip, delivery failure and
  cancellation, plus a live token register/unregister round-trip (`removed: 1`) proving PostgreSQL persistence. Also
  corrected stale rider-name fixtures and made earnings checks coexist with configured default rules.

**Contract changes:** no new HTTP routes or DTO changes. Additive schema migrations
`20260929140000_customer_order_notifications` (`app_notifications.orderEventId`) and
`20260929143000_customer_notification_outbox` (`order_events.customerNotificationHandledAt` + retry index).

**Other developer needs to know:** deploy both migrations, generate Prisma Client and restart the API. Real system push
also requires one backend secret: `FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_SERVICE_ACCOUNT_PATH`. Neither is set
on this machine, so the live test verified the durable inbox/event bridge but not remote FCM delivery.

**Verified:** migrations applied to local Postgres (59/59); backend build; 51 suites / 678 tests; admin `tsc`; customer
26 tests, `tsc` + production build; full live rider/order API flow (`ALL PASSED`) including customer FCM database
round-trip and accepted/rider/failure/cancel customer notifications; `git diff --check`.

**Next:** configure/rotate the production Firebase service-account credential and verify one real Android/Chrome device;
iOS web push requires an installed Home Screen app on iOS 16.4+.

---

## 2026-09-29 — Ujjawal — GST tax invoicing (WS4.4) + two failing tests fixed

**Did:**
- **Tests green again: 604/604 → 645/645.** Two real failures on `main`: (1) `delivery/zones/zone.logic.ts` - an
  address with no map pin matched a quick-delivery zone by pincode even when the zone had a radius cap that could not
  be checked; the code now refuses it, as its own doc comment always said. (2) `fulfillment.service.spec.ts` was built
  with 3 constructor args after `DispatchService` became the 4th (spec drift, stubbed). Separately, anyone seeing ~20
  suites fail locally: run `npx prisma generate` and `npm install` - the generated client and three deps
  (`firebase-admin`, `socket.io`, `@nestjs/websockets`) were stale, not the code.
- **New module `src/invoices`** - GST tax invoices, issued automatically **at dispatch** (time of supply for goods):
  - `gst.logic.ts` (pure, 20 tests): GSTIN validation incl. mod-36 check digit, state codes, place of supply
    (delivery state -> customer state -> buyer GSTIN -> seller state *flagged as assumed*), CGST+SGST vs IGST split,
    FY series, invoice build from the order's **frozen** line figures (never re-priced), HSN summary, NIC e-invoice
    schema 1.1 payload + pre-submission checks.
  - The GST-inclusive delivery fee becomes a service line (SAC 996812, 18% by default, both settings); tax is carved
    *out* of it so the customer total never changes. Any gap to `order.total` is shown as round-off, never hidden.
  - Numbering `PREFIX/YYYY-NNNNNN` (e.g. `INV/2627-000001`), restarts each April, max 16 chars (Rule 46).
  - B2B = buyer has a valid GSTIN. **E-invoice (IRN) for B2B only**, never inside a request: issue marks it PENDING,
    a 5-minute sweep (also the retry queue, exponential backoff up to 6h) submits through `EInvoiceProvider`.
    Data problems (missing HSN, bad GSTIN) park it as FAILED with the reason until staff retry; an HSN added to the
    product later is picked up on retry. `EINVOICE_PROVIDER=mock|none` - **the real GSP adapter is one class in
    `einvoice-provider.ts` once A-11 names the vendor.**
  - Cancel with reason; an IRN only within 24h (after that: credit note - not built yet). Cancelled numbers are never
    reused; the order can then be invoiced again.
  - Automatic issue starts only from the moment GST Settings are first complete (`invoicingStartsAt`) - turning it on
    never mass-invoices old orders. Older dispatched orders: "Issue tax invoice" on the order.
  - `invoices.service.spec.ts` (20 tests): issue/idempotency/refusals, dispatch hook never throws, sweep, IRN success,
    HSN hold + retry, GSP outage backoff, permanent rejection, cancel windows, storefront isolation.
- **Admin:** new **Tax Invoices** (`/invoices`, CRM & Accounts) with filters, detail drawer, print, retry IRN, cancel;
  new **GST Settings** (`/settings/gst`); new **TAX INVOICE** tab on the order page. **Customer app:** "Download GST
  invoice" on the order page once dispatched. Printing is shared (`shared/utils/taxInvoicePrint.ts`), all values
  HTML-escaped, IRN QR rendered by the API as a data URL (no new frontend deps).
- **Removed fake tax-invoice output.** The admin "Bill"/"Print" buttons printed a "TAX INVOICE" with a hardcoded
  GSTIN `10AAACS9981P1Z5`, FSSAI `1042100000129`, number `INV-<order>` and invented fallbacks (Patna, +91 98765 43210,
  AWB EXP-9921). Those are now an honestly-labelled **Order Summary - not a tax invoice** (`utils/invoiceGenerator.ts`,
  both order preview modals, POS receipt). Nothing is removed from any screen.

**Contract changes (WS1.5 touched - Raunak's):**
- `SalesService` gains a 7th constructor dependency `InvoicesService`; `advanceCore` calls `invoices.onDispatched()`
  after a successful DISPATCHED transaction (best-effort, never throws). `SalesModule` imports `InvoicesModule`.
- Schema (migration `20260929100000_gst_invoicing`, additive): enums `InvoiceStatus`, `InvoiceSupplyType`,
  `EInvoiceStatus`; tables `gst_settings`, `invoices`, `invoice_lines`; back-relations on `User`, `Customer`, `Order`.
  **Applied later the same day to a fresh local Postgres 16 (Homebrew): all 56 migrations clean, zero drift, API boots
  and the invoice routes answer. Not yet applied to any shared/hosted DB (the Render DB is suspended).**
- New routes: `GET/PATCH /invoices/settings`, `GET /invoices` (page/limit, A-12 envelope), `GET /invoices/:id`,
  `GET /invoices/order/:orderId`, `POST /invoices/order/:orderId`, `POST /invoices/:id/einvoice/retry`,
  `POST /invoices/:id/cancel`; storefront `GET /storefront/orders/:orderNumber/invoice`.
- New permissions: `invoices.view` (BM, ST), `invoices.issue` (BM), `invoices.cancel` (SA only),
  `gstSettings.view` (BM), `gstSettings.manage` (SA only) - backfilled to configured roles by A-14's mechanism.
- New env `EINVOICE_PROVIDER` (in `.env.example`).

**Other developer needs to know:**
- **Deploy:** `prisma migrate deploy && prisma generate`, restart API, then Super Admin fills **GST Settings** (legal
  name, GSTIN, address, city, pincode). Until then no invoices are issued and both screens say so.
- **Products need `hsnCode`** for B2B e-invoicing; invoices print without it but the IRN is held. Worth a data pass.
- Still claimed to customers and not built: nothing here - "GST invoices" on the storefront is now true once settings
  are filled. `pages/finance/EarningsFinancePage.tsx` still shows the fake GSTIN `10AAACS9981P1Z5` (mock MIS page,
  not touched - yours).
- Client/CA to confirm: GST rate/SAC on the delivery fee (setting, default 18% / 996812); whether invoices for orders
  dispatched before go-live should be issued.

**Not verified:** against a live database or in a real browser session (no Docker/Postgres here). Verified: backend
`tsc` clean, 645/645 tests; admin + customer `tsc` (admin's 7 pre-existing errors in HomeSections/Outlets/
WarehouseForm unchanged) and `vite build`; customer vitest 25/25; printed B2B (IGST + IRN/QR) and B2C (CGST+SGST)
invoices rendered through the real print code and checked in headless Chrome.

**Next:** credit notes (returns + IRN-expired corrections), GSTR-1 export (B2B/B2CS/HSN tables), then the real GSP
adapter when A-11 lands.

---

## 2026-09-26 — Raunak — Delivery App test data cleanup script

**Did:** Created `prisma/clear-delivery-test-data.ts` and added `npm run delivery:clean` script to `svv-balaji-backend`. Wiped all transactional delivery tasks, rider profiles, rider sessions/otps/cash entries/earnings, test orders, and order allocations.
**Contract changes:** none
**Other developer needs to know:** All test delivery tasks and test riders in the DB are cleared. All delivery configuration (Delivery Zones, Delivery Settings, Earning Rules, Failure Reasons, Warehouses, Products, Super Admin account) are fully preserved. You can re-run `npm run delivery:clean` in `svv-balaji-backend` anytime to reset delivery test data.
**Next:** Manual end-to-end testing of delivery app flow.

---

## 2026-09-21 — Raunak — Storefront checkout & fulfilment lifecycle (end to end)

**Did:** The customer app's checkout/orders were mock and there was no storefront order API. Built the whole
lifecycle for B2C and B2B, on the SAME `Order` so admin, inventory, quality, traceability and loyalty stay one system.
- **Statuses:** reuse Super Admin's existing ones - PLACED (= ORDER_PLACED) -> CONFIRMED -> ALLOCATED -> PACKED ->
  DISPATCHED (= OUT_FOR_DELIVERY / shipped) -> DELIVERED / CANCELLED. No new enum; the customer app words them
  (`pages/orderStatus.ts`). `advance()` now refuses to skip the storefront controls (scan, rider, AWB, OTP).
- **Routing (server decides, customer never picks):** `Warehouse.kind` CENTRAL|OUTLET + lat/lng + radius. B2B -> central.
  B2C: nearest active outlet within its radius (haversine) that has stock for EVERY item -> LOCAL (rider); else central
  -> SHIPROCKET. No coordinates = never "local". ETA (prep + km x min/km, or day window) and fee come from
  `CheckoutSettings` (Super Admin: `/settings/checkout`).
- **Server-side money:** `/storefront/checkout/quote` has no price/tax/fee/method fields (forbidNonWhitelisted rejects
  them). Price lists, GST, coupon (`Coupon`, validated vs the SERVER subtotal), loyalty redemption (new; caps + FIFO lot
  drawdown so points never "expire twice") and fee are all recomputed; `expectedTotal` is compared only (409 PRICE_CHANGED).
  Order-level discount is spread pro-rata and GST is charged AFTER it; loyalty earning is now on the net amount.
- **Stock (no overselling):** `StockReservation` (HELD with 15-min TTL -> COMMITTED on order -> RELEASED when packing
  turns it into batch allocations). Availability = QA-released, unexpired, holdStatus ACTIVE batches only - **ON_HOLD /
  RECALLED excluded** - minus allocations minus active holds, checked under `SELECT ... FOR UPDATE` on the stock rows
  (id-ordered, deadlock-free). Expired holds stop counting by themselves (sweeper is tidy-up only). `allocate()` now
  subtracts other orders' holds, so packing can't steal paid stock. Loser of a local race is re-routed (next node/central).
- **Atomic order:** one transaction = order + items (SKU/name snapshots) + address snapshot (JSONB) + pricing snapshot +
  delivery OTP + reservation commit + coupon redemption + loyalty debit + payment ledger + event. Idempotent on the
  session (unique `checkoutSessionId`). Payment failure/abandon/TTL release everything. Paid-but-unfulfillable is
  flagged `REFUND REQUIRED` on the payment row (no automated refund yet).
- **Payments:** `PaymentGateway` seam. `mock` (dev; refuses NODE_ENV=production) and `razorpay` (plain HTTPS; HMAC
  signature + webhook verification). B2B: CREDIT with the existing credit-limit check, GSTIN + MOQ enforced; COD for B2C only.
- **Fulfilment pipeline** (`FulfillmentService`): start-packing (confirm + FIFO allocate) -> scan a batch label/QR (only an
  allocated batch accepted; last scan = PACKED) -> LOCAL: assign rider (= out for delivery) -> doorstep OTP (5 tries then
  423 lock) -> DELIVERED; SHIPROCKET: create shipment (AWB/courier/label/tracking, idempotent) -> Shiprocket webhook
  (token-authenticated) -> DELIVERED. Loyalty credits on DELIVERED via the existing hook. **Staff never receive
  `deliveryOtp`** (interceptor strips it from every staff order response); only the owning customer sees it.
- **Realtime:** Socket.io `/admin` (JWT + `orders.view`, Super Admin = all orders, others = own branch room):
  `orders:new` / `orders:updated` with order id, customer, channel, amount, method, node, timestamps. Web Push (VAPID)
  when a user has no live socket. `GET /orders-sync?since=` reconciles after a drop/close (unique by order id; serverTime
  taken before the query). Admin: `useLiveOrders` (in `AppLayout`) toasts + refreshes every orders view; header shows
  Live/Offline; "Enable order alerts" registers the service worker (`public/sw.js`).
- **Customer app:** real Addresses (with "use my location" pin), Checkout (server quote, coupon, points, payment,
  mock/Razorpay gateway), Orders, live Tracking (timeline, OTP, rider, AWB link). Cart offers are real server coupons.
- **Admin:** Orders table shows node + method + rider/courier (real data); drawer tab "Pack & Deliver"; Checkout &
  Delivery settings; Coupons (real, replaces the localStorage mock); Warehouse form gained role/coordinates/radius.
**Contract changes:** many - see Swagger. New: `/storefront/{addresses,checkout/*,coupons,orders}`, `/checkout-settings`,
`/coupons`, `/orders/:id/{start-packing,pick-plan,scan,assign-rider,ship,verify-otp}`, `/webhooks/{shiprocket,razorpay}`,
`/orders-sync`, `/notifications/push/*`, socket namespace `/admin`; Warehouse DTO fields; loyalty settings
`redemptionEnabled/maxRedemptionPercent/minRedeemPoints`. Migration `20260921130000_storefront_checkout`
(additive). New perms `checkoutSettings.*`, `coupons.*`. `main.ts` now `rawBody: true`.
**Deploy:** `npx prisma migrate deploy && npx prisma generate`, restart. Env: `PAYMENT_GATEWAY`, `SHIPPING_PROVIDER`,
`SHIPROCKET_WEBHOOK_TOKEN`, `VAPID_PUBLIC_KEY/PRIVATE_KEY/SUBJECT` (+ Razorpay/Shiprocket credentials). nginx must
forward `/socket.io` with websocket upgrade (dev proxy already does).
**Verified live** (API + Postgres): `svv-balaji-backend/e2e-checkout-flow.py` (102 checks, re-runnable, cleans up):
LOCAL vs SHIPROCKET routing, server maths (coupon + points + GST-after-discount), tamper rejection, forged payment
signature, idempotent confirm, atomic order snapshot, socket auth + live `orders:new`, FIFO allocation + wrong-batch
scan refused, rider/OTP (wrong OTP, lockout, plain-deliver blocked), Shiprocket AWB + webhook, payment failure /
abandon / TTL expiry releasing stock, **8 concurrent buyers on 5 units -> exactly 5 succeed and 5 allocations**,
frozen/recalled batches excluded (re-route to depot), cancel returns points+coupon, B2B MOQ/tier price/credit limit,
reconciliation after socket loss, permissions. Also recall + loyalty e2e re-run green, 498 unit tests, `tsc` and
production builds clean, and real Chrome screenshots of customer checkout/tracking and admin orders/drawer.
**NOT verified / NOT built (be honest with the client):** Razorpay and Shiprocket adapters follow the documented APIs but
have never been called (no credentials) - first sandbox run is onboarding. Web push delivery to a real browser was not
exercised (subscription/key endpoints were; sending needs a real subscription). Automated refunds (cancel of a PAID
online order, or REFUND_REQUIRED) are not implemented - the fact is recorded, money movement is manual. No geocoder:
coordinates come from the browser's "use my location"; an unpinned address ships by courier. Customer self-cancel and
rider mobile app are not built (staff console only). Full 2x2 concurrency across multiple API instances relies on
Postgres row locks (sound) but was tested against one instance.
**Reconciliation:** `e2e-reconcile.mjs` (read-only, from the DB) asserts 27 invariants across modules - production loss/yield, raw kg consumed <= received, stock >= 0 and reserved == live allocations, stock on hand == ledger (stock-ins - dispatches), reservations == order lines, order = lines = payment ledger, coupon usage == redemptions, every customer balance == ledger sum, earned points == line points == ledger, points only on delivered orders, scans/OTP/AWB present, dispatched allocations trace to a farmer. All hold; a deliberate 1-rupee corruption is caught three ways. `./e2e-all.sh` runs everything + this.
**Next:** Razorpay + Shiprocket sandbox onboarding (A-11), refund automation, customer cancel, geocoding provider.

## 2026-09-21 — Raunak — Loyalty rewards: percentage-based, configurable, real end to end

**Did:** Replaced the customer app's mock loyalty (client-side price-band points, tiers, wallet
redemption in localStorage) with a real server-side, Super Admin–configurable program. Crossed into
backend/schema/sales deliberately.
- **Design decisions (worth knowing):** loyalty *points are the existing coin ledger*
  (`CoinTransaction` / `Customer.coinBalance`) - one balance, shared with referral coins, told apart by
  ledger reason (`LOYALTY_EARN` / `LOYALTY_REVERSAL` / `LOYALTY_EXPIRY`). **1 point = Rs `pointValueInr`**
  (configurable; default 1). Points = floor(eligible base x percent / pointValue), integer-paise maths.
  Credit happens when an order is **DELIVERED**; nothing is earned at placement.
- **Settings (`LoyaltySettings`, single row, Super Admin only):** earn % per channel (B2C / B2B), point
  value, calculation base (excl./incl. GST; delivery charges are never part of it - they are not order
  lines), default eligibility, "discounted products earn" switch (a line is discounted when its price incl.
  GST is below product MRP), min item value, min order value, max reward per order (Rs), expiry months,
  program on/off. What was applied is frozen on each order's `LoyaltyOrderEarn` (+ per-line
  `LoyaltyOrderEarnLine`), so changing a rule never restates a past order.
- **Eligibility cascade:** product override (`Product.loyaltyEligibility`) -> category -> parent category
  -> program default. `INHERIT | ELIGIBLE | NOT_ELIGIBLE`. Resolved server-side; the admin product form
  shows the server's answer (`GET /loyalty/eligibility`), the frontend re-implements nothing.
- **Idempotent + retryable:** `LoyaltyOrderEarn` is unique on `orderId` (no double credit); the delivery
  hook is best-effort and an hourly sweep credits any delivered order whose hook failed - but only orders
  delivered after `earningStartsAt` (deploy), so history is never retro-paid. A paused program records a
  zero-point earn (`PROGRAM_OFF`) so it isn't retro-paid on re-enable. Every order records *why* it earned
  nothing (`skipReason` / per-line `ineligibleReason`).
- **Returns/reversal:** new `OrderReturn` + `POST /orders/:id/returns` (`orders.return`). Delivered orders
  only; cumulative qty can't exceed ordered. In the same transaction, points are reversed in proportion to
  quantity (a full return reverses exactly what remains - no stranded rounding point). Points that already
  expired aren't debited twice. Cancelled/undelivered orders never earned anything.
- **Expiry:** earned rows carry `expiresAt`/`remainingAmount`; hourly `expireDue()` (also on customer read)
  lapses live points once, never below a zero balance.
- **Customer app:** `LoyaltyProvider` now reads `GET /storefront/loyalty` (balance, rupee value, expiring
  soon, history, program rules in words); product page / cart / checkout hints come from
  `POST /storefront/loyalty/estimate` (same engine, priced via the pricing service) and say plainly when
  an item doesn't earn. **Removed:** tiers, price-band table, mock transactions, wallet redemption.
- **Admin:** `/settings/loyalty` (all controls + worked example), "Loyalty rewards" section on the product
  form, category modal field, order drawer tab "Rewards & Returns" (frozen earn breakdown, returns, ledger,
  Record return), new ledger labels in the coin drawer.
**Contract changes:** `GET/PATCH /loyalty/settings`, `GET /loyalty/eligibility`, `GET /loyalty/orders/:n`,
`POST /loyalty/housekeeping`, `GET /storefront/loyalty` (customer JWT), `POST /storefront/loyalty/estimate`
(public), `POST /orders/:id/returns`; `loyaltyEligibility` on product & category DTOs; new tables
`loyalty_settings`, `loyalty_order_earns`, `loyalty_order_earn_lines`, `order_returns`; enums
`LoyaltyEligibility`, `LoyaltyCalculationBase`; 3 new `CoinTransactionReason` values; `coin_transactions`
gained `expiresAt`/`remainingAmount`. Permissions `loyalty.view` (Branch Manager), `loyalty.manage`
(Super Admin only), `orders.return` (BM, ST) - granted to configured roles automatically by the A-14 fix.
**Deploy:** `npx prisma migrate deploy && npx prisma generate`, restart the API (migration
`20260921120000_loyalty_rewards`).
**Verified (live API + Postgres):** `svv-balaji-backend/e2e-loyalty-flow.py` (re-runnable, restores the
settings it changes, unpublishes its test products): configure -> eligibility (product/category/default) ->
estimate -> order -> dispatched = 0 points -> DELIVERED = credited -> customer balance/history -> partial,
ineligible, over-limit and full returns -> point value / percent / calc base / cap / minimums / discounted
rule / expiry / program-off -> permissions. Plus 471 backend unit tests (new: calculator, service ledger
invariants, returns in sales), `tsc` clean on all three apps, production builds, and real Chrome
screenshots of the customer loyalty page + product-page hints and the admin settings, product form and
order drawer, on real data.
**NOT done - and not a loyalty gap:** the customer app's *checkout/orders are still mock* (there is no
`POST /storefront/orders`; that needs address, payment (A-11/Razorpay) and warehouse decisions). So today
a customer order that earns points is one staff place and deliver in the admin panel; the moment a real
storefront order path exists, it earns points with no loyalty change. **Also:** points can be earned and
reversed but there is no redemption yet (needs a wallet/checkout discount).
**Next:** storefront order placement; then redemption.

## 2026-09-21 — Raunak — Trace Batch Provenance, end to end (public trace + recall/audit)

**Did:** Made the homepage "Trace Batch Provenance" widget fully real, and built the Super Admin / QA
half of the spec. Crossed into backend/schema deliberately (owner asked for a complete flow, not a
hand-off).
- **Public trace (closes audit M1):** new unguarded `GET /storefront/trace/:fgBatchNumber`
  (`src/storefront/storefront-trace.*`). Explicit-`select` projection: region-level origin, grower
  *count*, averaged lab moisture/purity/foreign matter, QC ticks, milling dates. Never farmer
  name/code/GPS/phone/bank/rates (spec asserts it). Unknown or not-QA-released -> 404. Customer
  `TracePage` rewritten; also accepts `?batch=`. Placeholder page deleted.
- **Schema (migration `20260921100000_batch_hold_recall`):** `FinishedGoodsBatch.holdStatus`
  (`ACTIVE|ON_HOLD|RECALLED`) + `holdReason`/`holdChangedAt`; new append-only `batch_hold_events`.
  Kept separate from `qaReleased` (passed inspection != allowed to sell).
- **Recall module (`src/recall`):** `GET /recall/forward?code=FG-…|RM-…` (every order/customer,
  stock, shipped vs allocated), `GET /recall/backward/:fg` (machine/line/operator, milling loss %,
  raw lots, weighing slip, farmer/supplier payout, FIFO check, hold history),
  `POST /recall/hold` (freeze/recall/release, all-or-nothing, reason mandatory, RECALLED is final).
- **Enforcement (touches WS1.5 sales/packaging/quality/products — all additive filters):** allocation
  only draws `holdStatus=ACTIVE`; dispatch refuses if any allocated batch was frozen/recalled since;
  stock-in and QA release refuse held/recalled batches; storefront availability and inventory stock
  summary exclude non-ACTIVE. Public trace shows ON_HOLD as "under review" and RECALLED as a
  do-not-consume notice only.
- **A-14 FIXED PROPERLY (not worked around):** new table `permission_key_state` records every
  permission key already reconciled against role grants. On boot `PermissionsService.backfillNewPermissions()`
  grants each *new* key to configured roles whose registry defaults include it, then records it.
  A recorded key is never re-granted, so a deliberate revocation survives restarts; removing a role
  from a key's `defaultRoles` never revokes anything. Migration `20260921110000_permission_key_state`
  pre-records all 135 existing keys so the first boot doesn't undo anyone's revocations. Adding a
  permission is now: add it to `registry.ts` + `@RequirePermission`, deploy. Nothing by hand.
  (`20260921101000_recall_permissions` was the hand-grant workaround; superseded, left in place
  because it is already applied.) Proven live: deleted a key's state + grants, restarted, it was
  re-granted to BM+QA while a revoked sibling key stayed revoked.
- **Re-allocation:** `POST /orders/:id/reallocate` (`orders.allocate`) releases reservations on
  frozen/recalled batches for ALLOCATED/PACKED orders and re-picks the same quantities from ACTIVE
  stock FEFO; shortfall is returned, not hidden; released rows are kept (A-13 audit). Forward-trace
  shipments now carry `orderId`; the admin Recall screen has a per-order Re-allocate button.
- **Bug found by looking at real data, fixed:** the public trace read the RAW_MATERIAL / IN_PROCESS QC
  ticks off the finished batch's own inspections, so they were always ticked off. Now: every raw lot
  needs a PASS, and the production run needs an IN_PROCESS PASS.
- **Admin:** `/recall` screen (forward/backward tabs, freeze/recall/release modal, re-allocate), shared
  `api/recall.ts` + `hooks/useRecall.ts`; staff `/trace` shows sale status; staff trace response gained
  `finishedBatch.holdStatus`.
**Contract changes:** new `GET /storefront/trace/:n`, `GET /recall/forward`, `GET /recall/backward/:n`,
`POST /recall/hold`, `POST /orders/:id/reallocate`; new enum `BatchHoldStatus`; new tables
`batch_hold_events`, `permission_key_state`; `holdStatus` on `GET /trace/:n` `finishedBatch`.
**Deploy:** `npx prisma migrate deploy && npx prisma generate`, restart the API. On Windows `generate`
fails with EPERM if a node process still holds `query_engine-windows.dll.node` (stop the API first).
**Verified (live, against the running API + Postgres):** `svv-balaji-backend/e2e-recall-flow.py`
(stdlib Python, re-runnable, 54 checks): farmer approval -> RM batch -> production (machine/line) ->
IN_PROCESS + FG QA -> two FG batches -> release -> stock in -> FEFO order dispatched + one packed
order -> forward/backward/FIFO -> freeze (dispatch refused, new allocations skip it, QR = "under
review") -> re-allocate -> dispatch from healthy stock -> release -> recall (QR = do-not-consume, no
data or internal reason leaked; recall can't be released, QA-released or stocked in) -> audit history
-> storefront `inStock` follows the hold -> LOGISTICS user gets 403 on recall, public QR stays open.
Also: 433 backend unit tests, `tsc` clean on all three apps, and real Chrome screenshots of the
customer trace page (verified / under review / recalled / not found) and the authenticated admin
Recall screen (forward + backward) on real data.
**Known limits:** FIFO check compares to shelf stock *now*, not a replay of the dispatch day (stated
in the UI). Gluten/protein and a "pesticide residue free" seal aren't in the schema, so the public
page shows only what is measured. Freezing does not auto-release existing reservations (dispatch is
blocked and Re-allocate fixes them). A recalled batch's remaining shelf stock is shown but not
written off - use the existing warehouse adjust flow. `smoke-test.sh` predates the farmer
registration-completeness gate and the new Add Product DTO and fails from step 4 on; it is unrelated
to this work, and `e2e-recall-flow.py` supersedes it for the sales half.

## 2026-09-19 — Raunak — Dynamic Add/Edit Product, real catalogue on the storefront

**Did:** The storefront's product pages, listings and homepage shelves read hardcoded arrays in
`svv-balaji-customer/src/mock/homeMockData.ts`, and Super Admin's Add Product page saved prices and
variants to local component state. Both are now real, end to end.
- **Schema (2 migrations, `20260919090000_product_detail_content`, `…093000_product_merchandising_flags`):**
  `Product` gained brand/packLabel/mrp/badge/hsnCode/rating/reviewCount/highlights/manufacturer/
  countryOfOrigin/shelfLife/disclaimer/returnPolicy/warranty, B2C limits (min/maxOrderQuantity), B2B
  (moqB2B/maxOrderQuantityB2B/packBoxSize/bulkAvailable), retailer panel (gstInvoiceAvailable/
  businessSupportContact/deliveryTerms), `isTopPick`/`isDailyStaple` shelf flags. New tables:
  `product_variants`, `product_specifications`, `product_faqs`, `product_offers`.
- **Backend:** `ProductsService` create/update now take nested `variants`, `specifications`, `faqs`,
  `offers` and a `pricing` block, in one transaction. Present list = authoritative; omitted = untouched.
  `GET /products/:id` returns live `pricing`; `GET /products` returns `b2cPrice`/`b2bPrice`/`_count.variants`.
- **Storefront API:** `GET /storefront/catalogue/products` gained `categorySlug` (a parent slug now includes its
  subcategories), `topPick`, `dailyStaple`, `limit`. `/products/:idOrSlug` returns every PDP section incl.
  variants with their own tier ladders, `priceTiers`, order limits, `unitPriceInclGst`.
- **Admin:** `AddEditProductPage` rebuilt as 7 dynamic tabs (basic/category→subcategory, pricing + B2B tier
  editor, media/SEO, info/specs, offers/FAQs, inventory, pack sizes) with live preview.
  `ProductListsPage` now real: removed 8 placeholder rows (`MOCK_PRODUCTS`) and the "Adjust stock" modal
  that only wrote local state. `/add-product` and `/products/edit/:id` now permission-guarded.
- **Customer:** `ProductsPage` filters by the selected category/subcategory; `ProductDetailPage`,
  `HomePage` shelves and `CategoriesPage` strips read the API. No mock fallback (would resurrect deleted
  products). Shelves hide when empty.
- **Migration:** `seedDefaultProducts()` in `prisma/seed.ts` moved the 6 mock products (+ the 5kg atta
  variant) into real rows, idempotent per SKU. Slugs = the old mock ids, so old links/carts still resolve.

**Contract changes:** `PriceList.variantId` (nullable) added; `PricingService.resolve()` now filters
`variantId: params.variantId ?? null` — **null is a value, not a wildcard**, so product-level order lines
never see variant rates (Ujjawal's WS1.6; tests added). New `PricingService.syncLadder()`. `CreateProductDto`
gained the fields above; `ProductsController.create/update` now pass the actor id. `PriceComparison` gained
per-rule `id` and `variants[]`. `ProductsModule` imports `PricingModule`.

**Other developer needs to know:**
1. **`PriceList.unitPrice` is GST-EXCLUSIVE** (SalesService adds tax on top). The storefront displays
   inclusive prices, so it derives them (`inclusiveOf`) — never store a shopper-facing inclusive figure as
   `unitPrice` or checkout double-charges GST. I hit this myself in the first seed and fixed it.
2. Run `npx prisma migrate deploy` then `npm run prisma:seed`.
3. **Variant stock is not tracked**: `FinishedGoodsBatch` has only `productId`, so pack sizes share the
   product's availability. Real per-pack stock needs `variantId` on FG batches (packaging, WS1.x).
4. **Cart lines key on `productId` = variant id for a variant pack.** Order placement must map that back to
   (productId, variantId) before calling `PricingService.resolve`.
5. Deleting a variant cascades its price rules; fine today (no order references variants), would fail on an
   `OrderItem` FK once variant orders exist.
6. Migrated products are `allowBackorder: true` because no FG stock exists yet (else all read "out of stock").

**Known data caveats (seed):** two 5kg-variant B2B tiers are ₹0.01 off the old page (208.01 / 187.01) —
2-decimal storage at 5% GST can't hit those whole rupees. Invented SKUs for 4 products that had none
(BJ-ALO-500G, SC-SPR-95OZ, TB-CHP-125OZ, CF-COF-48FLOZ). HSN `1101 00 00` set only on atta (the old page
showed it on every product). Santa Cruz and Califia left uncategorised (no fitting category). Ratings
4.8/1240 and 4.5/320 are the old demo numbers, staff-entered, **not from real reviews** — clear before go-live.
Old copy "100% Farm Milled" (on every product) and the "up to N% OFF" wholesale teaser were dropped.
Bug fixed in passing: "Add 10 pcs" put 1 unit in the cart.

**Follow-up 2026-09-19 (B2B tier totals):** a product can now enter its B2B tiers as the TOTAL for each
quantity (`Product.b2bTiersAreTotals`, migration `20260919120000_b2b_tier_totals`, `PriceList.tierTotal`).
`PriceList.unitPrice` still holds the per-pack, GST-exclusive figure the engine bills (2750 for 5 packs is
stored as 550 with `tierTotal` 2750), so `SalesService` is unchanged. `PriceTierDto` takes `unitPrice` OR
`totalPrice`. Storefront tiers now carry `tierTotal` and a server-computed `discountPercent`, measured like
for like: GST-inclusive MRP vs the per-pack price INCLUDING GST (699 vs 577.50 = 17.38%). Applied to
DES-PREM (Premium Whole Spices Combo). Cart fix: `ProductDetailPage` now always adds via `cart.add`
(which refreshes the price) instead of `setQuantity`, so an existing line no longer keeps a stale price;
retailer cart lines are labelled unit "pack" rather than embedding the quantity. **Cart tier pricing:**
retailer lines carry their tier ladder (`CartLine.priceTiers`, GST-inclusive) and the cart re-prices the
WHOLE line from its final quantity on every add, stepper change and on load (`cart/cartLines.ts`), so
6+6 packs is 12 x 550.20, and 12->8 goes back to 551.25. Cart, header and checkout all read
`displayUnitPrice x quantity`, so they cannot disagree. First tests in the customer app: `npm test`
(vitest, `cart/cartLines.test.ts`, 17 cases incl. 4->5, 6->8, 7->8, 11->12).

**Not verified:** B2B (retailer) view rendered only via the API, not in a browser; the admin form was
typechecked but not clicked through (customer PDP/listing were screenshotted). Buy Again is still mock order
history joined to live product data. 399 backend tests pass (was 375).

**Next:** click-through of the admin form end to end; wire order placement to real product/variant ids.

---

## 2026-09-18 (later still) — Raunak

**Did:** Closed a gap in the Loss & Yield Tracking work below: the by-product fields
(`byProductQuantity`/`byProductName` on cleaning, plus `byProductRevenue` on production) existed
in the schema and DTOs but had no capture UI anywhere — Yield Tracking would have always shown them
blank. Added the input fields to the two existing phase forms instead of the tracking page itself,
per the client's clarification that Loss & Yield Tracking must stay read-only and pull from the
actual phase-wise records, not be a second place to re-enter the same numbers:
- `CleaningGradingPage.tsx` — "By-product recovered" quantity/name fields in the cleaning &
  grading form, plus a table column.
- `ProductionBatchesPage.tsx` (complete-run modal) — by-product quantity/name/revenue fields, plus
  a table column; `ProductionBatchDetailDrawer.tsx` shows all three too.
- `shared/api/types.ts` — added the missing fields to `CleaningGradingRecord`,
  `CreateCleaningGradingInput`, and `ProductionBatch`; added a `CompleteProductionInput` type.
- `shared/api/production.ts` / `shared/hooks/useProduction.ts` — `complete()` and
  `useCompleteProduction` now take the full input object instead of just `actualQuantity`.

**Contract changes:** none new — this only wires the frontend up to fields the backend DTOs
(`CreateCleaningGradingDto`, `CompleteProductionDto`) already accepted.

**Other developer needs to know:** `PATCH /production-batches/:id/complete` now gets called with
`{ actualQuantity, byProductQuantity?, byProductName?, byProductRevenue? }` instead of a bare
number — already supported server-side, no backend change needed.

**Next:** none pending on this feature.

---

## 2026-09-18 (even later) — Raunak

**Did:** Loss & Yield Tracking, built on top of the existing Cleaning & Grading / Production /
Finished Goods phases — no new processing phase, additive only. Read-only aggregation walking the
traceability chain each phase already records (RawMaterialBatch → CleaningGradingRecord,
ProductionConsumption → ProductionBatch, ProductionBatch → FinishedGoodsBatch): stage-wise loss
quantity/%, chain totals (input, loss, by-product, final output, overall yield %), an alert when
total loss exceeds the 4-8% normal band (>8% → `HIGH`), a supplier/farmer quality signal extending
the existing `FarmerPerformanceService` pattern (average loss % pooled across cleaning wastage +
the production runs a farmer's batches fed, highest first), and a machine health signal (each
machine's historical average loss %, flagging a run at >1.5x that average as a maintenance
candidate).

New admin screen at `/yield-tracking` (Super Admin → Supply Chain → Processing section, after
Finished Goods): a chain list with expandable stage-wise rows, alert badges, and two summary
panels (farmer/supplier quality flags, machine health flags). AntD table conventions match
`ProductionBatchesPage`; the one shared change is `DataTable` (`shared/components/DataTable.tsx`)
now accepts an optional `expandable` prop, passed straight through to antd's `Table` — backward
compatible, nothing else uses it yet.

**Contract changes (Ujjawal, please read):**
- **New Prisma migration** `20260918160000_add_byproduct_yield_tracking_fields`, applied to the
  live dev DB (`npx prisma migrate deploy`, not `migrate dev` — this environment is non-interactive,
  so I generated the SQL via `prisma migrate diff` against the live DB and hand-placed it in
  `prisma/migrations/`; verify it lines up if you also run `migrate dev` locally, there should be
  no drift). Adds, purely additive, nothing existing renamed or reinterpreted:
  - `CleaningGradingRecord.byProductQuantity` (Decimal?), `.byProductName` (String?) — material
    recovered during cleaning with resale value (bran/choker/husk), distinct from `wastageQuantity`
    which stays pure loss.
  - `ProductionBatch.byProductQuantity` (Decimal?), `.byProductName` (String?),
    `.byProductRevenue` (Decimal?) — same idea at the production stage (e.g. oil cake). Revenue is
    just a recorded figure, not a new sales workflow.
  - Wired into `CreateCleaningGradingDto` (already passed through via the existing `{...dto}`
    spread in `recordCleaningGrading`) and `CompleteProductionDto` → `completeProduction()`.
- **New module** `src/yield-tracking/` (service + controller + DTO), registered in `app.module.ts`
  after `PackagingModule`. New routes, all `GET`, all behind the new permission
  `supplyChain.yieldView` (frontend constant `SUPPLY_CHAIN_YIELD_VIEW`, granted by default to
  Branch Manager / Production Manager / QA Manager — adjust from Roles & Permissions if that's
  wrong):
  - `GET /api/v1/supply-chain/yield` — paginated list, filters `productId`/`branchId`/`from`/`to`.
  - `GET /api/v1/supply-chain/yield/chain?productionBatchId=` or `?fgBatchNumber=` — single chain
    detail, reuses the trace-resolution idea from `GET /trace/:fgBatchNumber` but stays a
    loss/yield view, not the public trace.
  - `GET /api/v1/supply-chain/yield/farmer-quality` — per-farmer average loss %, worst first.
  - `GET /api/v1/supply-chain/yield/machine-health` — per-machine historical average loss % and
    flagged runs.
- **Permission registry**: new group `yieldTracking` in `src/auth/permissions/registry.ts`, one
  key `supplyChain.yieldView`. Mirrored in `shared/auth/permissions.ts` as
  `SUPPLY_CHAIN_YIELD_VIEW`.
- **`shared/api/types.ts`**: new `YieldChain`/`YieldStageBreakdown`/`FarmerYieldQuality`/
  `MachineYieldHealth`/etc. interfaces. New file `shared/api/yieldTracking.ts` (API client) and
  `shared/hooks/useYieldTracking.ts` (React Query hooks) — kept as their own per-domain files
  rather than folded into `production.ts`/`useProduction.ts`, matching how `banners.ts` sits apart
  from `production.ts`.

**Test:** `src/yield-tracking/yield-tracking.service.spec.ts` — 4 tests: stage-wise loss %/chain
totals arithmetic across a 3-stage fixture, the >8% HIGH alert firing, a within-band chain staying
`NORMAL`, and the traceability chain resolving identically whether entered by `productionBatchId`
or `fgBatchNumber` (per CLAUDE.md's traceability-test rule). Full backend suite: 375 passing (was
371), all green. `tsc --noEmit` and `npm run build` clean in both `svv-balaji-backend` and
`svv-balaji-admin`.

**Other developer needs to know:** I had to kill three locally-running `nest start`/`dist/main`
node processes to get `prisma generate` past an `EPERM` file lock on the query engine DLL — if
you're running a dev server locally when you pull this, expect the same and just restart it
after `npm install`/`prisma generate`. Also: `farmerQuality()` and `machineHealth()` do a full
table scan over `RawMaterialBatch`/`ProductionBatch` with no caching — fine at current data volume,
worth an index/materialized view if the farmer or run count grows a lot before this gets revisited.

**Next:** nothing blocking. Possible follow-up (not asked for, not built): wiring
`byProductRevenue` into an actual by-product sales record if the client wants that tracked
end-to-end rather than as a single figure.

---

## 2026-09-18 (latest) — Raunak

**Did:** Same pattern a third time, for the homepage's "Today's Schemes & Offers" tiles
(`Buy 10 Get 1 Free`, `₹300 Off`) — previously hardcoded `MockScheme[]` in `homeMockData.ts`, no
backend, no admin screen. One deliberate difference from banners/categories this time, per explicit
ask: **no mock fallback when the list is empty** — unpublishing (or deleting) every scheme is how
Super Admin hides the whole section, and the customer app renders nothing rather than falling back
to placeholder content. `displayOrder` is the "which row" control asked for.

**Schema** (migration `20260918150000_schemes`, applied): new `Scheme` model — `tag`, `title`,
`subtitle`, `ctaText`/`ctaLink`, six color fields (`backgroundColor`/`textColor`/`badgeColor`/
`badgeTextColor`/`buttonColor`/`buttonTextColor` - simplified from the mock's 7 down to 6 by
dropping the near-duplicate `subtitleFg`), `targetAudience` (reuses the existing `BannerAudience`
enum rather than declaring a new one), `displayOrder`, `isActive`.

**Backend** (`src/schemes/schemes.module.ts`, same single-file shape as banners/categories): staff
CRUD at `/schemes` (`schemes.view/create/edit/delete`, new permission group, granted to BM/ST by
hand - same A-14 gap, same fix, fourth time now) plus unguarded `GET /storefront/schemes?audience=`.

**Seed:** `seedDefaultSchemes()` — the same 2 schemes that were hardcoded, as real rows, same
idempotent-on-count pattern as the other three seed functions now in this file.

**Frontend:** `shared/api/schemes.ts` + `shared/hooks/useSchemes.ts`, same shape as banners' (admin
CRUD + `storefrontSchemesApi` taking the caller's axios instance). New admin screen
`/schemes` (`SchemesPage.tsx`) — table, a live 3-up preview card, and a form drawer with an
antd `ColorPicker`-backed `ColorField` for the six color inputs; the preview card doubles as
visible proof of the "hide the whole section" behavior (shows an amber alert instead of the grid
when zero schemes are live). `HomePage.tsx`'s schemes section now reads `useStorefrontSchemes` and
the whole `<section>` is conditional on `schemes.length > 0` - no fallback branch. `homeMockData.ts`
itself was not touched; `schemes` is simply no longer imported into `HomePage.tsx`.

**Verified:** `tsc --noEmit` clean on backend/admin/customer. Full backend suite still 371/371. Live
curl pass: deactivated every scheme via the admin API, confirmed `/storefront/schemes` returned
`[]`, reactivated, confirmed both came back. Vite transform-checked the new/edited files. Visual
click-through still not done here (no headless browser available).

**Other developer needs to know:** Nothing outside `schemes`/`homeMockData.ts`'s import list
touched. Reused `BannerAudience` rather than adding a fourth near-identical enum - if that enum
ever needs a value specific to one of banners/schemes/categories and not the others, it should be
split apart then, not before.

**Next:** Admin's scheme color fields are six separate pickers; if that turns out to be too fiddly
in practice, worth revisiting with fewer, derived colors instead (e.g. auto-contrast text from one
background pick).

---

## 2026-09-18 (even later) — Raunak

**Did:** Same treatment as the banner work, applied to categories/subcategories. The customer app's
category rail (`HomePage.tsx`), `/categories` page, `DesktopHeader`'s mega-menu, and
`ProductsPage.tsx`'s category routing all imported one hardcoded `categories` array from
`src/mock/homeMockData.ts` — Admin's existing Manage Category screens (`MainCategoriesPage`,
`SubCategoriesPage`) had nothing to do with what a shopper actually saw. Wired them together.

**Backend** (`categories.module.ts`): new `CategoriesService.listPublicTree()` + unguarded
`GET /storefront/categories` (`StorefrontCategoriesController`) — active categories only, nested
two levels deep (parent → children), same unguarded-read pattern as storefront banners/catalogue.
No schema change: `Category` already had `slug`, `imageUrl`, `parentId`/`children` and `isActive`,
built for exactly this.

**Seed:** `seedDefaultCategories()` in `prisma/seed.ts` (idempotent on count) — the same 4
categories/12 subcategories that were hardcoded, created as real rows, **with slugs identical to
the old mock ids** (`atta-flour`, `namkeen`, `chakki-atta`, ...) specifically so every existing
`/products/:categorySlug` link keeps resolving once the frontend switched over. Ran it against the
dev DB; confirmed via curl the slugs match exactly.

**Frontend:** `shared/api/categories.ts` gained `storefrontCategoriesApi.tree(client)`,
`shared/hooks/useCategories.ts` gained `useStorefrontCategoryTree(client?)` — both follow the same
"caller passes its own axios instance" shape as the banner equivalents. New
`svv-balaji-customer/src/hooks/useCategoryTree.ts` is the adapter: calls the real endpoint, maps it
into the exact `MockCategory` shape the mock array always had (so every existing consumer needed
zero prop-shape changes), and **falls back to the untouched mock `categories` array** when zero
categories are published — same fallback pattern as banners, and per the client's explicit
instruction, `homeMockData.ts` was not touched or deleted. `HomePage.tsx`, `CategoriesPage.tsx`,
`ProductsPage.tsx` and `DesktopHeader.tsx` now call `useCategoryTree()` inside the component instead
of importing the static array.

**Verified:** `tsc --noEmit` clean on backend + customer. Full backend suite still 371/371. Live curl
confirmed `/storefront/categories` returns the seeded tree with slugs matching the old mock ids
exactly. Vite transform-checked all five edited/added files (200 on direct fetch). Visual
click-through still not done — no headless browser available here.

**Other developer needs to know:** Nothing outside `categories`/customer-app touched. Admin's
existing `MainCategoriesPage`/`SubCategoriesPage` (already built, already CRUD against
`/categories`) now double as the CMS for what the customer app shows — no admin-side change was
needed, they were just disconnected from the storefront until this session.

**Next:** Category `color` (the icon-tile background swatch) isn't an admin-editable field — the
frontend adapter assigns it from a fixed palette by position instead, since `Category` has no such
column. Fine for now; would need a schema field if Super Admin ever wants to control it directly.

---

## 2026-09-18 (later) — Raunak

**Did:** Three follow-ups on the same session's banner work, all from client/user feedback on the
first pass.

1. **Direct image upload.** The banner form's image field was a plain URL text input. Added
   `banners` to `UPLOAD_FOLDERS` (`storage.service.ts`) and the shared `UploadFolder` type, and
   swapped the admin form's `Input` for the existing `FileUploadField` — same component
   `CategoryFormModal` already uses for `Category.imageUrl`, so this is the established pattern,
   not a new one. On mobile it's "Take a photo" / "Choose an existing file" (gallery); on desktop a
   drag-and-drop zone. No manual URL entry anymore, matching how Category's single-image field
   already works.
2. **Categories page banner is now a carousel, not one banner.** `CategoriesPage.tsx` only ever
   rendered `publishedBanners[0]` — if Super Admin published three CATEGORIES_PAGE banners, two
   were invisible. Now renders all of them in an antd `Carousel` (desktop: full card in the right
   panel; mobile: a compact version above "Trending" on the default tab), same shape as the
   homepage hero.
3. **Seeded the old hardcoded banners as real, editable rows.** Before this, the fallback content
   baked into `HomePage.tsx`/`CategoriesPage.tsx` (used only when zero banners are published) was
   invisible to Super Admin — nothing to click on in `/banners` to change it. Added
   `seedDefaultBanners()` to `prisma/seed.ts` (idempotent on count, same pattern as
   `seedDefaultBranch`) and ran it once against the dev database: the same 2 homepage + 1 categories
   banners that used to be hardcoded now exist as ordinary rows, editable/deletable from the admin
   screen like any banner created from scratch.

**Contract changes:** `UploadFolder` gained `'banners'` (backend and `shared/api/uploads.ts`). No
new routes.

**Verified:** `tsc --noEmit` clean on all three apps. Re-ran the seed against the live dev DB and
confirmed via curl that all three seeded rows resolve correctly on `/storefront/banners` for both
placements. Upload path not exercised end-to-end (would need an actual file picked in a browser —
still no headless browser available here); it is the same `FileUploadField`/`/uploads/:folder`
path every other image field in this app already uses, so risk is low, but worth a manual click
before calling it done.

**Other developer needs to know:** Nothing outside `banners`/`uploads`/the two customer pages
touched.

**Next:** Same as before — `ProductsPage.tsx` doesn't read `PRODUCTS_PAGE` banners yet even though
the admin form offers that placement.

---

## 2026-09-18 — Raunak

**Did:** Made the customer storefront's homepage hero (and the Categories page top banner) real.
`BannersPage.tsx` (admin) existed but was 100% `localStorage` — no backend, and the customer app's
hero carousel was hardcoded JSX reading nothing from it. Built the missing backend slice and wired
both ends to it.

**Schema** (migration `20260918120000_storefront_banners`, applied): new `Banner` model — title,
badge text, description, image URL, primary/secondary CTA text+link, background/text color,
`targetAudience` (ALL/B2C/B2B), `placement` (HOMEPAGE/CATEGORIES_PAGE/PRODUCTS_PAGE),
`displayOrder`, `isActive`. No backfill needed — nothing referenced banner data before this.

**Backend** (`src/banners/banners.module.ts`, single-file like `categories.module.ts`): staff CRUD
at `/banners` (`banners.view/create/edit/delete`, same publish-don't-delete pattern as Category/
Product) plus a second, deliberately unguarded controller at `/storefront/banners` — same reasoning
as `StorefrontCatalogueController`: this is read before a shopper signs in, and only ever returns
what staff have published (`isActive: true`, matching `placement`, and `targetAudience` either ALL
or the caller's own channel).

**New permission group `banners`** (`banners.view/create/edit/delete`, defaults BM view+manage, ST
view) — **hit the same A-14 seeding gap again** (new permission keys don't auto-grant to
already-configured roles). Granted to BM/ST by hand via a one-off script against `RolePermission`,
same as every previous instance of this gap. Super Admin is unaffected either way (bypasses the
permission check entirely), so this only matters once someone wants a non-Super-Admin role managing
banners.

**Frontend:**
- `shared/api/banners.ts` + `shared/hooks/useBanners.ts` — `bannersApi` (admin CRUD, mirrors
  `categoriesApi`) and `storefrontBannersApi` (public). The storefront half takes the caller's own
  axios instance (defaults to the staff panel's `@shared/api/client`) because the customer app runs
  a separate client bound to its own OTP refresh flow — passing the wrong one would silently route
  through staff-session refresh logic on a 401 that can never actually happen here (the endpoint is
  unguarded), but would still be wrong to leave coupled that way.
- `svv-balaji-admin/src/pages/banners/BannersPage.tsx` rewritten off `useBanners`/mutations instead
  of `localStorage`; same UI (table, live preview, drawer form) unchanged. Permission checks moved
  off borrowed `PRODUCT_*` keys onto the new `BANNER_*` ones; nav's `viewKey` likewise.
- `svv-balaji-customer`: `HomePage.tsx`'s desktop + mobile hero carousels and `CategoriesPage.tsx`'s
  top banner now call `useStorefrontBanners(placement, audience, storefrontApi)` — `audience` is
  B2B for a signed-in retailer, B2C otherwise. Each keeps a small hardcoded fallback (the previous
  hardcoded copy) shown only while zero banners are published for that slot/audience, so the
  homepage is never blank on a fresh environment before Super Admin adds anything.

**Verified:** `tsc --noEmit` clean on backend/admin/customer. Backend dev server restarted (had to
stop and restart it myself — the Prisma query-engine `.dll` was locked by the running `nest --watch`
process, which is why `prisma generate` needs the dev server down first) and confirmed all new
routes mapped. Live curl pass: created a banner via `/banners` as Super Admin, confirmed it appeared
on `/storefront/banners?placement=HOMEPAGE&audience=B2C`, confirmed unpublishing removed it from
that list immediately, confirmed delete. Admin/customer Vite dev servers confirmed transforming the
edited files without error (200 on direct fetch). **Visual rendering not verified** — no headless
browser available in this environment; screenshot/click-through still worth doing before calling
this client-demo-ready.

**Other developer needs to know:** New backend module + one new permission group + one migration,
all additive — nothing in `SalesModule`, `StorefrontCatalogueModule` or anything WS1.x touched.

**Next:** Same banner slot pattern (`useStorefrontBanners`) is ready to reuse for
`PRODUCTS_PAGE` placement if/when that page gets a top banner too — the admin form already offers
it, only `ProductsPage.tsx` doesn't read it yet.

---

## 2026-09-17 (latest) — Raunak

**Did:** Referral Management — the Super Admin reporting screen the client asked for on top of the
last two sessions' referral program: who referred whom, whether it qualified, what each side
earned, a full per-customer coin ledger, and manual refund/reversal/adjustment.

**Schema** (migration `20260917180000_referral_ledger_detail`, applied - purely additive, no
backfill needed): `CoinTransaction` gained `orderId` (the order whose CONFIRMED/DELIVERED
transition paid a FIRST_ORDER/FIRST_DELIVERY reward - null for the other two triggers, which have
no order), `note` (required at the API layer for `MANUAL_ADJUSTMENT`, optional elsewhere), and
`performedById` (which staff member made a manual adjustment - null for system-generated rewards).
New enum value `CoinTransactionReason.MANUAL_ADJUSTMENT`.

**Backend (`ReferralService`, extended again):**

- `onOrderConfirmed`/`onOrderDelivered` now thread the qualifying `orderId` through to the reward
  transactions they create, so "which order qualified this referral" is answered by the ledger
  itself rather than needing to be reconstructed.
- `listReferrals(prisma, filters)` - one row per `Referral`, `search` matching either the referrer
  or referee by name/phone/referral code/customer code (a Super Admin doesn't know in advance which
  side they're looking for), plus status (qualified/pending), channel and date-range filters. New
  `GET /referrals`.
- `getCoinLedger(prisma, customerId)` - a customer's complete coin history, both roles (rewards
  earned referring people, the one reward earned by being referred) plus every manual adjustment,
  newest first, with balance/totalEarned/totalAdjusted summary stats. New
  `GET /referrals/ledger/:customerId`.
- `adjustBalance(prisma, customerId, {amount, note}, performedById)` - the one write path for a
  refund, reversal or correction. `amount` carries the sign (positive credits, negative claws
  back); refused if it would take the balance below zero, if it's zero, or without a reason. New
  `POST /referrals/ledger/:customerId/adjust`, its own permission (`referrals.adjust`, separate
  from `referrals.view` - reporting and correcting are different levels of access).
- New permission group `referrals` (`referrals.view`, `referrals.adjust`) - **hit the same A-14
  seeding gap a fourth and fifth time; granted to BM/ST by hand again.** Looked seriously at fixing
  the root cause this time rather than deferring it again: it turns out the current behaviour
  (a role's grants freeze once a Super Admin has ever touched them, so a new permission never
  auto-expands what a configured role can do) is correct on purpose, not a bug - the real gap is
  that nothing surfaces "N new permissions exist that this role hasn't been asked about" on the
  Roles & Permissions screen. That's a real feature, not a quick fix, so it's staying as A-14 with
  this reasoning attached rather than getting rushed in sideways here.
- **31 new/updated tests** in `common/referral.service.spec.ts` (was 371 project-wide, still 371 -
  this session only added tests, no new call sites in Sales or Storefront needed changing) covering
  `listReferrals` (shape, qualified/pending filter, search matching either side, search by code, no
  match), `getCoinLedger` (balance/totals/ordering, unknown customer), and `adjustBalance` (credit,
  debit, negative-balance refusal, zero-amount refusal, blank-reason refusal, unknown customer).

**Frontend:** New screen `/referrals` (permission `referrals.view`) - a filterable, searchable
table (status, channel, date range, free-text search across both parties) with each name opening a
`CoinLedgerDrawer`: balance/earned/adjusted stats, the full transaction table (reason, signed
amount, related referral, qualifying order, note and who performed a manual one), and - gated
behind `referrals.adjust` - the correction form itself.

**Worth flagging, not something I did:** `CustomersPage.tsx`, `CustomerAccountReviewDrawer.tsx` and
`navigation.tsx` changed significantly on disk mid-session (new pages: Complaints, Outlets,
B2BOrders, Banners, ProductLists, Main/SubCategories, a `Customer360Drawer`) - presumably your other
session's work landing concurrently. `CustomersPage.tsx` now reads from a `MOCK_CUSTOMERS` array
rather than only `useCustomers()`, which is worth a look before anyone treats what it shows as
live data. Left it alone rather than reconciling it - not part of this task and risky to touch
without knowing what's mid-flight there.

**Next:** nothing referral-specific queued. A-14 (permission seeding) is worth actually fixing now
that it's been hit five times - see the reasoning above for what the real fix looks like.

---

## 2026-09-17 (even later) — Raunak

**Did:** Referral & Reward Settings — the admin screen the client asked for, wired to real coin
crediting on top of last session's refer-a-friend relationships. **Touches `SalesModule`
(WS1.5, Ujjawal's) — flagging per the cross-workstream rule.**

**Schema** (migration `20260917140000_referral_rewards`, applied - purely additive, no backfill
needed unlike `referral_program`): `ReferralSettings` (singleton, lazily created on first read -
100/50 coins, `REGISTRATION` trigger, active, by default), `CoinTransaction` (the ledger -
`Customer.coinBalance` is a denormalised total, never written to outside
`ReferralService.creditReward`, same invariant this project already holds for warehouse stock and
`StockMovement`), `Referral.rewardedAt` (null until paid, blocks a second payout), new enums
`ReferralRewardTrigger` and `CoinTransactionReason`.

**Backend (`ReferralService`, extended, not a new service):**

- `getSettings`/`updateSettings` - the settings CRUD behind the new `GET/PATCH /referral-settings`
  (`src/referral-settings/`, permissions `referralSettings.view`/`.manage` - **hit the same A-14
  seeding gap as `customerAccounts`/`categories` before it; granted to BM/ST by hand again, still
  no migration-based fix**).
- Four named triggers, two real moments to hang them on - worth understanding before touching this
  again: **REGISTRATION and ACCOUNT_VERIFICATION both credit at the instant a `Referral` row is
  created** (`onAccountVerified`, called from `attachConsumerCustomerRecord` for B2C and
  `approveAccount` for B2B). There is no later, more-verified moment in this system for either
  channel to hang a separate trigger on - a B2C consumer's OTP verification *is* their account
  creation, and a B2B applicant's phone is verified at *registration submission*, in the same write
  as the rest of the form, well before there's a Customer/wallet to credit. Building a fake second
  trigger point with nothing behind it seemed worse than sharing the one that's real. **FIRST_ORDER
  and FIRST_DELIVERY are genuinely distinct** - `onOrderConfirmed`/`onOrderDelivered`, called from
  `SalesService.confirm()` and the `DELIVERED` branch of `advance()`.
- `validate()` now also checks `settings.isActive` - the program's on/off switch blocks new
  referral relationships from being *created* at all while off, not just new rewards from being
  paid on old ones.
- **Every trigger call site is best-effort, deliberately outside whatever transaction created the
  thing that fired it** - wrapped in try/catch, logged as a warning on failure. A bug in coin
  crediting must never be able to undo a signup, a B2B approval, or an order confirmation. This is
  why `onAccountVerified`/`onOrderConfirmed`/`onOrderDelivered` are typed against the real
  `PrismaService` rather than `Prisma.TransactionClient` like the rest of `ReferralService` - each
  wraps its own 5-write payout (two balances, two ledger rows, one `rewardedAt` stamp) in its own
  transaction, and Prisma cannot nest one transaction inside another.
- **Found a real bug while wiring this, same shape as last session's**: the very first draft
  credited a B2C signup's reward *inside* the same code path as `attachConsumerCustomerRecord`
  before I'd separated it out - fixed before it shipped, but worth restating the lesson since it's
  now the second time: reward/bonus logic must never share a transaction with the business-critical
  write it's reacting to.
- **357 backend tests** (was 343): full unit coverage on `getSettings`/`updateSettings` and the
  `isActive` gate in `common/referral.service.spec.ts`; integration coverage for both order triggers
  in `sales.service.spec.ts` (first-confirm credits, second order doesn't, wrong trigger doesn't,
  program-off doesn't, a crediting failure never blocks the transition) and for both
  registration/verification paths in `storefront-auth.service.spec.ts`.

**Frontend:** New admin screen `/settings/referrals` (permission-gated, `Can`-wrapped Save,
disabled inputs for view-only) - exactly the four sections asked for: reward amounts in coins,
trigger radio group, active switch, save. `CustomersPage` gained a Coins column so the loop is
visible without a database console.

**Other developer needs to know (Ujjawal):** `SalesService.confirm()` and `.advance()` now call
into `ReferralService` after their own writes complete - both calls are try/catch-wrapped and
cannot fail your order flow, but you'll see a `[SalesService] Referral reward check failed...`
warning in the log if something's wrong on that side; it is never your bug to chase. If you add
another order-lifecycle transition later, this is the pattern to extend, not a new one to invent.

**Next:** nothing referral-specific queued. The coin balance is visible in admin only - no
customer-facing "you have N coins" surface yet (ProfilePage still shows the referral *code*, not
the *balance* - see 17 Sep's earlier entry). Raise as a decision if the client wants it spent on
anything; right now it can only ever go up.

---

## 2026-09-17 (later) — Raunak

**Did:** Built the refer-a-friend program end to end: every customer gets a unique auto-generated
code, a new signup can enter someone else's to create a tracked referral relationship, and the
admin Customers screen shows both. Full validation per the client-style spec this was built
against — unique/no-duplicate codes, code must belong to a real active customer, self-referral
rejected (by phone and by email), and explicitly **no** IP or device fraud checks (families on a
shared connection are not abuse).

**Schema** (migration `20260917090000_referral_program`, applied): `Customer.referralCode` -
`String @unique`, NOT NULL. Added nullable, backfilled from each existing row's own id
(`customers` was not empty - 1 live row - so this needed a real backfill, unlike the two
catalogue migrations from 16 Sep), then locked down. New `Referral` model - `referrerId`,
`refereeId` (`@unique` - one referral relationship per customer, enforced by the database, not
just application logic), `code` (the code as entered, kept even if the referrer's own code is
later regenerated). `CustomerAccount.referralCode` (nullable) holds a B2B applicant's code between
registration and approval, since that channel's Customer row doesn't exist until staff approve it.

**Backend:**

- New `src/common/referral.service.ts` (`ReferralService`, global via `CommonModule` - same
  pattern as `SequenceService`, for the same reason: no single owning module).
  `generateCode(tx, seedName)` derives a code from the name plus a random 4-digit suffix
  (`RAUNAK4821`, not sequential - a sequence would make every code after it guessable) and retries
  on collision. `validate(tx, code, {phone, email})` is every rule in one place: exists, referrer
  `ACTIVE`, and not the applicant's own code by phone or (when both sides have one) email -
  nothing about IP or device. `createRelationship` writes the `Referral` row, called only once a
  `refereeId` Customer actually exists.
- `CustomersService.create` (staff "Register a customer") now generates a code for every new
  customer, any channel - so a staff-created customer can refer people too.
- `StorefrontAuthService`: B2C (`attachConsumerCustomerRecord`, reached from a first OTP verify)
  validates a referral code *before* creating anything and creates the `Referral` row atomically
  with the `Customer`. B2B (`registerRetailer` / `approveAccount`) validates the code immediately
  at submission (fail fast, applicant can fix a typo) and **re-validates at approval time**,
  creating the relationship there - because that's the actual "successful registration" for a
  channel with a review gate, and because a code that stops resolving between submission and
  approval (referrer went inactive) must not block the retailer's own legitimate approval. That
  path logs a warning and skips the referral rather than failing.
- **Found and fixed a real bug while writing tests for this**: the first draft validated the B2C
  referral code *inside* `attachConsumerCustomerRecord`'s transaction, but the `CustomerAccount`
  row is created just *before* that call, outside any transaction, already marked `ACTIVE`. A bad
  code would roll back the `Customer` creation but leave that `ACTIVE`, `customerId: null` account
  behind - and because the retry path only re-attempts attachment for `PENDING_VERIFICATION`
  accounts, that number would be permanently stuck signed-in-but-customerless. Fixed by validating
  before the `CustomerAccount` row is created at all, so a bad code leaves nothing behind. Worth
  the reminder: a multi-step signup where only the last step is transactional can still leave a
  half-created identity if an earlier step already committed.
- New `GET /storefront/auth/referral/check?code&phone` - public, live feedback on a code before
  submitting (exists, active, whose it is), creates nothing. Not wired into a debounced "as you
  type" UI yet - the two forms validate at submission instead, where the same rules produce a
  clear error either way.
- `/storefront/auth/me` and the session response now carry the signed-in account's own
  `referralCode` (via a small `Customer` lookup added to `sessionFor`, since the account object
  callers pass in doesn't have that relation loaded) - the whole point of generating one is that
  the person can see and share it immediately.
- `CustomersService.findAll`/`findOne` now include `referredAs.referrer` (who referred this
  customer, if anyone) for the admin screen.
- **128 → 343 backend tests** (15 new: `referral.service.spec.ts` unit tests for every validation
  rule, plus integration tests in `storefront-auth.service.spec.ts` covering the B2C/B2B happy
  paths, the self-referral rejection, the "invalid code fails the whole sign-in rather than
  silently dropping it" behavior, and the approval-time best-effort skip).

**Frontend:**

- **Admin** (`svv-balaji-admin`): Customers screen gained a Referral column - the customer's own
  code (copyable) plus "Referred by X" when applicable. `CustomerAccountReviewDrawer` (the B2B
  approval queue) shows the code an applicant entered at signup and, once approved, their own new
  code.
- **Storefront** (`svv-balaji-customer`): `LoginPage`'s OTP step gained an optional referral code
  field for a brand-new consumer only (existing accounts ignore it - the backend does too).
  `RegisterPage` gained the same for retailers, sent with the final submit. Both prefill from a
  `?ref=CODE` query param, so a shared link (`/login?ref=RAUNAK4821`,
  `/retailers/register?ref=RAUNAK4821`) carries the code in - opening the link is not itself
  treated as a successful referral, per the spec this was built against; only a completed
  registration creates the relationship. `ProfilePage` gained a "Refer & Earn" / "Refer a Store
  Partner" item that copies the signed-in user's own link to the clipboard.

**Other developer needs to know:** `Customer.referralCode` is now a required field on create -
if `SalesService` or anything else in your WS4.x work constructs a `Customer` directly (rather
than through `CustomersService`/`StorefrontAuthService`), it needs a code too; reuse
`ReferralService.generateCode` rather than inventing another generator. No reward or incentive is
wired to a successful referral yet (no wallet, points or discount - those subsystems don't exist
on the storefront side yet either) - this session only builds the relationship and its validation,
not what a referral is worth.

**Next:** nothing referral-specific queued. If the client wants an incentive (wallet credit,
discount) attached to a successful referral, that's new scope once wallet/loyalty have a real
backend - flag it as a decision rather than guessing an amount.

---

## 2026-09-17 — Raunak

**Did:** Wired the customer storefront (`svv-balaji-customer`) to the real `/storefront/auth/*`
API the backend already had (built 16 Sep, but the frontend still made zero HTTP calls — see
`svv_balaji_project_shape` gap). Login, retailer registration and session restore are now real.

- **New `svv-balaji-customer/src/api/`** (`client.ts`, `tokenStore.ts`, `storefrontAuth.ts`,
  `types.ts`) — its own axios instance and refresh-token store, deliberately separate from
  `@shared/api/client`. That client is the **staff** one (`/auth/login`, `/auth/refresh`, staff
  JWT secret); a customer has no `User` row and no password, so it could never have authenticated
  anyone. `VITE_TOKEN_KEY` (`svv.customer.refreshToken`) already existed in `.env` for exactly this
  and was unused until now.
- **Found and fixed a wiring bug while doing this:** `main.tsx` wrapped the whole app in
  `@shared/auth/AuthProvider` (the staff provider) and `RequireAccount.tsx` gated checkout/orders
  on `@shared/auth/useAuth()` — i.e. the three account-gated screens were checking a staff session
  that this app has no way to create, not the customer one. Removed `AuthProvider` from `main.tsx`;
  `RequireAccount` now reads `useCustomerAuth()`.
- **`CustomerAuthContext`** rewritten: `login`/`registerPartner` (sync, fake, hardcoded OTP `1234`)
  replaced with `requestOtp`/`verifyOtp`/`registerRetailer` (async, call the real API) plus boot-time
  session restore (refresh-token-in-storage → `/storefront/auth/refresh` → `/storefront/auth/me`,
  same pattern as the staff `AuthProvider`). Interface kept backward-compatible
  (`role`/`customerProfile`/`retailerProfile`/`switchRole`/`isLoggedIn`) so `HomePage`,
  `ProfilePage`, `DesktopHeader`, `ProductDetailPage` and `LoyaltyProvider` needed no changes —
  they still read demo numbers (wallet, credit limit, orders) as fallback, since wallet/loyalty/
  orders have no backend yet; only name/phone/email/GSTIN are now real. `switchRole` (the "preview
  as Customer/Retailer" demo toggle on a few screens) is unchanged — front-end-only, never touches
  the server.
- **`LoginPage`**: real 10-digit phone + 6-digit OTP validation (was 4-digit, matching neither the
  backend's `OTP_LENGTH=6` nor anything real). A retailer-tab login on an unregistered number is
  now redirected to `/retailers/register` instead of silently self-provisioning as a B2C consumer —
  that's what `POST /storefront/auth/otp/verify` would otherwise do to any unknown phone, retailer
  tab or not. Handles the `pending` response (a retailer who registered but isn't approved yet)
  with the server's own message. Shows the mock-mode `devCode` inline instead of a hardcoded
  "1234" hint, since there's no SMS vendor yet (A-11-shaped gap, mirrored on the storefront).
- **`RegisterPage`**: rebuilt to match `RegisterRetailerDto` field-for-field — dropped `fssai` and
  the trade-license upload (backend accepts neither, and silently discarding entered data is worse
  than not asking), added `district` (backend has it, form didn't). Added the OTP step the backend
  actually requires: `register-retailer` consumes an OTP challenge itself, so step 1 now sends one
  and collects the code, carried through to the final submit rather than verified separately —
  calling `/otp/verify` here would self-provision the number as B2C and consume the code before
  registration could use it. **Success screen no longer claims instant approval + welcome wallet
  credit** — it never was instant (the backend creates `PENDING_APPROVAL`, no session), the old
  copy was simply wrong. Now says what actually happens: submitted, staff review the GSTIN, sign in
  once approved.
- Admin side (`/b2b-accounts`, `CustomerAccountsPage`) was already built and wired to
  `GET/PATCH /storefront/accounts` in an earlier 16 Sep session (uncommitted) — confirmed the route,
  nav entry (`permission: 'CUSTOMER_ACCOUNT_VIEW'` → `customerAccounts.view`) and hooks all resolve
  correctly end to end. No changes needed there; a retailer registered through the fixed
  `RegisterPage` now shows up in that queue for real, and approving it there is what lets them sign
  in on the storefront.

**Contract changes:** none — `/storefront/auth/*` already existed. This session is the frontend
catching up to it.

**Other developer needs to know:** if you're testing end-to-end — register a retailer on
`/retailers/register`, approve it from the admin panel's B2B Companies screen, then sign in on
`/retailers/login`. `CUSTOMER_OTP_MODE=mock` (the `.env.example` default) returns the code in the
API response and in the UI as "Dev OTP: ######"; nothing is auto-filled. Wallet balance, credit
limit, order counts etc. shown on `ProfilePage`/`DesktopHeader` are still demo fallback numbers for
every account, real or not — those subsystems (wallet, loyalty, orders) have no backend yet, only
identity does.

**Next:** wire order placement (`ProductDetailPage`/`CartPage`/`CheckoutPage`) against
`SalesModule` once there's appetite for it — that's the next real chunk of "connect the storefront"
and is a bigger job than auth was. Cart/wallet/loyalty stay mock until then.

---

## 2026-09-16 (even later) — Raunak

**Did:** First slice of the "customer side module" the user spec'd out (dashboard, catalog,
pricing, taxonomy, inventory, B2C+B2B orders, CRM, promotions, invoicing, analytics - about ten
subsystems). Agreed to build Catalog + Inventory first and explicitly skip Invoicing & Payments
(overlaps Ujjawal's WS4.4/4.5). This session: **Category & Taxonomy Manager**, **Product editor
enhancements**, and an **Inventory** screen.

**Schema** (migration `20260916140000_catalog_taxonomy_inventory`, applied - `products` table was
empty, zero migration risk):

- New `Category` model - two-level self-relation (`parentId`), unique `slug`, `imageUrl`,
  `displayOrder`, `isActive`. Deliberately not "add a hierarchy later" - the free-text
  `Product.category` string it replaces had no uniqueness and no way to render a collection page,
  so it was a straight replacement (`categoryId` FK), not a dual-write. Only 3 call sites
  referenced the old field (`recipes.service.ts`'s `category` is a *different*, unrelated Recipe
  field - checked before touching anything).
- `Product` gained `slug` (unique, auto-derived from name, collision-suffixed `-2`/`-3`/...),
  `metaTitle`, `metaDescription`, and three inventory fields: `reorderPoint`, `safetyStock`,
  `allowBackorder` - product-level, not per-warehouse (nothing asks for per-warehouse thresholds
  yet; the catalogue asks "should this be flagged low" as one number).
- Two new upload folders (`products`, `categories` in `UPLOAD_FOLDERS`) - no other uploads-module
  change needed, per its own design (`src/uploads/README` intent: a new class + one line).

**Backend:**

- New `src/categories/categories.module.ts` (single-file, matching `products.module.ts`'s
  convention) - full CRUD, `assertDeletable` guard (refuses delete with children or products
  assigned, same 409 pattern as every other master), and three hierarchy rules with dedicated
  tests: a category can't be its own parent, can't complete a 2-cycle with its child, and a
  missing parent 404s rather than silently creating an orphan. 10/10 new tests.
- `ProductsService` gained the same slug auto-generation, plus
  `GET /products/stock-summary` - every active product's QA-released sellable quantity aggregated
  across all warehouses (same aggregation shape as `StorefrontCatalogueService.availability()`),
  against `reorderPoint`/`safetyStock`, computing `OK`/`LOW`/`CRITICAL`.
- `StorefrontCatalogueService`'s category filter moved from a free-text `category` query param to
  `categorySlug`, matching the new relation.
- New permission group `categories.{view,create,edit,delete}` (registry defaults: view → BM/ST/
  PROD, the rest → BM). **Same seeding gap as `customerAccounts` earlier today - BM/ST/PROD
  already had a `role_permission_state` row from 16 Aug, so a brand-new key doesn't backfill on
  boot. Granted directly in the DB again, logging it here for the same reason as last time: there
  is still no migration-based mechanism for this, only a by-hand grant.** Worth fixing properly
  if a third one of these comes up.

**Frontend:**

- New **Categories** screen (`/categories`) - flat table read as a two-level tree (parent then its
  children indented beneath), image via the existing `FileUploadField`, delete-guard errors
  surfaced verbatim.
- New **Inventory** screen (`/inventory`) - one row per active product, available quantity as a
  progress bar against reorder/safety thresholds, OK/Low/Critical filter, inline threshold editor
  that PATCHes just the three inventory fields rather than opening the full product form.
- **Product editor rebuilt**: `CategorySelect` (indents children under their parent's label),
  description, a small `ProductImagesField` (N stacked `FileUploadField` slots reduced to a plain
  `string[]`, since the existing upload component only knows a single URL), storefront toggle,
  SEO fields, inventory thresholds. The backend accepted `description`/`images`/
  `showOnStorefront` since the first storefront-foundation session today - **the admin form never
  had inputs for them until now**, so they were write-only via the API until this pass.
- `shared/` gained: `Category`/`CategoryRef`/`ProductStockSummary` types, `categories.ts` API
  client, `useCategories.ts` hooks, `useProductStockSummary`, a `CategorySelect` picker, and
  `CATEGORY_*` names in `shared/auth/permissions.ts`. `Product`/`CreateProductInput` types updated
  to match the new schema (`category: string` is gone from both).
- Both new screens tagged `zone: 'commerce'` in `navigation.tsx`, under the existing Sales
  section, ahead of Customers.

**Contract changes:** `POST/GET/PATCH/DELETE /categories[/:id]`, `GET /products/stock-summary`.
`CreateProductDto`/`UpdateProductDto` gained `categoryId` (replacing `category`), `slug`,
`metaTitle`, `metaDescription`, `reorderPoint`, `safetyStock`, `allowBackorder` - additive except
`category` → `categoryId`, and nothing had data yet.

**Verified:** backend - `tsc` clean, lint clean, 26/26 suites / 323/323 tests (313 + 10 new), full
`nest build`, booted a real server and drove category creation → hierarchy → product-with-category
→ stock-summary → delete-guard-refusal with curl against Postgres, cleaned up after. Frontend -
`tsc` clean, lint clean, `vite build` succeeds and code-splits all three touched/new pages, then
re-ran the same curl flow through the **admin dev server's `/api` proxy** (not straight to the
backend) so the request/response shapes are confirmed against what the components actually call.
**Visual rendering still not verified** - no headless browser available in this environment, same
limitation as the Storefront Accounts screen earlier today. Both dev servers left running
(backend :3000, admin :5174) for a manual pass.

**Other developer needs to know:** `Product.category` (the free-text string) no longer exists -
anything else touching it needs `categoryId`/the `category` relation now. If you're mid-work on
something that read `product.category` as a string, it will now be `product.category?.name`.

**Next:** the manual browser pass, then Order Management (B2C + B2B quotes/POs) or CRM
(B2B company hierarchies, credit) per the user's stated priority order - not yet asked which of
those two comes after Catalog + Inventory.

---

## 2026-09-16 (later still) — Raunak

**Did:** Two additions to the admin panel, on top of the backend commerce foundation from earlier
today.

**Storefront Accounts screen** (`svv-balaji-admin/src/pages/customer-accounts/`) - a real UI for
the `/storefront/accounts` endpoints: `CustomerAccountsPage.tsx` (list, filterable by channel and
status, defaults to the pending-approval queue) and `CustomerAccountReviewDrawer.tsx` (shows the
GSTIN/business/address a retailer submitted, Approve/Reject). Wired into `navigation.tsx` and
`App.tsx` the same way every other screen is - one nav entry, one lazy route. New shared-layer
files: `shared/api/customerAccounts.ts`, `shared/hooks/useCustomerAccounts.ts`, plus the
`CustomerAccount*` types in `shared/api/types.ts` and two new permission-name mappings in
`shared/auth/permissions.ts` (`CUSTOMER_ACCOUNT_VIEW`/`CUSTOMER_ACCOUNT_REVIEW`).

While verifying this against a live server (not just typechecking), found the list/approve/reject
endpoints were returning `refreshTokenHash` in the JSON body - a bcrypt hash, not the live token,
but it had no business leaving the database in a staff-facing list. Fixed in
`storefront-auth.service.ts` with an explicit `ACCOUNT_STAFF_SELECT` used by all three methods.
Backend tests still 30/30.

**Supply/Commerce zone toggle** - the "two parts" split of the admin panel the user asked for:
farmer/supplier/raw-material screens vs. customer/retail screens, as one app with a switch rather
than two separate deployments (matches what was discussed - keeps one login session and one
`shared/` layer, reversible later if it ever needs to be two real apps). Mechanically:

- `NavItem` in `navigation.tsx` gained an optional `zone?: 'supply' | 'commerce'`. Every item in
  Farm Sourcing, Supplier Sourcing, Procurement, Warehouse and Processing & QA is tagged `supply`;
  everything in Sales (customers, price lists, orders, storefront accounts) is tagged `commerce`;
  Dashboard, Trace and Administration are left untagged (`undefined` = shown in both, since they
  cut across the whole business).
- **This is a navigation filter layered on top of the permission check, not a replacement for
  it.** `AppLayout.tsx`'s menu builder now filters on `can(item.permission) && (!item.zone ||
  item.zone === zone)` - the permission check still runs first and still removes anything the role
  cannot open, exactly as before. A role with no sales access gains nothing by switching to
  "Customer & Retail"; it just stops seeing sourcing screens it already had no special reason to
  browse while working orders.
- A `Segmented` control (`useAdminZone.ts`) sits at the top of the sidebar - "Supply Chain" /
  "Customer & Retail" - persisted to `localStorage` **per browser, not per account**, since it is
  about wayfinding, not security. Switching zones while on a screen that belongs to the other one
  navigates to `/` (the shared dashboard) rather than leaving the user on a page with no matching
  menu entry.

**Contract changes:** none to the backend. Frontend-only: new route `/customer-accounts` (already
existed as an API surface from the earlier session today), new `zone` field on `NavItem` (additive,
optional).

**Verified:** `tsc --noEmit` clean on the whole admin app, lint clean on every file touched,
production `vite build` succeeds and code-splits `CustomerAccountsPage` as its own chunk. Drove the
actual data path end-to-end with curl through the dev server's `/api` proxy (not straight to the
backend) - login, list filtered by channel, approve, re-list showing the new customer code - so the
request/response shapes are confirmed to match what the components expect. **Not verified: visual
rendering.** No headless browser (`chromium-cli`, Playwright) is available in this environment, so
the drawer, the segmented toggle and the zone-switch redirect have not actually been seen rendering
in a browser - only reasoned through and confirmed via the API layer. Left both dev servers running
(backend :3000, admin :5174) for a manual pass.

**Other developer needs to know:** the `zone` tagging on `navigation.tsx` is a manual judgement
call per screen, not derived from anything - if a new Sales-zone screen is added later, tag it
`zone: 'commerce'` or it will silently show in both (which is a safe default, not a broken one, but
worth doing deliberately). `/settings/roles`, `/users`, `/branches` were left shared rather than
put in either zone; Administration felt wrong to hide behind a toggle a Super Admin might not think
to flip.

**Next:** the manual browser pass above, then continue wiring `svv-balaji-customer` to the backend
identity/catalogue endpoints built earlier today.

---

## 2026-09-16 (later) — Raunak

**Did:** Built the backend commerce foundation for the storefront - self-service identity and a
public read-only catalogue on top of the existing staff-operated sales module. Nothing here changes
what staff can already do; it adds a door for customers that did not exist before.

**New: storefront identity (`src/storefront/`, migration `20260916120000_storefront_identity`)**

- `CustomerAccount` is the *login*; `Customer` (existing, Phase 4) stays the *commercial record*.
  Separate on purpose - a B2B retailer needs somewhere to exist while their registration is pending
  review, without occupying a `customerCode` or showing up in the customer master as a live account.
  A B2C consumer gets both at once, since there is nothing to approve.
- **Universal OTP login** (`POST /storefront/auth/otp/request`, `.../otp/verify`): an unknown phone
  self-provisions as B2C and gets a `Customer` row immediately (`CUST-B2C-NNNNNN`, same sequence
  series `CustomersService` already uses). A known phone signs in as whatever channel it already is
  - **the client decides nothing; the account row does.** That is the replacement for the storefront's
    mock CUSTOMER/RETAILER toggle.
- **Retailer registration** (`POST /storefront/auth/register-retailer`): OTP-verified, creates
  `PENDING_APPROVAL` with GSTIN/business details, no session and no `Customer` row until staff
  review it. New staff screen surface: `GET/PATCH /storefront/accounts` behind two new permission
  keys, `customerAccounts.view` (BM, ST) and `customerAccounts.review` (BM) - approving creates the
  `Customer` (`CUST-B2B-NNNNNN`) the account then orders against, same GSTIN-clash check
  `CustomersService.create` already does.
- **OTP is mock-mode only for now** (no SMS vendor procured - same shape of gap as A-11's GSP). Fixed
  code `123456` for any number, returned in the API response as `devCode`. `otp.config.ts` **refuses
  to boot** if `CUSTOMER_OTP_MODE=mock` and `NODE_ENV=production` together - pinned by a test, not
  left to review. Codes are hashed (bcrypt), rate-limited (5 requests / 15 min per number), attempt-
  capped (5 wrong guesses spends the challenge), and never stored in plaintext.
- **Customer tokens are signed with their own secret pair**
  (`CUSTOMER_JWT_ACCESS_SECRET`/`CUSTOMER_JWT_REFRESH_SECRET`, new required env vars - see
  `.env.example`), deliberately not the staff `JWT_ACCESS_SECRET`. Reason, in case anyone is tempted
  to simplify this later: `JwtStrategy.validate()` in `src/auth` trusts any payload with a valid
  signature without re-reading the user, so a customer token signed with the staff secret would pass
  `JwtAuthGuard` outright and become a staff session. Verified by hand against a running server: a
  storefront token 401s on `/auth/me` and `/customers`; a staff token was never tested against
  storefront routes because the reverse direction was never the risk.

**New: public catalogue (`storefront-catalogue.{service,controller,module}.ts`)** - the first
unguarded read surface in this API. `GET /storefront/catalogue/products[/:id]` returns only products
staff have marked `showOnStorefront` (new field, default `false` - nothing existing becomes visible
by accident), resolves the caller's price via the existing `PricingService.resolve()` (a missing
price rule returns `price: null` here instead of the 400 the order-taking path correctly throws),
and aggregates sellable stock across warehouses (QA-released, not expired, minus reservations) -
no staff endpoint aggregates this today, it is all per-warehouse-per-batch.

**Schema (both migrations additive, applied to the dev database, zero data loss):**
`Product` gained `description`, `images String[]`, `showOnStorefront Boolean @default(false)`.
`ProductsService`/DTOs already forward whatever fields are on the DTO to Prisma, so the existing
create/update endpoints accept the new fields with no other change.

**Contract changes:** new module, additive only.
`POST /storefront/auth/{otp/request,otp/verify,register-retailer,refresh,logout}`,
`GET /storefront/auth/me`, `PATCH /storefront/auth/profile`,
`GET/PATCH /storefront/accounts[/:id/approve,/:id/reject]`,
`GET /storefront/catalogue/products[/:id]`. New enums `CustomerAccountStatus`, `CustomerOtpPurpose`.
New permission keys `customerAccounts.view`, `customerAccounts.review` - **granted directly to
BRANCH_MANAGER/SALES_TEAM in the database** rather than left to the boot seeder, because
`seedUnconfiguredRoles` only backfills a role's defaults the first time it has *never* been
configured; BM/ST already have a `role_permission_state` row from 16 Aug, so a new key added to
their `defaultRoles` would otherwise sit ungranted until someone noticed. Same gap will bite the
next person who adds a permission to an existing role - there is no migration-based mechanism for
it, only this by-hand grant, same as how `users.create` moving to Branch Manager was handled.

**Verified, not just typechecked:** built, booted the server for real, and ran the full flow with
curl against a live Postgres - OTP request/verify provisioning a B2C consumer + `Customer` row,
wrong-code rejection, rate limiting (6th request in 15 min correctly 429s), retailer register →
staff approve → retailer login, and confirmed a storefront token 401s against both `/auth/me` and
`/customers` (the staff guard). Test data cleaned from the dev DB afterward. 283 pre-existing tests
still pass unmodified; added 30 new ones (`storefront-auth.service.spec.ts`,
`otp.config.spec.ts`, `customer-token.config.spec.ts`) covering phone normalisation, OTP replay/
expiry/lockout, the B2B pending-approval gate, and the secret-isolation refusal. Lint clean on
everything touched.

**Other developer needs to know:**

- **New required env vars** or the app won't boot: `CUSTOMER_JWT_ACCESS_SECRET`,
  `CUSTOMER_JWT_REFRESH_SECRET` (must differ from the staff ones - the app throws at first use if
  not), `CUSTOMER_OTP_MODE`, `CUSTOMER_OTP_MOCK_CODE`. Added to `.env.example` with the values used
  here.
- Two new tables (`customer_accounts`, `customer_otp_challenges`), two new enums, three new columns
  on `products`. `npx prisma migrate deploy` before starting the API.
- **What this is not:** order placement. `/orders` still takes a `customerId` and is staff-guarded;
  a storefront session resolves to a `customerId` on its own token now, but nothing calls the sales
  module from a customer session yet. That, plus wiring the actual `svv-balaji-customer` React app
  (currently 100% mock, zero HTTP calls anywhere) to any of this, is the next piece.
- A-10 (written client agreement on B2C scope) was still open in `PROJECT_STATE.md` when this
  session started - flagged to the user before building, who chose to proceed. Ravi still needs this
  in writing.

**Next:** wire the `svv-balaji-customer` app to these endpoints (real login replacing
`CustomerAuthContext`'s mock toggle, real catalogue on the home/PDP screens), then a storefront
order-placement endpoint that reuses `SalesService`'s allocation/pricing rather than duplicating it.
`PROJECT_STATE.md` updated to match.

---

## 2026-09-16 — Raunak

**Did:** ⚠️ **The malware came back on `origin/main`, and `main` has been force-pushed to remove it.
Re-clone or `git fetch origin && git reset --hard origin/main` before you do anything else.**

Commit `baceaf3` "reatiler ui" (authored under my name, 7 Sep 17:07, pushed to `origin/main`)
reintroduced all three pieces Ujjawal purged on 7 Sep: the payload at
`public/fonts/fa-solid-500.woff2` (7,592 bytes of tab-padded obfuscated Node.js), the
`.vscode/tasks.json` hidden `runOn: folderOpen` task that executes it through `node` with output
suppressed, and the `.vscode/settings.json` flip of `task.allowAutomaticTasks` from `"off"` back to
`true`. It came in exactly the way the 7 Sep entry warned it would — an old clone carrying the
poisoned `.vscode/` skeleton, committed and pushed.

Found it because a half-finished merge of `origin/main` was sitting in my working tree with all
three files **staged**. The trigger was live on disk while the folder was open in VS Code; what
prevented execution is that the payload blob was never materialised to the working tree
(`AD` in `git status`), so the task hit a missing file and the trailing `|| echo ''` swallowed it.

Remediation:

- `git merge --abort` — back to `f7055ec`, clean tree, payload absent, `tasks.json` gone,
  `allowAutomaticTasks` back to `"off"`.
- Confirmed the payload exists in **exactly one commit repo-wide** (`baceaf3`) — the filter-repo
  purge of 7 Sep held, this was a single reintroduction, so no history rewrite was needed.
- Verified `f7055ec` and `baceaf3` have byte-identical trees apart from those three files, so
  replacing the remote loses no real work.
- `git push --force-with-lease` → `origin/main` is now `f7055ec`. Verified on the remote: payload
  gone, `tasks.json` gone, `allowAutomaticTasks: "off"`, and the only fonts left are the genuine
  400/900 families (checked `wOF2`/`wOFF`/TTF magic bytes).
- Swept the tree: no `preinstall`/`postinstall`/`prepare` scripts in any `package.json`, no
  `.npmrc`, no agent autorun configs, no `.codebuddy`/`.gemini`/`.kiro`/`.qoder` directories.

`baceaf3` stays reachable on GitHub by direct SHA until their GC runs — same caveat as the 7 Sep
purge. Still worth scanning your own machine and every other project's `.vscode/tasks.json`.

Also of note: the merge conflict that exposed this was spurious. `04d6904` (local) and `baceaf3`
(remote) were the same work committed twice with byte-identical `svv-balaji-customer/` trees, so
git concatenated two copies of `CartPage.tsx`, `ProfilePage.tsx` and `main.tsx` — that is where the
duplicate imports and duplicate JSX blocks came from, not from anyone's edits. Gone now; the
customer app typechecks clean (`tsc --noEmit`, exit 0).

Leftover from the poisoned skeleton, inert but not ours: `public/fonts/README.md` describes a
"Blockchain Explorer application" and `.vscode/launch.json` references `sst` and
`AWS_PROFILE: flo-ct-flo360`. Not deleted yet.

**Contract changes:** none — no application code touched.

**Other developer needs to know:** **your clone will not fast-forward.** `origin/main` moved from
`baceaf3` to `f7055ec` (non-fast-forward). Do not merge or push an old clone — that is exactly how
this recurred. If you pulled `origin/main` between 7 and 16 Sep you had the loader on disk; check
whether `.vscode/tasks.json` exists locally and whether `public/fonts/fa-solid-500.woff2` was ever
written.

**Next:** starting the backend commerce foundation for the B2C/B2B storefront — customer
authentication (phone+OTP for consumers, registration flow for retailers), public catalogue and
price endpoints, and product catalogue metadata. Note A-10 (written agreement on B2C scope) is
still open.

---

## 2026-09-07 (later still) — Raunak

**Did:** Added a Loyalty Program to `svv-balaji-customer` for both the Customer (B2C) and Retailer
(B2B) roles — mock-data only, same as the rest of the storefront (WS2.5 sales is still a backend
placeholder; see PROJECT_STATE.md). New `src/loyalty/` module:

- `loyaltyRules.ts` — the rules engine, as pure functions: points earn at a rate keyed to a
  product's own price (2/3/4/5 pts per ₹100, rising with price band), retailer orders earn at
  1.5× in recognition of order volume, and four tiers per role (Bronze→Platinum for customers,
  Bronze Partner→Platinum Distributor for retailers) each add a further bonus multiplier on top.
  Redemption is 1 pt = ₹0.25, 200 pt minimum.
- `LoyaltyProvider.tsx` / `useLoyalty.ts` — same shape as `CartProvider`/`useCart`: two independent
  point ledgers (customer vs retailer, mirroring `customerProfile`/`retailerProfile` in
  `CustomerAuthContext`), persisted to `localStorage`, active ledger selected by role. Exposes
  `estimateLinePoints` (per-product hint, tier-bonus included), `estimateOrderPoints` (cart/checkout
  preview), `earnForOrder` (credits on order placement), `redeemPoints`.
- `pages/LoyaltyPage.tsx` — the full program screen at `/loyalty`: points balance, tier progress,
  the earn-rate table with worked examples, the tier ladder, redemption, and points history. Styled
  to match `WalletPage.tsx`.

Wired in: a "Desi Rewards" / "Wholesaler Rewards" entry in `ProfilePage`'s menu (both role
sections) and in `DesktopHeader`'s account dropdowns; a per-product "Earn X pts" hint on
`ProductDetailPage` (both the B2C price block and the B2B wholesale-tier block); an order-level
points estimate banner on `CartPage`; and `CheckoutPage.handlePlaceOrder` now calls
`loyalty.earnForOrder` so points are actually credited when an order goes through, with an estimate
shown in the price breakdown beforehand.

**Contract changes:** none — customer app only, no backend routes touched.

**Other developer needs to know:** found while testing that `/checkout` is unreachable in this
environment regardless of the loyalty work — `RequireAccount` (in `src/auth/RequireAccount.tsx`)
gates on the real `@shared/auth` session (`useAuth()`), but `LoginPage` only ever calls the mock
`useCustomerAuth().login()`. So without a live backend session, checkout always redirects to
`/login`. Every other "needs an account" route (`/orders`, `/wallet`, `/wishlist`, `/addresses`,
and now `/loyalty`) is *not* wrapped in `RequireAccount` and works fine off the mock auth alone —
checkout is the one inconsistent route. Did not touch this; it's pre-existing and orthogonal to
loyalty, but it means checkout's `earnForOrder` call path could only be verified by code review and
by exercising the identical persist mechanism via Redeem Points (confirmed working, including
surviving a reload). Worth a decision on whether checkout should read the mock auth like the rest of
this app until a real B2C backend session exists.

**Next:** nothing queued from this session. If backend loyalty ever gets a real
`/api/v1/loyalty/*` endpoint, `src/loyalty/loyaltyRules.ts` and `LoyaltyProvider.tsx` are the only
files that should need to change — screens are written against `useLoyalty()`, not against mock
internals.

---

## 2026-09-07 (later) — Ujjawal

**Did:** Brought the backend test suite back to green: **23/23 suites, 283/283 tests, 0 type
errors, 0 lint errors.** It started at 14 suites failing and 22 tests failing, with 8 suites not
compiling at all — so 131 of those 283 tests had never been running.

Most of it was ordinary drift: specs constructing services that had since gained injected
dependencies (`FarmerPerformanceService`, `SequenceService`, `PricingService`), calling methods
that had gained parameters (`advance`, `users.update`, warehouse `findAll` after branch scoping),
and fixtures predating new validation (a farmer approved without the 10 required fields, an
APPROVED inspection with no measurements, a branch-scoped user with no branch). Those were fixed on
the test side, because the services were right.

**Three were not drift, and all three came from the same commit — `87051b6` "qc panel":**

1. **Warehouse deactivation stopped counting finished goods.** The guard was replaced with one
   reading only `warehouse.stock`, so a warehouse full of packed product could be closed and that
   stock stranded with no screen able to move it. Restored the both-ledger count.
2. **`assertDeletable` was replaced by ad-hoc refusals** in warehouse and training — a 400 instead
   of the shared 409, losing the blocking counts and the "deactivate instead" guidance. Restored.
3. **The `MULTIGRAIN_ENABLED` gate came back, and the blend-ratio engine was deleted.** A-05 was
   closed on 14 Aug with the client confirming multigrain in scope; this log says the flag "no
   longer exists" and `PROJECT_STATE.md` lists multigrain as live. It had been reinstated, so every
   MULTI_GRAIN run was being refused in a build we were treating as shipping that feature — and
   the 0.5pp ratio enforcement that made removing the gate safe was gone with it. Restored both;
   the 17 blend-ratio specs verify it.

Also fixed a real bug in `assertDeletable`: `pluralise` had `s` in its `(ch|sh|s|x|z)es$` class, so
"1 warehouses" printed as **"1 warehous"**. `-ses` is ambiguous ("warehouses" is warehouse+s, not
warehous+es) while `-sses` is not, so they are now handled separately. That one bug was failing
both `dependants.spec.ts` and `branches.service.spec.ts`.

**Contract changes:** none to routes or DTOs. Two behavioural restorations that callers will see:
warehouse and training deletes refuse with **409 Conflict** again (they had regressed to 400), and
multigrain production runs are accepted again, subject to the 0.5pp blend tolerance.

**Other developer needs to know:** please look at what else `87051b6` touched — three unrelated
guards were reverted in one commit, which suggests a bad merge or a stale working copy rather than
three separate decisions. Separately, `users.create` moving from Super-Admin-only to Branch Manager
(FRD 5.2) was never recorded here, and `permissions.service.spec.ts` carries a tripwire test whose
comment says exactly that such a change "belongs in DEV_LOG, not in a quiet edit to the registry".
Recording it now: **Branch Manager holds `users.create`**, and it is safe only because
`UsersService.assertMayManage` bounds it — own branch only, roles strictly below their own, never a
peer, never a Super Admin. The tripwire now pins that Branch Manager is the only assignable role
allowed to hold it.

**Next:** the 176 remaining lint warnings are all `no-explicit-any` in specs; worth a pass but not
urgent.

---

## 2026-09-07 — Ujjawal

**Did:** Found and removed a malware loader that had been in this repo since the initial commit
(7 Aug). It was disguised as a Font Awesome webfont at `public/fonts/fa-solid-400.woff2`
(renamed to `fa-solid-500.woff2` in the last commit) — not a font, but obfuscated Node.js padded
with tab characters so editors render it as blank. `.vscode/tasks.json` held a hidden background
task with `runOn: folderOpen` that ran it through `node` every time the folder was opened in
VS Code, with all output suppressed. `.vscode/settings.json` had `task.allowAutomaticTasks: true`,
which is what let it run with no prompt.

The payload resolves a C2 IP from an Ethereum mainnet transaction (EtherHiding — the C2 address is
encoded in a transaction's `to` field, so it can be rotated without touching the repo), pulls a
XOR-encrypted second stage over plain HTTP, `eval()`s it, and re-spawns itself detached. Three
payload generations were committed over the project's life.

Removed the fake font and `tasks.json`, hardened `settings.json`, then purged all three payload
versions from every commit with `git filter-repo` and force-pushed. Verified: zero payload blobs
remain in the object database.

Separately, removed the `code-review-graph` MCP tooling from the repo. Its config hard-coded a
Windows interpreter path (`C:\Users\admin\AppData\Local\Python\...`) and a `D:\Appzeto\SVV-Balaji`
working directory, so it could never run on any machine but the one that generated it. It had also
seeded instruction files for eight different AI coding agents (`AGENTS.md`, `GEMINI.md`,
`CODEBUDDY.md`, `QODER.md`, `.cursorrules`, `.windsurfrules`, `opencode.jsonc`,
`.github/code-review-graph.instruction.md`), each telling the agent to prefer an unavailable tool
over normal file search, plus `.claude/settings.json` hooks on Edit/Write and SessionStart and four
graph-dependent skills. It had additionally written four whole agent directories — `.codebuddy/`,
`.gemini/`, `.kiro/` and `.qoder/` — each with its own MCP server definition, hooks and duplicate
skill set, including two shell hook scripts (`.gemini/hooks/crg-*.sh`) that called the binary
against a hard-coded `D:/Appzeto/SVV-Balaji` path. Removed all of it and trimmed the appended block
from `CLAUDE.md`, keeping the real project documentation intact.

Audited every `package.json` while in there: no `preinstall`/`install`/`postinstall`/`prepare`
scripts anywhere, no `.npmrc`, and every dependency resolves from the public registry — no git,
http or file sources. Clean.

**Contract changes:** none — no application code touched.

**Other developer needs to know:** **`main` history was rewritten and force-pushed.** Your existing
clone will not fast-forward — back up any local work, then re-clone, or
`git fetch origin && git reset --hard origin/main`. **Do not** merge or push an old clone: that
would reintroduce the malware. Two things worth your attention: the payload was committed under
your authorship in `c337079`, `6029d4f` and `bfaf3a3`, which most likely means it rode in on a file
copy rather than anything you did deliberately — but please scan your machine and check
`.vscode/tasks.json` in every project you have locally. And the whole `.vscode/` directory here is
foreign to this project (`launch.json` references SST, `AWS_PROFILE: flo-ct-flo360`, Lerna and
Contentful; `public/fonts/README.md` describes a "Blockchain Explorer application"), so it appears
a poisoned project skeleton was copied in at setup — which also explains why two other Appzeto
repos were hit. Don't reuse that skeleton. Also note the `code-review-graph`
MCP setup is gone from the repo — if you use it, keep it in your **user-level** config rather than
committing machine-specific absolute paths here, since they break every other machine.

**Next:** rotate the GitHub token in the macOS Keychain, then resume normal work.

---
## 2026-09-02 — Raunak

**Did:** Built the `svv-balaji-customer` home screen as a retailer B2B ordering surface (greeting
header, search + barcode scan, quick actions, category rail, schemes carousel, buy-again, popular
products with an add-to-cart/quantity stepper, and an outstanding/credit-limit summary card),
matching a reference mobile-app screenshot the client shared. Added a fixed bottom tab bar
(Home/Categories/Cart/Orders/Profile) to `StoreShell` and a new `/profile` route. Everything reads
from a new `src/mock/homeMockData.ts` — **no backend calls**, since WS2.5 sales/pricing isn't built
yet. Verified in a real headless-Chrome pass (add-to-cart → stepper → cart badge updates, no
console errors) rather than just typechecking.

**Contract changes:** none — frontend only, mock data.

**Other developer needs to know:** `StoreShell` now conditionally renders its generic top header
(hidden on `/` — `HomePage` renders its own greeting header instead) and swaps the footer for the
new `BottomNav` on the five tab routes (`/`, `/products`, `/cart`, `/orders`, `/profile`); other
routes (trace, login, checkout, product detail, order tracking) are unchanged. `/orders` and
`/profile` still route through the existing `RequireAccount`/no-auth logic as before — I did not
touch auth. When real sales/pricing endpoints land, replace `mock/homeMockData.ts` with real
queries; the component layout shouldn't need to change shape to do it.

**Next:** ProductsPage, CartPage, CheckoutPage, OrdersPage are still the WS3.5 placeholders —
worth the same mock-data treatment once there's a next screenshot/spec for them, or building for
real once WS2.5 (customers/pricing/orders) and a customer identity model exist.

---

## 2026-08-16 — Raunak

**Did:** Made role-based access **configurable at runtime**. Who may see and do what is no longer
compiled into either codebase — it is rows in the database, edited by a Super Admin from a new
screen at `/settings/roles`. This touched 87 route decorators, 19 controllers, the panel's whole
auth layer and added a migration, so read the contract section before pulling.

**The problem it solves.** Adding a role to a screen used to mean editing `@Roles()` in a
controller, editing `roles:` in `navigation.tsx`, editing `permissions.ts`, and shipping a build.
Three lists maintained by hand that had to agree, and a redeploy for a decision that is really an
administrative one. The client will change their mind about who does what long after we stop
shipping weekly.

**Shape of it.**

```
permission keys   -> in CODE   (src/auth/permissions/registry.ts) — what CAN be granted
grants            -> in the DB (role_permissions)                 — what IS granted
```

A Super Admin decides which roles hold which keys. He cannot invent a key, because a key no route
checks is a switch wired to nothing — it would look like it granted access and silently not. Adding
a screen therefore still means adding a key and a `@RequirePermission()`; changing *who* may use an
existing endpoint never means touching code again.

**The nine roles are unchanged.** `UserRole` is still a Prisma enum with the same nine values and
`User.role` is untouched — this was deliberately scoped to "make permissions editable", not "make
roles arbitrary". Custom role names would mean migrating `User.role` off the enum, which is a much
bigger change and was not needed to answer the actual request.

**Why permissions are NOT in the JWT.** They would have been free to read. They would also have
gone stale: revoking someone's access would do nothing until their access token expired — up to
fifteen minutes of a person continuing to approve farmers after being told they no longer can. The
guard reads from a per-role cache instead (30s TTL, invalidated immediately on a local write), so a
change lands on the next request. Behind more than one API instance the worst case is 30 seconds;
if we ever run several, replace the TTL with Redis pub/sub rather than shortening it.

**Nobody's access changed.** Every `defaultRoles` list in the registry was read off the `@Roles()`
decorator that used to guard that route, and I verified it mechanically rather than by eye: a script
walks all 19 controllers in the pre-change tree, extracts the role list per handler, resolves the
new permission key for the same handler, and compares against the registry defaults. **All 87
previously-guarded routes grant exactly the same roles.** The seeder writes those defaults on first
boot, so an existing database comes up behaving identically.

**What DID change: 54 read routes are now guarded.** Every `GET` in the API was previously open to
any signed-in user — a Logistics Team account could read the entire farmer registry. Those now
carry a view permission, seeded to the roles that already had the screen in their menu (plus the
roles whose forms read that data across module boundaries — QA needs `agreements.view` for the
harvest-inspection picker, `batches.view` and `finishedGoods.view` for the quality form; Branch
Manager needs `finishedGoods.view` because order allocation shows what was reserved). This is a
tightening, and it is the point: menu visibility and data access are now the same permission, so
they cannot disagree.

**Locks that keep the system reachable.** Super Admin bypasses the check before any database read,
so an empty or corrupt `role_permissions` table can never lock out administration. Super Admin's
own grants cannot be edited at all. `rolePermissions.manage` cannot be granted to any other role —
whoever holds it could give themselves everything else. A role deliberately stripped bare stays
bare across restarts, which is what `role_permission_state` is for: without it "configured to hold
nothing" and "never configured" are the same empty result and the seeder would undo the
administrator's decision every boot.

**The screen.** `/settings/roles` is organised by page, not by permission, because that is how the
question arrives — "should Sales open Price Lists?" comes before "should they hold
`priceLists.supersede`". One switch per page, the individual actions underneath, and actions are
disabled while their page is off (an edit permission on a page nobody can open is a grant that
reads as access and delivers none). Removing a page's view permission asks for confirmation naming
the pages and how many users hold that role — it is a bigger action than one checkbox among eighty
looks. There is a reset-to-defaults per role, which restores the 15 August access exactly.

**Contract changes:**

- **Migration `20260815090000_role_permissions`** — two new tables, `role_permissions` and
  `role_permission_state`. **Run `npx prisma migrate deploy` (or `dev`) before starting the API**,
  or `PermissionsService.onModuleInit` fails on boot.
- **New endpoints** (all Super Admin): `GET /permissions` (the catalogue, grouped by page),
  `GET /permissions/matrix` (grants + how many users hold each role),
  `PUT /permissions/roles/:role` (replaces the whole set — send the full list, not a delta),
  `POST /permissions/roles/:role/reset`.
- **`GET /auth/me` and `POST /auth/login` now return `permissions: string[]`** on the user object.
  Additive; nothing breaks if a client ignores it, but the panel needs it to render a menu.
- **`@Roles()` is deprecated in favour of `@RequirePermission('key')`.** RolesGuard is replaced by
  PermissionsGuard on every controller. **PermissionsGuard still enforces `@Roles()`** — so if you
  land a new route on a branch using the old decorator it stays locked rather than falling open.
  Convert it when you merge.
- **54 GET routes that were open to any authenticated user now require a view permission.**

**Other developer needs to know:** if you add an endpoint, it needs a key in
`src/auth/permissions/registry.ts` and a `@RequirePermission()` on the route. A key the registry
does not define makes the guard throw **500, not 403** — deliberately: a 403 would send an
administrator hunting for a checkbox that cannot exist. Do not put permissions in the token. Do not
add SUPER_ADMIN to a `defaultRoles` list.

**Tests:** 20 new (13 for the service and registry, 7 for the guard) — including that the defaults
reproduce the old `@Roles()` access, that revoking takes effect immediately, that Super Admin
cannot be edited, and that a legacy `@Roles()` route is still enforced. I still cannot run the suite
in this sandbox (npm registry blocked), so **please run `npm test` before trusting the count**.

**Next:** WS2.5 — customers, price lists and orders. Their permission keys are already in the
registry and seeded, so the three screens can be built straight against them. A-13 still needs an
answer before the order screen.

---

## 2026-08-15 (later) — Raunak

**Did:** Built the **farmer onboarding panel** at `/onboarding` — the sibling to the field panel,
for the Procurement / Branch Manager whose job is farmers rather than crops. Same shell, four tabs:
Home, Farmers, Approvals, Agreements.

**First, a check worth recording.** "Farmer panel" could have meant a farmer-facing portal, so I
verified before building: **the `Farmer` model has no password, no email and no refresh token, and
there is no `FARMER` role in the enum.** A farmer literally cannot log in, which matches the client
position in `PROJECT_STATE` — *farmers are data subjects, not users*. This panel is for the staff
who onboard them. If a farmer-facing portal is ever wanted it is a schema change, an auth flow
(mobile + OTP, since most have no email) and a whole new permission boundary — not a screen.

**Organised around the gate, not the tables.** Onboarding is a funnel with one chokepoint:
approval mints the `SVV-YYYY-NNNNNN` code, and until that happens the farmer cannot be inspected,
cannot be collected from, and cannot appear on a consumer trace page. So Approvals is its own tab
rather than a filter on Farmers — a queue nobody can see is a queue nobody clears — and the home
screen counts things that are *stuck* rather than things that exist.

**The approvals tab tells the truth about who can act.** Registering is open to Branch and
Procurement Managers; **approving is Super Admin only** (`@Roles(SUPER_ADMIN)` on
`PATCH /farmers/:id/verify`, FRD 5.1). So for most people opening that screen it is a worklist to
prepare and hand on. It says exactly that, instead of showing a Verify button that returns 403.

### `readiness.ts` — the two gaps that bite months later

This is the part I would most want reviewed, because it is a judgement call rather than a rule the
server enforces. Two fields are invisible at onboarding and expensive at harvest:

- **No bank details.** `RawMaterialCollection` computes `totalAmount` and carries a
  `paymentStatus`, but there is nowhere to send the money. The collection gets recorded, the farmer
  is owed, and somebody chases an account number afterwards — usually with the farmer standing
  there. Flagged as **blocking**.
- **No GPS.** `GET /trace/:fgBatchNumber` returns `gpsLocation` for the consumer traceability page.
  A blank one is a hole in the story the QR code exists to tell, and it cannot be filled in later
  without another visit to the farm. Flagged as **advisory**.

Plus no identity document and no farm size, both advisory (the second one means the farmer
contributes nothing to procurement forecasting).

**None of these block approval, deliberately.** The server does not require them, and inventing a
rule the API does not enforce would mean a form refusing what the system would happily accept.
They are surfaced with the consequence in a tooltip, and there is an "Incomplete" filter on the
Farmers tab. **If you think bank details should be a hard requirement for approval, that is a
server-side change and worth agreeing rather than me deciding it in the UI.**

The home screen also counts **approved farmers with no agreement** — they can be collected from,
but the weighbridge will have no agreed rate to fall back on if none is entered.

**Refactor:** `MobileShell` extracted from `FieldLayout`. Both panels now share one implementation
of the app bar, bottom tabs, safe-area handling and `100dvh` sizing. A second copy would have meant
two places to fix the next safe-area bug, and only one of them would have got fixed.

**Contract changes:** none. Every endpoint already existed; this is entirely panel-side.

**Other developer needs to know (Ujjawal):**

- **Nothing to run.** No migration, no new dependency, no env change.
- **`GET /farmers` has no "incomplete" filter**, so that view is computed client-side from which
  fields are blank. Same A-12 caveat as the field panel: once lists paginate, filtering a page
  rather than the set will under-report.
- **`GET /agreements` takes `farmerId` only**, so "approved farmers with no agreement" is worked out
  by loading both lists and diffing them. Fine at today's volumes, worth an endpoint later.

**Next:** WS2.5 — customers, price lists, orders. Still wants an A-13 answer before the order screen
is designed.

---

## 2026-08-15 — Raunak

**Did:** Built the Field Executive panel as a responsive web app. **Decision: no Flutter.** WS3.1 was
baselined as a native offline-first mobile app; it is now the same React codebase, responsive, with
a phone layout that reads as an app rather than a shrunken website.

### The scope change, stated plainly

`PROJECT_STATE` has carried this line since 11 Aug: *"The Agriculture Expert mobile app (WS3.1) must
work offline. This is why Flutter was chosen — do not weaken this requirement."*

**This weakens it, and that should be a conscious choice rather than a quiet one.** A website needs
a connection. An executive standing in a field with no signal cannot use this. What they can do is
what the client actually described — return to the branch and write the day up — and that is the
workflow this serves.

If offline capture is still wanted, the answer inside this stack is a service worker plus an
IndexedDB queue: capture locally, sync on reconnect. It is real work, but it is *this* codebase
rather than a second one, and it can be added later without rewriting any of what is below. Worth a
line in the client conversation rather than an assumption either way.

**What we gain:** one codebase instead of two, one set of validation rules instead of two that drift,
no app store, no device provisioning, and it works on whatever handset the executive already owns.

### Making a website feel like an app

Six things, roughly in order of how much they matter:

1. **Bottom tab bar, not a hamburger.** `FieldLayout` replaces the sider with four fixed tabs —
   Home, Visits, Seed, Training. Four is the ceiling; five is cramped and six wants a "More" tab,
   which is where app navigation starts feeling like a menu again. This single change is most of
   the effect.
2. **Forms rise from the bottom edge.** `Sheet` renders an antd `Modal` on desktop and a 95%-height
   bottom `Drawer` on a phone, with full-width actions at the bottom where the thumb is. A centred
   dialog with a small × is the most recognisable "this is a website" signal there is. The three
   field forms now use it — no duplication, the same component both ways.
3. **Cards, not tables.** A `DataTable` on a phone is a horizontal scroll nobody uses; columns past
   the second are invisible. `FieldList` stacks cards, and the whole card is the tap target rather
   than a 24px button at the far right.
4. **`100dvh`, not `100vh`.** Mobile Safari's `vh` includes the browser chrome that hides on
   scroll, which leaves a bar-height gap at the bottom of every page. This is the single most
   common reason a responsive site looks broken on iOS.
5. **16px inputs.** iOS zooms the viewport when a focused input's font is under 16px and does not
   zoom back out. Second most common reason.
6. **Safe-area insets.** `env(safe-area-inset-bottom)` keeps the tab bar clear of the iPhone home
   indicator; without it the last tab sits half under the gesture bar. Plus momentum scrolling, no
   tap-highlight flash, no text selection on cards, and skeletons instead of spinners so the layout
   does not jump when data lands.

### Structure

`/field` is the only nested route tree in the app. `FieldLayout` renders the phone shell below
768px and **`AppLayout` above it** — on a wide screen these screens sit in the ordinary chrome with
the sider, because on a desktop that is simply better navigation and doing otherwise would be
styling for its own sake.

Every tab reuses the existing form modals and detail drawers. A second field-visit form would be a
second set of validation rules to keep in step with the DTO, and they would not stay in step.

**Contract changes:** none. No route, DTO or enum touched — this is entirely panel-side.

**Other developer needs to know (Ujjawal):**

- **`Sheet` and `useIsMobile` are general.** If any admin screen wants the same treatment later,
  swapping `Modal` for `Sheet` is a one-line change per form.
- **"Mine" filtering is client-side**, because `/field-visits`, `/seed-distribution` and
  `/training-sessions` take `farmerId` only. Fine today, wrong the moment A-12 lands — filtering
  one page rather than the whole set would silently under-report. **An `expertId` (or
  `conductedById` / `distributedById`) filter on those three endpoints is the proper fix**, and it
  is a small one.
- Nothing to run or migrate.

**Next:** WS2.5 — customers, price lists, orders — still wanting an A-13 answer.

---

## 2026-08-14 (late) — Raunak

**Did:** Started the field executive work — and to do it honestly I had to build the upload layer
first, which is WS4.1 and yours. Flagging that up front.

**The problem:** three endpoints take a `fileUrl` with the comment *"from your object storage"*, and
I checked — there are **zero upload endpoints in the whole API**. Not one `FileInterceptor`, no
multipart anywhere. So "attach a photo" meant "upload it to Drive yourself and paste a link", which
nobody standing in a field was ever going to do. A field executive's job is largely photographic;
without this the module is a notepad.

**Client has given us a Cloudinary account to use in the interim**, so the flow is unblocked without
waiting on A-04.

**`src/uploads/` — three files and a seam.** `StorageService` is an abstract class;
`CloudinaryStorage` implements it; `uploads.module.ts` binds one to the other. **Answering A-04 with
S3 or GCS later is a new class in that folder and one line in that module** — no screen, no
endpoint, no DTO changes. That was the point of not calling Cloudinary from the places that need a
file.

**No new npm dependencies.** Signed uploads are a documented REST call, and Node 20 has `fetch`,
`FormData` and `crypto` built in — so no `cloudinary` package to install, and nothing new in
`package-lock.json` for you to review. If you would rather use the official SDK later, it swaps in
behind the same interface.

**Uploads go browser → our API → Cloudinary, never browser → Cloudinary.** The direct-upload widget
would be less code but needs an unsigned preset, which is a public write endpoint on the media
account that anyone reading the bundle can post to. Signing server-side keeps the secret out of the
browser and means every upload has already passed `JwtAuthGuard`.

**New route (contract change):**

```
POST /uploads/:folder     any authenticated · multipart, field name "file"
                          folder: field-visits | training | inspections | farmers
                          → { url, key, mimeType, bytes, width?, height? }
```

`url` goes straight into the existing `fileUrl` DTOs unchanged — that is why none of them needed a
migration. Images (JPEG/PNG/WebP/HEIC) and PDFs, 10 MB cap, both configurable. SVG is deliberately
excluded: it is scriptable, and serving one from our own origin is an XSS vector.

Not role-restricted beyond "signed in", on purpose — the three endpoints that *consume* a `fileUrl`
are each guarded already, and that is where the authority belongs. Restricting here too would mean
adding a role every time another screen learns to take an attachment, and forgetting to would
produce a 403 with nothing explaining it.

**Panel — `/field`, "My Field Work".** The Agriculture Expert landing screen. The rest of the panel
is organised the way an administrator thinks, one screen per table; this one is organised around
the executive's day, which is three verbs: I visited a farm, I handed out seed, I ran a session.
Three buttons, then "what have I done lately" rather than "what exists in the system" — my visits,
my farmers, my handouts, my sessions.

It reuses the existing form modals rather than growing its own. A second field-visit form would be
a second set of validation rules to keep in step with the DTO, and they would not stay in step.

**Paste-a-URL is gone** from field visit documents and training materials, replaced by a real
drag-and-drop upload with progress. One `FileUploadField` component, shaped as a form control so
each call site is one line.

**Contract changes:** `POST /uploads/:folder` is new. Nothing existing changed.

**Other developer needs to know (Ujjawal):**

- **This is WS4.1 territory and I have entered it.** It is a small, well-fenced piece — one folder,
  one route, no schema change — but say if you would rather own it.
- **`.env` needs four new keys**: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`,
  `CLOUDINARY_API_SECRET`, `MAX_UPLOAD_BYTES`. `.env.example` documents them. Rounak has the values.
- **I could not verify the signature against the live API** — my sandbox blocks
  `api.cloudinary.com` at the network layer. The algorithm is the documented one and the
  canonicalisation is pinned by 7 tests, but **the first real upload on a machine with network
  access is the actual proof**. If it comes back "Invalid Signature", that is where to look.
- **7 tests** in `cloudinary.storage.spec.ts`. They assert the *string that gets hashed*, computed
  independently — a hard-coded digest would pass happily even if code and expectation were wrong
  together. Suite should now be **258**.
- **`/field-visits` has no `expertId` query parameter**, so "my visits" is filtered client-side.
  That is fine today and wrong the moment A-12 lands — filtering a page rather than the set would
  quietly under-report. A `expertId` filter on that endpoint would fix it properly.

**A-04 escalation issued:** `SVV_Balaji_A04_Storage_Decision_Note.md` — one page for Ravi. What is
blocked (nothing, now), what accumulates if it slips (migration cost, and client media sitting in a
vendor account), and a recommendation so the decision is a yes/no. It also raises the thing nobody
has asked yet: **retention and access policy for farmer KYC documents.** Aadhaar and PAN images are
personal data and that shapes access control, not just storage.

**Next:** WS2.5 — customers, price lists, orders — still wanting an A-13 answer. The offline
Agriculture Expert app (WS3.1) remains the right long-term answer for capture with no signal; this
screen is the portal half of the workflow the client actually described.

---

## 2026-08-14 (evening) — Raunak

**Did:** **A-05 is closed — the client has confirmed multigrain is in scope.** Removed the gate and
built the thing it was standing in for.

**The flag is gone rather than set to `true`.** A stale `.env` carrying `MULTIGRAIN_ENABLED=false`
on somebody's machine would have silently refused production runs with no clue as to why, and
`.env.example` now says so where the variable used to be.

**But removing the gate on its own would have been the wrong change,** and this is the part worth
reading. Approving a recipe fixed a ratio; nothing made that ratio true at production time. A 60/40
wheat-bajra blend could have been produced from 90% wheat, packed, labelled and sold as the
approved blend, and the system would have agreed with the label. That is a mislabelled-food
problem, not a data-quality one.

So `createProductionBatch` now enforces the blend on every MULTI_GRAIN run:

- **every grain in the formula must be present** — a three-grain blend made from two grains is a
  different product, not a rounding error;
- **each grain's share of the total input must be within `BLEND_TOLERANCE_POINTS` (0.5 pp)** of its
  recipe percentage.

Two decisions in there that are worth disagreeing with if you want to:

1. **Ratios are measured against total input, not planned output.** The recipe describes the mix
   going in; process loss applies to the mix as a whole and is only known at completion. So a run
   that inputs 1,020 kg against a 1,000 kg plan passes, as long as the proportions hold. Checking
   against the plan would fail honest runs.
2. **0.5 percentage points.** Tight enough that 60/40 cannot quietly become 65/35, loose enough to
   absorb drawing whole-ish quantities from stock — 5 kg of slack per grain on a 1,000 kg mix. It
   is a named constant, and the panel mirrors it with a comment pointing back here.

Crop names are matched case- and whitespace-insensitively. "Wheat" on the recipe and `"wheat "`
typed by a collection clerk in the field are the same grain, and blocking a legitimate run over a
trailing space would be the first thing anyone hit.

**The refusal names the fix**, not just the failure:

> The mix does not match recipe MG-ATTA: Wheat is 90.00% of the mix but the recipe says 60.00%
> (needs 600.00 of the 1000.00 total). Blends may drift by at most 0.5 percentage points.

**Panel — the blend worksheet.** `BlendPlanner.tsx` does the same arithmetic live while the run is
being set up: a row per grain showing the recipe percentage, the target quantity for the planned
output, what is in the mix so far, and the running share with a tick or a warning. The submit
button stays disabled until every grain is green, so an off-ratio run cannot be started rather than
being refused after the fact. Single-grain runs are untouched — there is no ratio to hold.

All the "disabled pending A-05" copy is gone. Where it sat on the recipe form, it now says what the
percentages actually commit you to: *once this version is approved, every run made from it has to
hold this ratio.*

**Contract changes:** none — no route, DTO or enum changed. `POST /production-batches` accepts a
MULTI_GRAIN recipe where it used to refuse one, and refuses an off-ratio mix where it used to
accept one. Behavioural, and worth a line in your notes.

**Other developer needs to know (Ujjawal):**

- **`MULTIGRAIN_ENABLED` no longer exists.** Drop it from your local `.env`; nothing reads it.
- **17 tests** in `blend-ratio.service.spec.ts` — exact match, tolerance boundary either side,
  missing grain, multiple batches of one grain, case/whitespace crop matching, and that the
  existing gates (unapproved recipe, QA-rejected batch, insufficient stock, reserved stock) still
  fire before the ratio check. Suite should now be **251** across 20 spec files. Still cannot run
  them here — no npm registry in my sandbox.
- **`completeProduction` still allows a negative `productionLoss`** when actual output exceeds
  planned. It mattered less when blends could not run; now that yields are the point of the
  feature, it is worth a look. Left alone — your call, your module.

**Workbook updated:** A-05 closed with the date and effect. Open actions 11 → 10, closed 2 → 3.
Weighted completion unchanged at **35.65%** — this closes a decision and completes a gated path
rather than adding new scope.

**Next:** WS2.5 — customers, price lists, orders. Still wants an A-13 answer before the order
screen is designed; `PATCH /customers/:id` already exists, so that screen gets edit for free.

---

## 2026-08-14 — Raunak

**Did:** Finished the job started last night — edit and delete on the transactional screens too.
**22 more endpoints**, again in your workstream, again because none existed. Every form on every
screen now opens pre-filled in edit mode; the create modal is reused rather than duplicated.

**The guard is per-record state here, not per-type** — which is the thing worth reading. A
transactional record stays correctable exactly as long as nothing downstream has relied on it:

| Record | Editable until | Deletable until |
|---|---|---|
| Agreement | a harvest inspection is raised against it | same |
| Seed distribution | always | always |
| Training session | always | attendance is marked |
| Field visit | always | always (takes its documents) |
| Procurement plan | it leaves DRAFT / SCHEDULED | an inspection is booked against it |
| Harvest inspection | a collection is recorded against it | same |
| Collection | the batch is cleaned, inspected, consumed or moved since receipt | same, plus: farmer unpaid, no later receipt that day |
| Raw material batch | — acts on its collection — | — acts on its collection — |

**New routes (contract change):**

```
PATCH  /agreements/:id                            SUPER_ADMIN, PROCUREMENT_MANAGER
DELETE /agreements/:id                            SUPER_ADMIN

GET    /seed-distribution/:id                     any authenticated
PATCH  /seed-distribution/:id                     SUPER_ADMIN, AGRICULTURE_EXPERT
DELETE /seed-distribution/:id                     SUPER_ADMIN

PATCH  /training-sessions/:id                     SUPER_ADMIN, AGRICULTURE_EXPERT
DELETE /training-sessions/:id                     SUPER_ADMIN
DELETE /training-sessions/:id/attendance/:farmerId  SUPER_ADMIN, AGRICULTURE_EXPERT
DELETE /training-sessions/:id/materials/:materialId SUPER_ADMIN, AGRICULTURE_EXPERT

PATCH  /field-visits/:id                          SUPER_ADMIN, AGRICULTURE_EXPERT
DELETE /field-visits/:id                          SUPER_ADMIN
DELETE /field-visits/:id/documents/:documentId    SUPER_ADMIN, AGRICULTURE_EXPERT

GET    /procurement-plans/:id                     any authenticated
PATCH  /procurement-plans/:id                     SUPER_ADMIN, PROCUREMENT_MANAGER, BRANCH_MANAGER
DELETE /procurement-plans/:id                     SUPER_ADMIN

PATCH  /harvest-inspections/:id                   SUPER_ADMIN, PROCUREMENT_MANAGER, QA_MANAGER
DELETE /harvest-inspections/:id                   SUPER_ADMIN
DELETE /harvest-inspections/:id/documents/:documentId  SUPER_ADMIN, PROCUREMENT_MANAGER, QA_MANAGER

PATCH  /collections/:id                           SUPER_ADMIN, PROCUREMENT_MANAGER
DELETE /collections/:id                           SUPER_ADMIN
```

New DTOs: `UpdateAgreementDto`, `UpdateSeedDistributionDto`, `UpdateTrainingSessionDto`,
`UpdateFieldVisitDto`, `UpdateProcurementPlanDto`, `UpdateHarvestInspectionDto`,
`UpdateCollectionDto`. All `PartialType(Create…)` except the last.

**`GET /batches` now includes `collection`** (id, receipt number, weights, rate, payment status).
The batches screen offers Correct and Delete, both acting on the collection, and without the
include that would be a round trip per row.

---

### `PATCH /collections/:id` is the one to look at

**This is the correction path the system had no answer for.** A weighbridge slip read as 500
instead of 50 currently means cancelling and re-collecting the harvest, which is worse than the
typo. It is also the only edit that reaches outside its own row: the net weight lives in four
places — the collection, the batch quantity, the warehouse stock line and the movement ledger.

So the update does all four in one transaction and writes an **`ADJUSTMENT` movement** carrying
the before/after and the reason the user typed. Your invariant — *stock is only ever mutated
inside a transaction that also writes a movement row* — is preserved rather than worked around.

`UpdateCollectionDto` deliberately excludes three fields, and the reasoning is in the file:

- **`inspectionId`** — unique relation. Repointing it leaves the original inspection looking
  uncollected while its batch still traces through it.
- **`warehouseId`** — stock moves between warehouses through transfer, which writes the ledger.
  Changing it here relocates stock with no entry, which is the exact drift the ledger prevents.
- **`collectionDate`** — encoded into the receipt and batch numbers, already printed on the
  farmer's copy. Changing the date makes them wrong rather than regenerating them.

**`DELETE /collections/:id` takes the batch, its stock line and its receipt movement with it**, in
one transaction — a batch without its collection has no farmer path and would sit in the warehouse
untraceable.

**And it surfaced a real bug of yours, which I have guarded rather than fixed.**
`generateReceiptNumber()` counts the day's receipts instead of using `SequenceService` beside it,
so deleting a receipt makes the *next* collection reuse its number — two farmers, two payments,
one receipt number, indistinguishable afterwards. Until that is fixed, `remove()` refuses when a
later receipt exists for the same day, with that explanation in the message. **One line to fix:**
`SequenceService.next(tx, 'RC', collectionDate)`. I have left it alone because it is the same
defect I flagged on 11 Aug and it is yours to close.

---

**Contract changes:** yes — the 22 routes above, plus the `collection` include on `GET /batches`.
Swagger annotated.

**Other developer needs to know (Ujjawal):**

- **49 more tests** in `collection-correction.service.spec.ts`,
  `procurement-maintenance.service.spec.ts`, `agreements.service.spec.ts` and
  `training.service.spec.ts` — the four-way weight correction, the untouched-batch guard, the
  collected-inspection lock, the in-progress plan lock. Suite should now be **234**. Still cannot
  run them here (no registry access in my sandbox) — please confirm on your machine.
- **The receipt counter, again.** See above. It now has a user-visible consequence rather than
  just a theoretical one.
- **`assertBatchUntouched` in `collection.service.ts` is reusable** and probably wants to move
  somewhere shared when you add order cancellation — "has anything downstream used this" is the
  same question there.

**Next:** WS2.5 — customers, price lists, orders — which still wants an A-13 answer before the
order screen is designed. `PATCH /customers/:id` already exists, so that screen gets edit for free.

---

## 2026-08-13 (late) — Raunak

**Did:** Added edit and delete to the master screens — and had to build the endpoints first,
because **the backend had no generic update route except `PATCH /customers/:id`, and no `@Delete`
route anywhere at all.** 14 new routes, 5 modules, in your workstream. Details below; shout if you
want any of it changed.

**The rule I applied, since "delete" is not one thing in a traceability system:**

| Kind of record | What the panel offers |
|---|---|
| Masters — branch, user, farmer, product, warehouse | Full edit, plus deactivate / reactivate |
| Anything, when genuinely unused | Real `DELETE`, refused with a reason the moment something references it |
| Traceability and ledger rows — batches, movements, inspections, consumption | No delete. Correction is a new record, the way `adjust` already works |

Deactivation is the routine action and delete is for entries created by mistake. That is stated in
the confirm dialogs, so the distinction is not folklore.

**New routes (contract change):**

```
PATCH  /branches/:id                 SUPER_ADMIN
PATCH  /branches/:id/active          SUPER_ADMIN     { isActive: boolean }
DELETE /branches/:id                 SUPER_ADMIN
GET    /branches?activeOnly=true                     (new query param)

PATCH  /users/:id                    SUPER_ADMIN
PATCH  /users/:id/status             SUPER_ADMIN     { status: UserStatus }
PATCH  /users/:id/password           SUPER_ADMIN     { password: string }
DELETE /users/:id                    SUPER_ADMIN
GET    /users?branchId=&status=                      (new query params)

PATCH  /farmers/:id                  SUPER_ADMIN, BRANCH_MANAGER, PROCUREMENT_MANAGER
DELETE /farmers/:id                  SUPER_ADMIN

PATCH  /products/:id                 SUPER_ADMIN
PATCH  /products/:id/active          SUPER_ADMIN
DELETE /products/:id                 SUPER_ADMIN
GET    /products?includeInactive=true                (new query param)

GET    /warehouses/:id               any authenticated
PATCH  /warehouses/:id               SUPER_ADMIN, BRANCH_MANAGER
PATCH  /warehouses/:id/active        SUPER_ADMIN, BRANCH_MANAGER
DELETE /warehouses/:id               SUPER_ADMIN
GET    /warehouses?includeInactive=true              (new query param)
```

New DTOs: `UpdateBranchDto`, `UpdateUserDto`, `UpdateUserStatusDto`, `ResetUserPasswordDto`,
`UpdateFarmerDto`, `UpdateProductDto`, `UpdateWarehouseDto`, and a shared `SetActiveDto` in
`src/common/dto/`. All are `PartialType(Create…)` so nothing new to validate.

**Two `GET` defaults changed, both non-breaking:** `/products` and `/warehouses` already filtered to
active only; they now accept `includeInactive` so the master screens can see and reinstate a
deactivated row. Without that, deactivating something hides it from the one screen able to bring it
back. `/branches` still returns everything by default and now accepts `activeOnly`, which is what
the pickers pass.

**`src/common/dependants.ts` is the piece worth knowing about.** Every relation in the schema is
RESTRICT, so a blocked delete would otherwise surface as `P2003 Foreign key constraint failed` —
true, and useless. `assertDeletable()` counts the referencing rows first and throws a 409 naming
them: *"Branch "Nagpur" cannot be deleted — 12 farmers, 3 warehouses and 1 user still reference it.
Deactivate it instead…"*. The panel shows that message verbatim, which is the whole point of
writing it carefully. Reuse it for customers and price lists in WS2.5.

**Guards worth reviewing, because they are the ones protecting against a locked-out system:**

- **A user cannot demote, deactivate or delete themselves**, and **the last active Super Admin
  cannot be demoted or deactivated by anyone.** Without the second one, two clicks leave nobody able
  to administer the system and recovery means a script against the database — which we have already
  done once this week.
- **Deactivating a user clears `refreshTokenHash`**, so a session they currently hold stops working
  rather than surviving until the token expires. Same for a password reset. For someone who has just
  left, that is the difference that matters.
- **An approved farmer can never be deleted** — the `SVV-YYYY-NNNNNN` code comes from an atomic
  per-year counter and is never reissued, so a printed agreement carrying it would resolve to
  nothing. The refusal names the code and points at INACTIVE / BLACKLISTED instead.
- **A branch with active users cannot be deactivated** — they would sign in with no branch context.
- **A warehouse still holding stock cannot be closed** — closing removes it from the transfer
  picker, so the stock would be stranded with no screen able to move it.

**Also fixed while I was in there:** `GET /users` now includes the `branch` relation (the list was
showing a raw uuid) and accepts `branchId` / `status` filters. That was the gap I raised on 12 Aug —
an ex-employee could not be deactivated at all.

**Contract changes:** yes — the 14 routes and 4 query params above. Swagger is annotated;
`/api/docs` is accurate.

**Other developer needs to know (Ujjawal):**

- **These are edits inside your workstream.** Everything follows the existing style — service holds
  the rules, controller is thin, `@Roles()` on every write. Nothing existing changed behaviour
  except the two `GET` defaults noted above, both additive.
- **57 tests added** across `dependants.spec.ts`, `branches.service.spec.ts`,
  `users.service.spec.ts`, `farmers-delete.service.spec.ts` and
  `warehouse-master.service.spec.ts` — the delete guards, the lockout guards and the refusal
  wording. Suite should now be **185**. I could not run them here (no registry access in my
  sandbox); please confirm on your machine.
- **The three stock-mutation races are still open** and now sit next to a delete button. Nothing I
  added makes them worse, but `warehouse.setActive` reads the stock count outside a transaction for
  the same structural reason `stockOut` does.

**Next:** the same treatment for the transactional screens — agreements, seed distribution,
training, field visits, procurement plans, harvest inspections and collections. Those need
edit-while-unconsumed rather than edit-always, so the guard is per-record state rather than per-type,
and I want your view on where the line sits before I build it.

---

## 2026-08-13 (evening) — Raunak

**Did:** Built WS2.4 — Zone 3, processing, QA and packaging. Six screens, 24 files. Panel is now
**22 of 25 screens**. `/trace` can resolve a real pack for the first time.

**Products (`/products`).** Master list with type, crop, HSN, GST and the two-price channel split
(B2B / B2C) that A-08 introduced. Both prices are shown side by side rather than one "price" column,
because the sales screens will filter by channel and a single figure would be ambiguous.

**Recipes (`/recipes`).** Create, approve, and a version drawer. The server's two hard rules are
enforced in the form before submit: SINGLE_GRAIN takes exactly one ingredient, MULTI_GRAIN takes two
or more whose percentages total 100 (±0.05). The running total is displayed live as you type, so you
find out at the third ingredient rather than on the error toast. Reusing a `recipeCode` mints a new
version rather than editing in place — the drawer makes that lineage visible, which matters because
a production run references the version it was made against.

**Cleaning & grading (`/production/cleaning`).** Records the step and shows the yield loss against
input quantity.

**Production batches (`/production`).** Create, start, complete, and a detail drawer showing
consumption per raw-material batch. The form only offers APPROVED recipes; once a recipe is chosen
the raw-material picker is filtered to that recipe's crops **and** to stock actually available in the
nominated warehouse, so you cannot compose a run the server will reject. Multigrain runs are blocked
at the OK button with the reason on screen (pending A-05).

**Quality inspections (`/quality`).** One form, three stages. The stage selection drives the target
picker, the parameter set and the consequence text; switching stage clears the other target ids
because the server requires exactly one. Per your 07-Aug note the gates are surfaced as hard stops:
selecting FAIL shows what it will do before you save — raw material FAIL rejects the batch
permanently, finished-goods FAIL withdraws release.

**Finished goods (`/packaging`).** Pack a completed run, release after QA, print the label, book into
stock. The pack form warns live when net weight × pack count exceeds what the run actually produced,
and says the server also counts what was already packed from that run. The label modal renders your
server-generated QR and barcode SVGs as-is — the panel never builds the traceability URL itself, so
the printed code and the server's idea of it cannot drift.

**Contract changes:** none. Front-end only.

**Other developer needs to know (Ujjawal):**

- **A-12 is still outstanding** and there are now 22 screens on the unpaginated shape. The adapter
  absorbs it, but the production and quality lists join the movement ledger as lists that grow
  monotonically on real data.
- **A-05 (multigrain production) now has a visible cost.** The recipe screen accepts multigrain
  recipes because the API does, then disables the production button for them. That is an obviously
  incomplete path for anyone demoing the panel.
- **A-13 still shapes WS2.5.** The remaining three screens are customers, price lists and orders.

**Next:** WS2.4 manual test pass, then WS2.5 — the last three screens.

---

## 2026-08-13 — Raunak

**Did:** Finished WS2.3 and built the traceability screen. Panel is now **16 of 25 screens**.

**Zone 2 — Procurement (5 screens).** Procurement plans, harvest inspections, collections, raw
material batches with an upstream trace drawer, plus the farm-to-fork trace screen.

The gates are visible in the UI rather than discovered through errors: the inspection form's farmer
picker is restricted to approved farmers only, and says so when the list is empty; the collection
form's harvest picker offers only APPROVED inspections that are not already collected; choosing a
non-APPROVED result shows a warning that it blocks collection permanently. Where an agreement is
linked, the rate field reads "leave empty to use the agreed rate of ₹X".

**Zone 2 — Warehouse (3 screens).** Warehouses with occupancy, batch-wise stock with all four
mutations, and the movement ledger.

One deliberate deviation worth knowing about: **the occupancy view does not always show your
`utilisationPercent`.** `warehouse.status()` sums `quantity` across batches ignoring `unit`, so a
warehouse holding both KG and QUINTAL reports a meaningless figure — and a percentage derived from
it looks authoritative while being nonsense. The drawer computes its own per-unit breakdown from the
stock rows and only draws the utilisation bar when every batch shares one unit; otherwise it says
why it cannot. If the API starts normalising units, that branch just stops being reached.

**Traceability screen (`/trace`).** Enter an `FG-` number and it renders the chain as steps, the
product and production cards, quality checks, and the farmers behind the pack with village, district
and GPS. Worth having ready for the staging demo. It currently resolves nothing because no finished
goods exist yet — WS2.4 fixes that.

**Contract changes:** none. Front-end only.

**Other developer needs to know (Ujjawal):**

- **A-12 was due today and has not landed** — no `src/common/pagination.dto.ts` yet. Sixteen screens
  are now built against the unpaginated shape. The adapter means nothing breaks, but
  `/warehouses/movements` in particular is append-only and never pruned, so it is the first list that
  will become unusable on real data. The proposal has the interceptor, the DTO and a migration path
  that keeps the smoke test green throughout.
- **The stock over-draw race is now reachable from the UI.** `stockOut`, `transfer` and `adjust` read
  available stock outside the transaction. With the warehouse screens live, a warehouse manager and a
  production manager drawing the same batch at once can drive the quantity negative, and the screen
  will faithfully display it. Client-side validation does not help — both checks happen before the
  commit.
- A-13 (order DRAFT state, finished-goods movement ledger, allocation history on cancel) shapes WS2.5.
  I would like an answer before I design the order screen.

**Workbook updated:** WS2.3 to 100% Complete on the Gantt, baseline and weekly progress. Weighted
completion **29.9% → 31.65%**.

**Next:** Zone 2 manual test (warehouse → collection → stock in → transfer → adjust → ledger), then
WS2.4 — products, recipes, cleaning & grading, production batches, quality inspections, finished
goods. That block is also what makes `/trace` resolve for real.

---

## 2026-08-12 — Raunak

**Did:** Finished Zone 1 in the panel, and fixed a trap in the seed script that cost me an hour.

**1. Zone 1 screens complete (WS2.2).** Agreements, seed distribution, training and field visits, all
on the shared layer from the previous session. Panel is now **8 of 25 screens** built: dashboard,
branches, users, farmers, agreements, seed distribution, training, field visits.

Notable bits: training attendance is a multi-select seeded with whoever is already marked, submitted
whole rather than diffed — safe because your `markAttendance` upserts. The field-visit form separates
*observed* from *advised*, because when a batch later fails inspection the question is always which
of the two was wrong. Both file-attachment spots state on screen that they are links only and why
(A-04), rather than leaving a mystery where an upload button should be.

Page size is **20** everywhere, per your call — `DEFAULT_PAGE_SIZE`, the size options, and the A-12
proposal so the backend default matches.

**2. Route-level code splitting.** The panel was importing every page statically, so the login screen
pulled in the whole admin app. Screens are now `React.lazy` with the Suspense boundary inside the
layout, so the shell stays put while a chunk loads. Vendor chunks split too. Not urgent, but it would
have been embarrassing at the staging demo.

**3. `prisma/seed.ts` — your file, changed. Please read this bit.**

The old script bailed at the top:

```ts
if (existing) { console.log('Super Admin already exists'); return; }
```

So changing `SEED_SUPER_ADMIN_PASSWORD` in `.env` and re-running the seed printed a success message
and changed nothing — the password is a bcrypt hash in `users`, and `.env` only supplies it at
creation. That is a very easy hole to fall into and it gives no signal at all; it cost me an hour of
looking in the wrong place. The seed now:

- bcrypt-compares the `.env` password against the stored hash and, when they differ, says so
  explicitly with instructions rather than reporting success
- resets the password when `SEED_RESET_PASSWORD="true"` is set, clearing `refreshTokenHash` so a live
  session cannot outlive the password it was issued under
- reactivates the admin if it is ever left non-`ACTIVE` or demoted — `AuthService` refuses any
  non-ACTIVE user, so that state locks everyone out of the panel with no route back through the UI
- creates the default branch independently of the admin. It used to sit *after* that early return, so
  a database with an admin but no branch was a dead end — farmers, users and warehouses all need one

**4. New utility: `npm run admin:password`.** Lists every user with role and status; with arguments
(`-- <email> "<password>"`) it sets a password directly, no `.env` involved. Also reports when the
password already matched, which points at a config mismatch rather than a credential problem. Worth
knowing about before UAT, since there is still no `PATCH /users/:id`.

**Contract changes:** none. `prisma/seed.ts` behaviour changed (above) and one npm script added.

**Other developer needs to know (Ujjawal):**

- **A-12 is the one blocking me.** Proposal is in `SVV_Balaji_A12_Pagination_and_Envelope_Proposal.md`
  — concrete shapes, the interceptor, the DTO, and a migration path where the panel and the smoke test
  both stay green while you go endpoint by endpoint. Target was 13 Aug. Everything left in WS2.3 is a
  list screen.
- Two traps flagged in that doc worth not discovering the hard way: the envelope interceptor must skip
  raw strings or the `qr.svg` endpoints break, and `findMany`/`count` must share a transaction or the
  last page vanishes under load.
- Still open from before: `GET /users` has no `branch` include, and there is no `PATCH /users/:id`.
- A-13 (order drafts, finished-goods movement ledger, allocation history on cancel) shapes the WS2.5
  screens. Not urgent this week.

**Next:** click through Zone 1 against real data end to end (register → approve → agreement → seed →
training → field visit), then the traceability screen, then WS2.3 procurement and warehouse.

---

## 2026-08-11 (late evening) — Raunak

**Did:** WS2.2 first pass — the shared front-end layer, then Branches, Users and Farmers as real
screens. 22 new files in `svv-balaji-admin/`. Farmers is the substantial one and is the pattern the
remaining ~18 list screens will copy, so it is worth a look before I repeat it.

**Architecture, agreed before building:**

- **Generic response envelope.** Screens are written against `ApiResult<T>` / `Paginated<T>`
  (`src/api/envelope.ts`), and adapters absorb the fact that the API currently returns bare arrays
  and objects. When the envelope lands server-side, one file changes and no screen does. Proposed
  shape is in that file's header — see A-12 below.
- **TanStack Query for all server state.** No `useEffect` fetching anywhere. Query keys live in one
  hierarchy (`src/api/queryKeys.ts`) so mutations can invalidate a resource without knowing which
  filter combinations are cached — ad-hoc key strings are how invalidation quietly breaks at twenty
  screens. Global `QueryCache`/`MutationCache` error handlers catch anything a screen forgets.
  Deliberate exception: `AuthProvider` stays outside the cache, since the session decides whether
  queries may run at all and routing it through would create a bootstrap cycle.
- **Validation mirrors your DTOs.** `src/validation/rules.ts` holds the patterns and cross-field
  rules in one place, each citing the backend rule it mirrors — GSTIN (copied verbatim from
  `customers.service.ts`), Aadhaar, PAN, IFSC, mobile, plus `netWeight <= grossWeight`,
  `effectiveTo > effectiveFrom`, `scheduledTo >= scheduledFrom`, `expiry > manufacturing`. One file
  to follow when a DTO changes.
- **Shared `DataTable`.** Loading, error-with-retry and empty states handled once. Pagination sits
  behind its own prop: client-side today, server-side the moment A-12 lands, with no screen edits.
- **Role guarding is centralised and action-level.** `src/auth/permissions.ts` maps every action to
  its roles, each entry citing the `@Roles()` decorator it mirrors, and `useCan()` / `<Can do="…">`
  consume it. Nothing relies on catching a 403. Every Phase 2–4 permission is registered already,
  so those screens have theirs waiting.

**Screens:** Branches (list + create). Users (list + create, role and branch pickers; the list is
gated on `USER_VIEW` and shows an explanation rather than firing a request that would 403). Farmers
— list with name/village/district/branch/status filters, registration form in four sections,
profile drawer pulling verification trail + agreements + seed distributions + field visits from the
single `GET /farmers/:id`, the verification workflow, and a printable QR/barcode view.

Three backend rules encoded in the farmer UI: `farmerCode` renders as "Not yet issued" rather than
an empty cell, the Verify action is hidden entirely for non-Super-Admins, and the ACTIVE option in
the status selector is disabled while `farmerCode` is null, since the API refuses it.

**Contract changes:** none. Front-end only.

**Other developer needs to know (Ujjawal):**

- **A-12 is now blocking real work, and it is two things, not one.** Alongside `page`/`limit`, I
  would like the response envelope settled in the same change — `{ data }` for a single object,
  `{ data, meta: { total, page, limit } }` for a list. My adapter already accepts both shapes, so
  you can land it endpoint by endpoint without breaking the panel or the smoke test at any point.
  Everything after Farmers is a list screen; the sooner this is fixed the fewer get built twice.
- **`GET /users` returns no `branch` relation**, unlike `GET /farmers`. The users table has to fetch
  all branches separately just to show a branch name. A `branch: { id, name }` include would remove
  that second request — small, and the same pattern farmers already uses.
- **No `PATCH /users/:id`.** There is no way to deactivate a user, change a role, or reset a
  password from the panel. Worth knowing before UAT: an ex-employee currently cannot be locked out
  except in the database.
- A-13 (order drafts, finished-goods movement ledger, allocation history on cancel) is still open
  and shapes the WS2.5 screens. No rush this week, but I would rather not design around a guess.

**Run:**

```bash
cd svv-balaji-admin && npm install && npm run typecheck && npm run dev
```

**Next:** the remaining Zone 1 screens — agreements, seed distribution, training, field visits — all
reusing the layer above. Holding them until Farmers has been reviewed, since they will copy its
shape.

---

## 2026-08-11 (evening) — Raunak

**Did:** Two things — closed the session gap in the backend, then started WS2.1.

**1. Auth session endpoints (backend — Ujjawal's workstream, logged here per CLAUDE.md).**
`/auth/login` was the only route, but it minted a refresh token and stored its hash with nothing
able to spend it. With a 15-minute access token that meant every panel session died after a quarter
of an hour with no way back, so the panel could not be built around it. Added:

- `POST /auth/refresh` — verifies the signature *and* the stored hash, then **rotates**: issues a
  new pair and stores the new hash, so a refresh token is spendable exactly once. Replaying a
  rotated-away token ends the session outright rather than reissuing, since that is either theft or
  a broken client.
- `POST /auth/logout` — clears `refreshTokenHash`. The already-issued access token stays valid until
  it expires; that is the accepted trade-off of stateless JWTs and why the access lifetime is short.
- `GET /auth/me` — role, status and branch for the signed-in user. The panel calls it on boot to
  build navigation; login's payload does not carry the branch.

Token issuance is now a single private `issueSession()` that both login and refresh go through, so
the two cannot drift apart in claims or lifetime. Added `auth.service.spec.ts` — **15 tests**
covering rotation, replay detection, logout invalidation, suspended users, and that no route leaks
`passwordHash` or `refreshTokenHash`. Suite should now be **128**.

**2. Admin panel scaffolding (WS2.1)** — new `svv-balaji-admin/` alongside the backend. Vite +
React 18 + TypeScript + Ant Design, per the roadmap. Working end to end against the live API: login,
boot-time session restore, single-flight token refresh, sign-out, role-filtered navigation across
all 22 screens, and route-level role guards. Screens themselves are placeholders that state what
each will do and which routes it drives — so the shell is demonstrable to the client now, and WS2.2
starts from the contract rather than from Swagger.

**Contract changes:**

| Method | Route | Auth | Notes |
|---|---|---|---|
| POST | `/auth/refresh` | none | Body `{ refreshToken }`. Returns the same shape as login. **Rotates** — the token sent in is invalidated. |
| POST | `/auth/logout` | Bearer | Clears the stored refresh hash. Returns `{ success: true }`. |
| GET | `/auth/me` | Bearer | `{ id, email, fullName, phone, role, status, branchId, branch, createdAt }`. |

New DTO `RefreshTokenDto` in `src/auth/dto/refresh.dto.ts`. No schema change, no migration.

**Other developer needs to know (Ujjawal):**

- **Refresh rotation means clients must serialise refreshes.** Firing several concurrent refreshes
  with the same token logs the user out — the second one is a replay by definition. The panel does
  this with a shared in-flight promise (`refreshOnce()`); the mobile apps will need the same.
- **One session per user, and I did not change it.** `User.refreshTokenHash` is a single column, so
  signing in on the panel ends that user's session on their phone. Fixing it properly needs a
  sessions table and a migration, which is your call and your workstream — flagging rather than
  doing.
- **I verified the migration chain.** Your note said the Phase 4 SQL was hand-written without
  Postgres and might report drift. I applied all five migrations to a clean Postgres 16: they apply
  cleanly, produce 36 tables matching the 36 models, 20/20 enums, no column drift, 75 FKs, 53 unique
  indexes. That caveat can be closed.
- **Pagination is the thing I most need from you.** Every list endpoint is an unbounded `findMany`.
  I am about to build ~20 list screens; if we agree a page/limit + `{ data, total }` shape now, they
  get built once. If it lands later, all of them get reworked. This is the highest-leverage small
  change on the backend right now.
- **Three Phase 4 questions that shape screens I am about to draw**, in order of how much they cost
  me: (a) `OrderStatus.DRAFT` is unreachable — `create()` hardcodes `PLACED`. Should the order screen
  offer a draft, or do I hide the state? (b) `FinishedGoodsStock` has no movement ledger, unlike raw
  material — nothing records who stocked, allocated or dispatched a pack batch. (c) `cancel()` hard
  deletes `OrderAllocation` rows, so a cancelled PACKED order loses the record of what was reserved
  against it.
- Two lower-priority ones from reading Phase 2 and 4: `generateReceiptNumber()` in
  `collection.service.ts` still uses `count()` rather than the atomic counter beside it (your new
  `SequenceService.next(tx, 'RC', …)` would fix it in a line), and `stockOut`/`transfer`/`adjust` in
  `warehouse.service.ts` read available stock *outside* the transaction, so concurrent withdrawals
  can drive quantity negative despite the README's invariant.
- Docs gone stale: the README's Testing section still says "42-check, Phase 0 + Phase 1" (actual:
  113 tests, 32 smoke steps through Phase 4), and `SVV_Balaji_Testing_Guide.md` still leads with the
  long-resolved Prisma 7/5 mismatch.

**Run before anything else:**

```bash
cd svv-balaji-backend && npm test        # 128 expected
cd ../svv-balaji-admin && npm install && npm run dev
```

**Next:** WS2.2 — farmer management and master data screens, starting with farmers (list, register,
verification workflow, traceability codes). Holding off on list-heavy screens until the pagination
shape is agreed.

---

## 2026-08-11 (afternoon) — Ujjawal

**Did:** Built the first half of Phase 4 — WS1.6 (channel pricing engine) and the order half of
WS1.5 — now that Decision 1 has unblocked it. Three new backend modules: `customers`, `pricing`,
`sales`. 5 new Prisma models, 5 new enums, one migration. 48 new unit tests; full suite is
**113 passing**, build and lint clean.

**⚠️ Run this before anything else:**

```bash
cd svv-balaji-backend
npx prisma migrate dev          # applies 20260811120000_phase4_sales
npm test                        # 113 tests
./smoke-test.sh                 # now covers steps 25-31, both channels end to end
```

The migration SQL was hand-written and has not been applied against a live database yet — it was
written in an environment without Postgres. If `migrate dev` reports drift, trust Prisma and let it
regenerate, then commit the corrected file.

### Contract changes — read this if you are building screens

**New enums** (`@prisma/client`): `SalesChannel` (B2B | B2C), `CustomerType` (DISTRIBUTOR |
RETAILER | INSTITUTIONAL | CONSUMER), `CustomerStatus`, `PaymentTerms` (PREPAID | CREDIT_7 |
CREDIT_15 | CREDIT_30 | CREDIT_45), `OrderStatus` (DRAFT → PLACED → CONFIRMED → ALLOCATED → PACKED
→ DISPATCHED → DELIVERED, plus CANCELLED).

**New models:** `Customer`, `PriceList`, `Order`, `OrderItem`, `OrderAllocation`.

**New routes** (all under `/api/v1`, documented at `/api/docs`):

| Method | Route | Notes |
|---|---|---|
| POST | `/customers` | B2B requires GSTIN; B2C rejects GSTIN, credit and an assigned executive |
| GET | `/customers` | filters: `channel`, `type`, `status`, `branchId`, `search` |
| GET | `/customers/:id/credit` | limit, exposure, headroom — the same check orders run |
| PATCH | `/customers/:id`, `/customers/:id/status` | channel cannot be changed after registration |
| POST | `/price-lists` | dated rule per product + channel (+ optional customer type, qty break) |
| GET | `/price-lists/resolve` | `?productId&channel&customerType&quantity&on` → the rate and why |
| GET | `/price-lists/product/:id/comparison` | both channels side by side — for the product master screen |
| POST | `/price-lists/:id/supersede` | the only supported way to change a price |
| POST | `/orders` | prices every line in the customer's channel and freezes it |
| GET | `/orders` | filters: `channel`, `status`, `customerId`, `warehouseId`, `from`, `to` |
| GET | `/orders/number/:orderNumber/traceability` | order → batches → production → farmers |
| PATCH | `/orders/:id/confirm` · POST `/orders/:id/allocate` | allocate = batch-wise picking |
| PATCH | `/orders/:id/pack` · `/dispatch` · `/deliver` · `/cancel` · `/payment-status` | forward-only lifecycle |

Order numbers are `SO-YYYYMMDD-NNN`. Customer codes are `CUST-B2B-000001` / `CUST-B2C-000001` —
the channel is in the code because operations staff read these aloud on the phone.

**Other developer needs to know (Raunak):**

- **Product screens now need two prices, not one.** `GET /price-lists/product/:id/comparison`
  returns the B2B and B2C rates side by side, which is the shape the product master screen wants.
- **Price fields must not be editable in place.** A price is changed by calling `supersede`, which
  closes the old rule and opens a new one. If the UI lets someone overwrite a rate, historical
  invoices stop reproducing. Render it as "change price from [date]", not as a text box.
- **Customer forms are channel-dependent.** Pick the channel first, then show the rest: B2B gets
  GSTIN (mandatory), credit limit, payment terms and an executive picker; B2C gets none of those.
  The API will reject the wrong combination with a readable message — surface it verbatim.
- **Order screens need a channel column and filter.** Channel is stamped on the order and never
  changes.
- **Allocation is a server-side action, not a form.** `POST /orders/:id/allocate` picks the batches
  itself, first-expiry-first-out, from QA-released stock only. The response lists which batches were
  taken, which is what the picking slip should print.
- **Statuses are forward-only.** Disable buttons rather than letting the API refuse — the allowed
  next states are in `ALLOWED_TRANSITIONS` in `sales.service.ts`.

**Not built yet in Phase 4:** invoicing (waiting on the GSP vendor and credentials, A-11), the
dispatch module proper (vehicle, driver, route, POD), and delivery tracking. Consumer-facing
endpoints (accounts, cart, checkout) are deliberately untouched pending A-10.

**Next:** GST invoice generation, structured so the GSP call slots in without a refactor; then the
dispatch and delivery modules.

---

## 2026-08-11 (morning) — Ujjawal

**Did:** Received and recorded three client decisions. Created this log, `PROJECT_STATE.md` and
`CLAUDE.md` so both developers and their agents work from shared written state instead of
separate chat histories. Updated the client workbook (Gantt, baseline, weekly progress, action
tracker) to reflect the new scope.

The decisions:

1. **Sales channels — both B2B and B2C, with different pricing per channel.** This is Option B
   from the decision memo, above the signed B2B-only SOW. WS1.5 is unblocked but the scope has
   grown: consumer app/website, consumer accounts, cart, online payments and B2C invoicing all
   come in. New action A-10 raised to get cost and timeline agreed in writing before the consumer
   workstream starts.
2. **GST — approved to use a GST Suvidha Provider** rather than managing compliance in-house.
   Our recommended option. WS4.4 unblocked, pending vendor choice and credentials (A-11).
3. **Farmer training — no farmer app.** The Agriculture Expert visits the farm in person, runs
   the training, and logs the entry into the portal afterwards. Everything is stored server-side
   against the farmer record. Confirms existing scope; no rework needed.

**Contract changes:** none yet. The Phase 4 sales models are being designed now — `Order` will
carry a `channel` enum (`B2B` / `B2C`), and pricing moves to a `PriceList` table keyed on
`(productId, channel, effectiveFrom)` rather than price columns on `Product`. Will log the exact
shapes here once the migration lands.

**Other developer needs to know (Raunak):**

- **Nothing blocks WS2.1.** Auth, RBAC and all Phase 1–3 endpoints are live and documented at
  `/api/docs`. Start the admin panel scaffolding now.
- **Training screens are staff-facing, not farmer-facing.** Design them for an executive typing up
  a visit they just made — no farmer login exists or is planned.
- **The Agriculture Expert app must work offline.** The executive is standing in a field with bad
  signal. Capture locally, sync on return.
- **Sales and customer screens (WS2.5) now need a channel dimension.** Order lists filter by
  channel; product screens show two prices, not one. Worth knowing before you design the master
  data screens, since the product form changes.

**Next:** WS1.5 sales module — channel-aware order and pricing model, then batch-wise picking and
packing against Phase 3 finished-goods batches.

---

## 2026-08-08 — Ujjawal

**Did:** Issued the weekly progress report and the accompanying workbook (Gantt chart, proposed
schedule baseline, weekly progress, action tracker). No formal baseline existed at project
commencement, which is why variance reporting could not be presented previously — a proposed
18-week, 29-activity baseline was submitted for client approval (A-01).

**Contract changes:** none.

**Other developer needs to know:** owner assignments are in the baseline — WS2.x and WS3.1–3.2 are
Raunak's, from Week 4.

**Next:** chase the four outstanding client decisions.

---

## 2026-08-07 — Ujjawal

**Did:** Completed backend Phase 3 (processing, recipes, quality control, packaging, finished
goods) ahead of plan. Full farm-to-fork traceability now resolves end to end: scanning a finished
pack returns the production run, the raw material batch, and the individual farmer with village,
district and farm location, plus every quality check the batch passed.

Issued `SVV_Balaji_Client_Decision_Memo.md` covering the four decisions blocking Phase 4.

**Contract changes:** Phase 3 modules added — products, recipes, production, quality, packaging.
See `/api/docs`.

**Other developer needs to know:** quality gates are enforcing, not advisory. A failed raw-material
inspection blocks that batch from entering production; a failed finished-goods inspection blocks
dispatch. The UI must surface these as hard stops with a clear reason, not as warnings.

**Next:** Phase 4, once the sales channel decision arrives.

---

## 2026-08-04 → 08-06 — Ujjawal

**Did:** Backend Phases 0–2. Foundation (auth, RBAC across 9 roles, Swagger, Docker, CI), farm
sourcing (farmer registry, `SVV-YYYY-NNNNNN` traceability ID generated atomically on approval,
agreements, seed distribution, training, field monitoring, QR/barcode generation), and procurement
(planning, harvest inspection, raw material collection, `RM-YYYYMMDD-NNN` batching, warehouse
stock and movement ledger).

**Contract changes:** initial API surface established.

**Other developer needs to know:** the QR code encodes a **public traceability URL, not raw data**.
Packaging is printed once and cannot be reissued, so pointing at a URL means linked information
(farm details, process video) can change later without a reprint. Do not change this.

**Next:** Phase 3 processing and packaging.

## 2026-09-21 — Raunak (agent session) — Orders pages show real data only
- **Admin**: `OrdersPage`, `OrderDetailDrawer` and `B2BOrdersPage` no longer use `MOCK_ORDERS` / `MOCK_B2B_ORDERS`. Each row/drawer renders the order's own customer, phone, address snapshot, items, payment mode, node, batches → raw lots → farmers, event timeline, rider/AWB and invoice preview. New `pages/sales/OrderDetailParts.tsx` holds the shared blocks. Values the system does not record (gross/tare weight, cartons) show "Not recorded" / "—".
- **B2B page**: now loads `GET /orders?channel=B2B`; fake local status dropdown replaced by a read-only tag (transitions run through the drawer's real actions); city filter built from real cities; PO number column replaced by GSTIN (Order has no PO field).
- **Backend** (`sales.service.ts`): `findAll` also returns customer phone, item name snapshots, shipment; `findOne` returns allocation→batch→production→raw lot→farmer/supplier chain, FG QA sign-off and order `events`. No route/DTO change.
- **Still placeholder**: invoice preview header company GSTIN/FSSAI text (real company details pending, see A-11).

## 2026-09-21 — Raunak (agent session) — Auto-inward stock on QA release
- **Behaviour**: `PATCH /quality-inspections/release/:fgBatchId` now, in ONE transaction, sets `qaReleased`, upserts `FinishedGoodsStock` (+`packCount`) at the target node and writes a `StockMovement` `PRODUCTION_INWARD`, `reference = QA_RELEASE_AUTO`. Target node = optional body `warehouseId` → the production run's warehouse → the branch's only central depot; otherwise the release is refused (never guesses). Idempotent: a re-release (e.g. after a withdrawn release) never inwards twice (ledger row is the key). The existing route was kept (no `/batches/:id/qa-status` alias) because the admin app and e2e scripts call it.
- **Schema**: migration `20260921140000_auto_inward_on_qa_release` — enum `StockMovementType.PRODUCTION_INWARD`, `stock_movements.reference`.
- **Manual stock-in** (`POST /finished-goods/:id/stock`) stays for corrections but is refused if it would push stocked total above `packCount`.
- **New**: `POST /finished-goods/:id/transfer` (depot → outlet; only unreserved packs; `TRANSFER` ledger row). Needed because auto-inward puts all packs at one node.
- **Scripts**: e2e-checkout/loyalty/recall updated (no manual stock-in; transfer to outlet); `e2e-reconcile.mjs` counts `PRODUCTION_INWARD`/`TRANSFER` in the ledger. Admin/shared: `PRODUCTION_INWARD` movement type + colour.
- **Note for whoever owns `prisma/seed-storefront-stock.ts`**: the 9 `FG-20260921-STOCK-00x` batches it created have no production/raw/farmer chain and no ledger rows, so 3 reconcile invariants report them. Not touched.

## 2026-09-21 — Raunak (agent session) — Storefront login/logout, sessions, one-time referral
- **Customer** = sign-in only (mock OTP `123456`): first successful verify of an unknown number creates the customer (and is the ONLY time `referralCode` is looked at); an existing number is a plain login — a supplied code is ignored and not even validated. Response now carries `isNewAccount`. DB backstop: `referrals.refereeId` is unique.
- **Retailer** = existing signup (`register-retailer`, referral honoured at approval) + login. `POST /storefront/auth/otp/verify` now REQUIRES `audience: CUSTOMER | RETAILER` (breaking for callers — customer app and e2e scripts updated). RETAILER login never creates an account; each audience refuses the other's numbers (checked before the OTP is consumed). `otp/request` accepts an optional `audience` for the same up-front refusal.
- **Sessions**: new table `customer_sessions` (migration `20260921150000_customer_sessions`). Access + refresh tokens carry `sid`; `CustomerJwtStrategy` re-reads the session on every request, so logout, expiry, refresh-token reuse or a suspended account end access immediately (previously a logged-out access token lived up to 30 min). One row per device; refresh rotates within the session.
- `POST /storefront/auth/logout` (refresh token in body and/or Bearer; works with an expired access token; idempotent), new `POST /storefront/auth/logout-all`.
- **Two latent bugs fixed on the way**: refresh tokens were bcrypt-hashed (bcrypt only reads 72 bytes — a JWT's first 72 bytes are identical for every token of a session, so a rotated/replayed token could not be told apart) → now SHA-256 + `jti`; OTP consume is now atomic (double-submit can't use one code twice). Customer app logout now captures the tokens before clearing them (the server call used to go out unauthenticated).
- Tests: `storefront-auth.service.spec.ts` (+7), `e2e-auth-flow.py` (new; added to `e2e-all.sh`) — covers new vs existing customer, referral once, retailer signup/login, audience refusal, logout/logout-all/rotation/replay/expiry.

## 2026-09-21 — Raunak (agent session) — Customer profile area: real per-customer data
- **Removed** the demo Customer/Retailer view switchers (Profile, Product detail) and `switchRole`; role comes only from the signed-in account.
- **Wishlist is real**: table `customer_wishlist_items` (migration `20260921160000_customer_wishlist`), `GET /storefront/wishlist`, `PUT|DELETE /storefront/wishlist/:productId` (customer JWT; idempotent). Wishlist page = saved ids joined to the live catalogue (current price/stock); product-page heart and cart "Save for later" write to it (guests are sent to sign in).
- **Profile numbers** (orders, addresses, coupons, reward points) now come from the account's own APIs (`useAccountStats`, loyalty). `GET /storefront/auth/me` also returns `memberSince`, saved business address, and for retailers `creditLimit` / `creditUsed` (open CREDIT orders).
- **Wallet**: there is no rupee wallet in the system, so the fake "Desi Wallet ₹" is gone: customers see Desi Rewards points; `/wallet` redirects customers to `/loyalty`, and for retailers it is now the real credit position (limit / outstanding / available) + their own recent orders.
- Removed remaining demo strings (Rahul Sharma, Sri Balaji Provision Store, 98765…, fake field rep, fake ₹ amounts, "2 Active Mandi Deals").
- Not changed: HomePage still imports `mock/homeMockData.ts` for non-account content; retailer "Mandi Saved" savings figure was dropped (no data source).

## 2026-09-24 — Raunak (agent session) — SECURITY: malware loader removed again (3rd time)
- **What**: commit `eacc146` (2026-09-18, message "chore: remove leftover poisoned-skeleton launch.json") re-added the same loader Ujjawal purged in `18a87f4`: `public/fonts/fa-solid-500.woff2` (obfuscated Node.js, now ~27KB), hidden `folderOpen` task in `.vscode/tasks.json`, `task.allowAutomaticTasks: true`, poisoned `public/fonts/README.md`, and a NEW trigger — `shared/package.json` `"preinstall": "node dist/setup.js"` (setup.js not present yet).
- **Fix**: `d372136` removes all of it and restores `settings.json` / `shared/package.json` to their pre-`eacc146` state (`allowAutomaticTasks: "off"`). Pushed to `origin/main`. No git hooks or other install hooks found.
- **Ujjawal — action needed**: do NOT pull/merge or push from any clone/branch older than `d372136`; it will bring the loader back. Before any merge, check it doesn't stage `.vscode/tasks.json`, anything under `public/fonts/`, or a `pre/postinstall` script. The payload is still in git history (a `filter-repo` purge + force-push, as on 2026-09-07, is your call).
- **Machines**: any machine that opened this folder in VS Code since 2026-09-18 should be treated as compromised — rotate GitHub/npm/cloud tokens, `.env` secrets and saved browser logins from a clean device.

## 2026-09-25 — Raunak (agent session) — Customer order-support chat: responsive layout
- `svv-balaji-customer/src/pages/OrderSupportPage.tsx` (`/orders/:orderId/support`) re-laid out; chat flow/ticket logic unchanged. Styles are `.osp-*` classes at the end of `src/styles.css`.
- Phone (<768): full-screen chat (header, order strip, scrolling messages, composer with safe-area padding). Tablet: centred chat card fitted to the viewport. Desktop (>=992): order summary / recent-orders sidebar + chat card.
- UI: typing indicator, only the latest option set is clickable, multi-line composer (Enter sends, Shift+Enter newline). No API/DTO changes.
- Admin `svv-balaji-admin/src/pages/support-tickets/SupportTicketsPage.tsx` redesigned as a single inbox workspace (list | conversation, fitted to viewport). Removed the 4 stat cards (duplicated the status counts); status filters are now pills in the list header, plus a client-side "Needs reply" filter. Quick replies moved into a dropdown; message day dividers; master/detail with a back button below the `lg` breakpoint. Same hooks/API, no contract change.

## 2026-09-25 — Raunak (agent session) — Field app: field report (FRD 12.7), farmer profile (7.3), planned visits (12.1), farmer search filters (7.4)

**Contract changes — Ujjawal please read.** All additive; nothing existing changed shape.
- **Migration `20260925073453_field_visit_plans`** — new table `field_visit_plans` + enum `FieldVisitPlanStatus` (PLANNED/COMPLETED/CANCELLED). No existing table altered. Run `npx prisma migrate deploy && npx prisma generate`, then restart the API. (Applied to Raunak's local DB already.)
- **New routes** `POST/GET /field-visit-plans`, `GET/PATCH/DELETE /field-visit-plans/:id`, `POST /field-visit-plans/:id/cancel`. Guarded by the existing `fieldVisits.view/create/edit/delete` keys — no new permission keys, so no A-14-style grant needed. Branch-scoped like field visits.
- **New route** `GET /field-visits/:id/report` (`fieldVisits.view`) — FRD 12.7 report: harvest outlook (yield vs contract, days to harvest, stage NOT_READY/APPROACHING/READY/OVERDUE), risk level + flags, next steps for procurement and production, trend vs previous visit, land, agreement, evidence. Derived on read from existing records (not stored), so it always matches the visit. Logic is a pure function in `field-monitoring/field-report.ts`; calendar days are IST.
- `POST /field-visits` accepts optional **`planId`**: completes that plan (PLANNED, same farmer) in the same transaction. Not accepted on PATCH. `DELETE /field-visits/:id` now reopens a plan the visit had completed.
- `GET /training-sessions` accepts optional **`farmerId`** (sessions the farmer attended).
- Farmer/user/branch delete guards now also count planned visits (clear 409 instead of a raw FK error).

**Field app (`svv-balaji-field`)**
- **Farmer profile** (Farmers tab → new *Profile* button): overview (personal, address+GPS, farm, bank — Aadhaar/PAN/account masked), FRD 7.6 performance breakdown, verification history; tabs for crop history (merged across registration/agreements/seed/visits/plots/inspections/collections), visits (planned + logged with per-visit report), seed, training, agreements, procurement & payments, land. Each tab only loads if the user holds that module's view permission. Card tap still opens land mapping, as before.
- **Search filters**: crop, district, state, status, min quality rating (server-side, the API already supported them) — inline row on desktop, "Filters" bottom sheet on phones, removable chips. Existing name search and All/Waiting/Approved/No-location quick filters unchanged. Cards show the ★ rating.
- **Planned visits**: Visits tab has Logged (default, unchanged) / Planned; plan, reschedule, cancel (with reason), *Start visit* opens the visit form prefilled and completes the plan. Plans appear on Home's "What needs doing" (a farmer with a plan no longer also gets a follow-up nag).
- **Field report** opens automatically after any new visit is saved, and from the visit drawer / profile. Print / Save PDF. Admin panel's field-visit drawer also has a *Field report* button (shared `FieldReportView`) for procurement/production.
- Fixed on the way: prefill values for a new visit were being dropped (modal mounts lazily) — now passed as `initialValues`.

**Verified**: backend tsc + 23 new unit tests (report rules, plan lifecycle, visit↔plan completion/reopen); full suite 525 pass, 7 fail — all in `customers.service.spec.ts`, pre-existing (its tx mock has no `customerAccount`). Live API run on a second instance: 23/23 checks incl. existing visit/list/delete/training/search. Real headless-Chrome pass on the field app (desktop + phone): 15/15 incl. plan → start visit → record → report auto-opens → plan completed. All test data cleaned up. field/admin/customer tsc clean; field `vite build` OK.

**Note:** Prisma generate hit EPERM because the running API held the query-engine DLL; the locked file was renamed to `node_modules/.prisma/client/query_engine-windows.dll.node.locked-*` — safe to delete once the API is restarted.

## 2026-09-25 (later) — Raunak (agent session) — Field app gaps: family details, seed stock (FRD 10.2), harvest-inspection roles (FRD 5.3/5.6/13.4)

**Contract changes — Ujjawal please read.**
- **Migration `20260925090124_seed_stock`**: new tables `seed_stock`, `seed_stock_movements`, enum `SeedStockMovementType`; **one change to an existing table**: nullable `seed_distributions.seedStockId` (FK, SET NULL). Existing handouts stay NULL = "not from stock".
- **Migration `20260925090500_harvest_inspection_roles_frd`** (data only): removes `harvestInspections.create/edit/delete` from AGRICULTURE_EXPERT and grants `harvestInspections.view` to BRANCH_MANAGER. Registry defaults changed to match (create/edit = PM, QA; view = PM, QA, BM, AE). Super Admin can still change it in Roles & Permissions.
- **New permission group `seedStock`**: `seedStock.view` (BM, PM, AE, WM), `seedStock.manage` (BM, PM, WM). Backfilled to configured roles on boot (A-14 mechanism, verified).
- **New routes** `GET/POST /seed-stock`, `GET/PATCH/DELETE /seed-stock/:id`, `POST /seed-stock/:id/receive`, `POST /seed-stock/:id/adjust` (signed qty, reason required). Branch-scoped.
- `POST /seed-distribution` accepts optional **`seedStockId`**: deducts the lot in the same transaction (refuses overdraw, withdrawn/expired lots, lots at another branch than the farmer) and copies name/variety/batch/unit from the lot. PATCH moves only the difference / between lots; DELETE returns the seed. Without `seedStockId` behaviour is unchanged. List/detail now include `seedStock`.
- Branch and user delete guards also count seed stock (lots / movements).

**Why a new ledger and not WarehouseStock**: `warehouse_stock`/`stock_movements` hold farmer produce (raw-material and FG batches) and feed the traceability chain and stock reconciliation; seed is a company input going the other way. Same rules though: balance only changes with a movement row, conditional decrement so concurrent handouts can't go negative.

**UI**
- Field registration form now has **Family details** (FRD 7.1; backend/admin already supported it) — create and edit.
- Seed handout form (field **and** admin, shared `SeedLotField`): "Issue from seed stock" picker showing availability; picking a lot locks name/variety/batch/unit and validates quantity. Field Seed tab shows the branch's stock and tags handouts "From stock".
- New admin screen **Farm Sourcing → Seed Stock**: receive lot, receive more, adjust/write-off with reason, withdraw/restore, delete (only if nothing issued), per-lot ledger naming the farmer on each handout.
- Field Inspect tab / Home for a view-only role: read-only notice, no inspect/edit actions (previously a past inspection opened the edit form without checking `harvestInspections.edit`).

**Verified**: 9 new unit tests (deduct, overdraw, cross-branch/expired/withdrawn, edit difference, move lot, delete returns, stock-less unchanged); full suite 534 pass / 7 fail — the pre-existing `customers.service.spec.ts` ones. Live API on a second instance: 27/27, including a real temporary AGRICULTURE_EXPERT user (inspections view 200, create/edit 403; seed stock view 200, receive 403; can issue from stock). Headless Chrome: field 12/12, admin 6/6. All test data (lots, handouts, temp users) removed; test farmer's family details restored to NULL.
- **Field app navigation (same day, later):** Inspect tab and its page removed from `/field` (`InspectionsTab.tsx`, `HarvestInspectionFormModal.tsx` deleted) — with FRD 13.4 roles it was read-only for the Agriculture Expert. Bottom bar is now Home · Farmers · Visits · **Seed & Inputs** (`/seed`, with a seed & agri-input summary: handouts, farmers reached, from-stock share, quantity per input) · More. `/more/seed` → `/seed` and `/inspections` → `/` redirects for old links. Home's harvest-due reminders stay ("Open farmer"). Inspections are still recorded in the admin panel, and a farmer's inspection history is still in the field farmer profile. No API change.

## 2026-09-25 (latest) — Raunak (agent session) — Seed Source on handouts; full seed stock ledger

**Contract changes — Ujjawal please read.** Migration **`20260925094058_seed_source_and_ledger_types`**: enum `SeedSource` (COMPANY_STOCK, EXTERNAL); nullable `seed_distributions.seedSource`; `SeedStockMovementType` + WRITE_OFF, TRANSFER_OUT, TRANSFER_IN, LOT_UPDATE; `seed_stock_movements.relatedSeedStockId`. Backfill: handouts with a lot → COMPANY_STOCK; handouts without a lot stay **NULL = "source not recorded"** (deliberately not assumed EXTERNAL).
- `POST /seed-distribution` now **requires a source**: `seedSource: COMPANY_STOCK` + `seedStockId` (deducted), or `seedSource: EXTERNAL` with no lot (nothing deducted). Missing source → 400; COMPANY_STOCK without lot → 400; EXTERNAL with lot → 400. Compatibility: `seedStockId` alone is treated as COMPANY_STOCK. `smoke-test.sh` updated to send EXTERNAL.
- PATCH: company edits move only the difference; COMPANY→EXTERNAL returns the seed (reversal); EXTERNAL/old→COMPANY deducts; old handouts edited without choosing a source stay NULL and untouched. On the lot a handout already came from, reducing or re-dating still works after the lot expired/was withdrawn/emptied; only increasing needs an issuable lot. Branch rule always applies.
- Issuing refuses empty lots explicitly (plus existing: overdraw, withdrawn, expired, other branch). Stock can't go negative (conditional decrement).
- `POST /seed-stock/:id/adjust` takes `kind: ADJUSTMENT | WRITE_OFF` (write-off negative only). **New** `POST /seed-stock/:id/transfer` `{toBranchId, quantity, reason?}` → new lot at the receiving branch, TRANSFER_OUT/TRANSFER_IN linked both ways. Withdraw/restore/expiry change write a LOT_UPDATE (qty 0) row. Lots involved in a transfer can't be deleted (withdraw instead).

**UI**: shared `SeedSourceField` in field + admin handout forms (Company stock → lot required, only in-date lots with stock at the farmer's branch; External → no lot, "nothing deducted"); `SeedSourceTag` on field Seed tab, admin Seed Distribution list, farmer profile; field seed report splits Company stock / External (/ not recorded). Admin Seed Stock: "Recount / write off" (write-off default), "Transfer to branch", ledger labels for every movement type.

**Verified**: 21 seed unit tests (source rules, legacy handling, re-sourcing both ways, expired-lot edits, write-off, transfer, lot events); full suite 545 pass — failures are the pre-existing 7 in `customers.service.spec.ts` and one timing-flaky `storefront-auth` test that passes on its own (36/36). Live API 22/22 incl. a legacy handout inserted without source and a ledger that sums to the balance and never goes negative. Browser: field 11/11, admin 6/6. Found and fixed a conditional `Form.useWatch` (hook-order crash) in both forms. All test data removed (DB back to 0 handouts / 0 lots).

## 2026-09-25 (latest) — Raunak (agent session) — Field app works offline (capture, persist, auto-sync)

**Deploy backend and field app together.** The field app now sends a client `id` on every create it makes; an API without this change rejects the unknown field (forbidNonWhitelisted). No migration.

**Backend (contract, additive)** — `common/client-id.ts`: optional UUID `id` on the create DTOs the field app uses: `POST /farmers`, `/farmers/:id/plots`, `/field-visits`, `/field-visits/:id/documents`, `/field-visit-plans`, `/seed-distribution`, `/training-sessions`, `/training-sessions/:id/materials`. A create whose id already exists returns the existing record (exactly-once replay: a lost response + re-send never duplicates, and never deducts seed stock twice). All matching update DTOs `OmitType(..., ['id'])`. `POST /field-visit-plans/:id/cancel` is now idempotent (already cancelled → returns the plan).

**Field app (`src/offline/`)**
- `adapter.ts` — axios adapter under the shared client, installed in the field app only (admin unaffected). Allow-listed field writes (farmers, plots, visits + documents, plans, seed handouts, training + attendance/materials) made with no connection (navigator offline, network error, or 502/503/504) go to an IndexedDB outbox and get a synthetic response, so every existing form works offline unchanged; the record appears in lists immediately with a "Waiting to sync" tag. Photos picked offline are stored as Blobs and uploaded at sync (`offline-file:<id>` marker; shared `FileUploadField` shows a local preview).
- `sync.ts` — FIFO replay on reconnect / app start / foreground / every 20 s / "Sync now". Unreachable → stop and retry later; server refusal (4xx) → item marked failed with the server's message and kept for Retry/Discard on **More → Offline & sync**; DELETE 404 = done; 401 → stop (session). Items are tagged by user; a shared phone never sends another user's work.
- `persist.ts` — TanStack cache dehydrated to IndexedDB per user (7 days, wiped on sign-out); restored before first render. `warmup.ts` pre-loads every screen's code and the data forms need (same query keys) whenever online.
- Offline start: shared `AuthProvider` gained an optional `offlineSession` (field app only) — if the session restore fails because the server is unreachable and a profile was saved, the app opens as that user; tokens refresh on the first request back online. `onlineManager.setOnline(navigator.onLine)` at boot (TanStack otherwise assumes online until an event). `FieldList` keeps cached rows when a refresh fails; network errors no longer toast.
- `public/sw.js` v2 — base path from the worker's scope (the old one hard-coded `/field/`, so at base `/` it cached nothing and the app could not open offline); caches page, hashed assets, icons/manifest; still never API responses.
- UI: offline/sync bar in the shell; `/more/sync` page; sign-out warns when changes are unsynced (they stay on the device for next sign-in). Visit saved offline skips the auto field report (generated after sync).

**Verified** on a production build (service worker active) in headless Chrome with the network cut AND the web server stopped: 21/21 — app opens offline with cached data; register farmer → visit to that farmer with a photo → company-stock handout → planned visit, all offline; queue survives reopening the app; on reconnect everything synced in order; server has the farmer, the linked visit, the photo (uploaded to Cloudinary at sync), stock 50→45 exactly once, the plan; replayed handout returned the same record with no second deduction. Conflict run 7/7: offline 8 kg handout vs someone else taking 5 kg meanwhile → "Not accepted: 5 KG left, 8 KG needed", stock not overdrawn, kept until discarded. Backend: 548 tests pass (only the pre-existing 7 `customers` failures); new tests for idempotent re-send of handouts and plans. Test data removed. Two 1×1 test images remain in Cloudinary (`svv-balaji/field-visits/jdnazcrmvan81gxygmft.png`, `…/q8fcjw2judxbv06xidl2.png`) — safe to delete.

**Limits (by design, worth telling the client):** offline works for what the device has already loaded (farmer lists, visits, lots at the expert's branch, etc. — refreshed whenever online); a farmer's full profile/report needs a connection the first time. Approvals, status changes and admin actions still require a connection. A browser without IndexedDB (rare private modes) falls back to online-only.

## 2026-09-26 — Raunak (agent session) — Field app: sidebar replaces More on tablet/desktop, new Profile page

Field app only, no backend or contract change.
- Tablet/desktop (≥768px) sidebar now lists **Training Sessions** (`/more/training`, `TRAINING_VIEW`), **Offline & sync** (`/more/sync`, badge = changes waiting to sync) and **Profile** (`/profile`) directly; the **More** entry is gone there. Phone bottom bar is unchanged (Home, Farmers, Visits, Seed, More).
- `ShellTab.only?: 'mobile' | 'desktop'` in `layout/FieldShell.tsx` decides which layout shows an entry.
- New `pages/ProfilePage.tsx`: account card (role, email, phone, branch, member since, sign out), edit details (`PATCH /auth/profile`) and change password (`POST /auth/change-password`) — same calls as the admin profile page. No 2FA section.
- `/more` on tablet/desktop redirects to `/profile`; `/profile` on a phone redirects to `/more`, so a resized window or stale bookmark never lands on a page with no lit nav entry.
- Verified: `tsc --noEmit` clean. Not clicked through in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Fix: batch trace drawer crashed on supplier-sourced batches

**Touches WS1.x (additive only).** `GET /batches/:batchNumber/trace` now also returns `supplier { id, fullName, supplierCode, companyName, city, district, state }` (`collection.service.ts` `traceBatch`). `farmer` was always nullable in the schema (a batch comes from a farmer collection OR a supplier transport); the shared `BatchTrace` type now says so (`farmer: … | null`, new `supplier: … | null`).
- Cause: admin `/batches` → clicking a batch with no farmer (e.g. the seeded opening-balance batches such as `RM-20260921-066`, supplier "Opening balance (origin not recorded)") threw `Cannot read properties of null (reading 'fullName')` in `BatchTraceDrawer`.
- Drawer now shows "Grown by" (farmer), "Supplied by" (supplier), or a warning if a batch has neither.
- Verified: `tsc --noEmit` clean in backend, admin, field. Not clicked through in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Admin: seed stock ledger is now a page (`/seed-stock/:id`)

Admin only, no API change.
- New `pages/seed-stock/SeedStockLedgerPage.tsx` at `/seed-stock/:id` (gated `SEED_STOCK_VIEW`), replacing the ledger drawer. Header with status (Active / Expired / Empty / Withdrawn), expiry warning, summary tiles (on hand, received, issued to farmers, other out — all summed from the returned movements), lot details card, movements table with a movement-type filter and links between the two sides of a transfer. Receive more / Recount / Transfer buttons reuse the sheets exported from `SeedStockPage.tsx`.
- Seed Stock list: "Ledger" button and the seed name now navigate to the page.
- `layout/AppLayout.tsx`: sidebar highlights the longest nav path a URL sits under, so detail pages (`/seed-stock/:id`, `/customers/:id`, etc.) keep their parent entry lit and its section open.
- Verified: `tsc --noEmit` clean; Vite serves the changed modules. Not clicked through in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Customer app: global top gap on phones

Customer app only. Every page draws its own mobile top bar and they sat flush against the top edge. `StoreShell` now renders a phone-only fixed white strip (`.store-top-gap`, height `--store-top-gap` = 12px + safe-area inset) and pads `.store-content` by the same amount; `styles.css` makes every sticky `<header>` inside the shell stick at `top: var(--store-top-gap)` and drops `.store-safe-top` padding inside the shell (the gap already includes the inset). `.osp-head` (full-screen order-support chat) adds the gap itself. Pages with a full-bleed coloured banner at the top opt out via `FULL_BLEED_ROUTES` in `StoreShell` (currently `/profile`) and pad the banner for the notch themselves. Desktop unchanged. Login/Register are outside the shell and unchanged. **New mobile page headers need nothing extra** — a sticky `<header>` inside the shell picks this up. Verified: `tsc` clean. Not checked in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Field app: admin logo + top gap on phones

Field app only. Copied `svv-balaji-admin/public/svv-balaji.png` to `svv-balaji-field/public/` and used it (via `import.meta.env.BASE_URL`, so `/field/` hosting works) in the tablet/desktop sidebar brand bar (now white, "SVV Balaji / Field Operations", same styling as the admin sider), the phone app bar (logo left, title centred) and the login screen. Phone app bar gets `padding-top: calc(12px + safe-area inset)` from `.field-appbar` in `styles.css` on every screen (previously only in installed/standalone mode). `public/sw.js` bumped to `svv-field-v3` and precaches the logo so it shows offline. Verified: `tsc` clean. Not checked in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Field app: More tab redesigned (phone)

`svv-balaji-field/src/pages/MoreTab.tsx` rewritten as an app-style settings screen: compact account card (name, email, role, branch), "Field tools" group (Training Sessions with session count; Offline & sync with All synced / N waiting / N failed status), and a Sign out row. Removed the "Active Internet Connection Required" banner — it was wrong since the app works offline (25 Sep). Row dividers/tap highlight in `styles.css` (`.field-more-*`). Verified: `tsc` clean. Not checked in a browser.

## 2026-09-26 (later) — Raunak (agent session) — Field app: UI pass across all tabs + Profile on phones

Field app only, no API change. Verified with headless-Chrome screenshots (phone 390px and desktop 1366px, logged in as Super Admin) before and after; `tsc` clean.
- **Profile on phones:** `/profile` no longer redirects to More on a phone; reached from the tappable account card and a new "Account → My Profile" row on More. Phone profile card is horizontal; Sign out stays on More there.
- **Shell (`FieldShell`)**: new `subPages` prop — on a phone, `/more/training`, `/more/sync` and `/profile` show a back arrow and their own title in the app bar and keep More lit (previously the bar said "More" and each page drew its own back button + title). `ShellTab.shortLabel` for the bottom bar ("Farmers", "Seed") so labels no longer wrap.
- **Shared pieces (`pages/pieces.tsx`)**: `FieldPageHeader` (desktop-only page title/actions), `FieldToolbar` (plain row on phone, bordered bar on desktop), `FieldEmpty` (compact empty/error state used by `FieldList`). **Bug fix:** `FieldCard` had `height: 100%` without `box-sizing: border-box`, so every list card overhung its grid cell by ~30px.
- **Pages**: Seed and Training use the shared header/toolbar (duplicate in-page titles gone on phones); Visits uses `FieldToolbar`; Farmers toolbar is flat on phones with Filters as an icon button beside search; Sync page is a compact status card (online, last synced, waiting / not accepted) + shared empty state; Home "What needs doing" is one list with whole-row tap targets, "Your work" is a 2×2 tile grid on phones and a single list on desktop, hero tightened.
- Not touched: the create/edit forms and detail sheets (visit, farmer, handout, training forms; farmer/land profile sheets).

## 2026-09-26 (later) — Raunak (agent session) — Customer app: bottom tab bar on every page (phone)

## 2026-09-26 (latest) — Raunak (agent session) — B2B credit receivables (due dates, overdue, statement) + retailer promises made real

**Touches WS1.5 (sales) and the schema — contract changes below.**

**Schema** (migration `20260926061736_credit_receivables`, additive): enums `CreditPeriodStart` (DISPATCH|ORDER_DATE) and `ReceiptMethod`; `orders.amountPaid` (default 0); `checkout_settings.creditPeriodStart` (default DISPATCH); tables `credit_receipts` (RCPT-YYYYMMDD-NNN, void instead of delete) and `credit_receipt_allocations`. **Deploy: `prisma migrate deploy && prisma generate`, restart API.**

**New module `src/receivables`** (`receivables.logic.ts` = pure due-date/ageing/allocation/statement maths, 18 unit tests):
- A *credit bill* = order with `paymentTerms != PREPAID`, not cancelled, `paymentMode` null (staff) or CREDIT. Due date = credit start + Net N; start is the Super Admin setting (Checkout & Delivery → "5. B2B credit"). Undispatched bills have no due date under DISPATCH.
- `GET /receivables` (list, ageing, `overdueOnly`, branch-scoped), `GET /receivables/customers/:id` (position, ageing, open bills, receipts, statement with `from`/`to` + opening balance), `POST /receivables/customers/:id/receipts` (oldest-due-first allocation under row locks; refuses > outstanding and future dates), `POST /receivables/receipts/:id/void` (reason required; reverts orders). `GET /storefront/credit` = the retailer's own account (staff names stripped). Permissions `receivables.view` (BM, ST) and `receivables.record` (BM) — backfilled onto configured roles by A-14's mechanism.
- Orders marked PAID/REFUNDED by hand before this existed count as settled and appear on the statement as a matching credit.

**Changed behaviour (contract):**
- `PATCH /orders/:id/payment-status` now **refuses** credit bills (use Receivables). `PATCH /orders/:id/cancel` refuses an order with receipts applied (void them first).
- Credit exposure (order-placement limit check, `GET /customers/:id/credit`, `/storefront/auth/me` `creditUsed`) = total − amountPaid on unpaid orders. `/me` counted only `paymentMode=CREDIT` before; now matches the limit check.
- `GET /customers/:id/credit` now also returns `outstanding` + `customerId` — **bug fix:** the admin `CustomerCredit` type read `outstanding`, which was never sent, so the retailer page's Outstanding tile always showed ₹0.
- `/storefront/auth/me` adds `paymentTerms` for retailers. `PATCH /checkout-settings` accepts `creditPeriodStart`.

**Admin:** new screen **CRM & Accounts → Receivables & Credit** (`/receivables`); the retailer page's Credit & Tax tab (`/b2b-customers/:id?tab=credit`) now has position, ageing, open bills with due/overdue, statement (date range), payments received, Record payment (with allocation preview) and Void.
**Customer app:** `/wallet` (retailer) rebuilt on `/storefront/credit`: available credit, overdue alert / next due, bills with due dates, statement, payments. Removed every unconfirmed promise ("up to 20% margin", "₹50,000 credit", "15-day credit", "next-day dispatch") and every fake fallback (`creditLimit || 50000`, `creditUsed || 14500`, GSTIN `36AABCU9603R1ZM`, hardcoded "Net 15 Days") — real values come from `hooks/useRetailerCredit.ts`; guests see "credit terms once approved".
**Still claimed and not confirmed** (left as-is, flag to client): "GST invoices" (OrdersPage perks, PDP row — no invoice generation until A-11), "Same-Day Delivery" / "Same-Day Mill Dispatch" (Home pillars, DesktopHeader).

**Verified:** 573/573 backend unit tests (also fixed the 7 long-failing `customers.service.spec.ts` tests — mock lacked `customerAccount`); new `e2e-receivables-flow.py` 36/36 against the live API (added to `e2e-all.sh`); `e2e-reconcile.mjs` 29/29 (2 new receivables invariants); `tsc` + production builds for backend, admin, customer, field; real-browser screenshots of admin list, credit tab, record-payment modal, retailer wallet and home. Demo data removed.
**Local dev note:** `prisma generate` hit EPERM because the running API holds the engine DLL; the old DLL was renamed to `node_modules/.prisma/client/query_engine-windows.dll.node.locked-*` — delete it after restarting the API.

## 2026-09-26 (latest+1) — Raunak (agent session) — Quick Delivery phase 1: zones + checkout eligibility (backend)

**WS3.4 (delivery).** Also touches checkout (Raunak's) and adds a guard-free call into it from a new module. Quick commerce (15-20 min zones) is not in the FRD as far as found — sits under A-10 (B2C scope, unconfirmed); flagged to the user.

**Review findings that shape the design:** riders were only `Order.riderName/riderPhone` strings (no entity/login); outlets already have lat/lng + radius and checkout already routes LOCAL vs SHIPROCKET (`FulfillmentRouterService`); real-time is `OrderEventsService` -> `/admin` socket (staff only), customer tracking polls; **there is no COD collection or settlement logic anywhere** (a delivered COD order stays PENDING), and admin Outlets / Franchises / Earnings-Finance screens are mock.

**Schema** (migration `20260926065124_delivery_zones_quick`, additive): `DeliveryZone` (boundary polygon JSON, pincodes, maxRadiusKm, targetMin/MaxMinutes — no code defaults, operatingHours + timezone, productScope ALL_PRODUCTS|SELECTED_CATEGORIES, fallback STANDARD|COURIER, quickFee/quickFreeAbove, priority, serving warehouse); `Order.deliverySpeed` (STANDARD|QUICK) + `deliveryZoneId`.
**New `src/delivery`** (`DeliveryModule`): `zones/zone.logic.ts` pure geometry/hours/eligibility (16 unit tests); `ZonesService` CRUD + `quickDecision()`; routes `GET/POST/PATCH/DELETE /delivery-zones`, `POST /delivery-zones/test` (which zone an address lands in and why). Permissions `deliveryZones.view` (BM) / `deliveryZones.manage` (Super Admin only).
**Checkout contract (additive):** `POST /storefront/checkout/{quote,sessions}` accept `deliverySpeed: STANDARD|QUICK` (default STANDARD; QUICK when not possible -> 409 `QUICK_UNAVAILABLE`). Quote gains `fulfillment.speed/zoneId/zoneName` and `deliveryOptions { standard, quick|null }` — `quick` null = do not show the option. Quick = LOCAL from the zone's outlet with the zone's ETA/fee; stock at that outlet always required. Zone fallback COURIER forces courier for the standard option. `FulfillmentRouterService.resolve` takes `courierOnly`.
**Bug fix (checkout, security-relevant):** `recordPaymentFailure` wrote the *unverified* client-supplied `gatewayPaymentId` into the unique column, so a forged confirm with someone's real payment id blocked their genuine confirm (500). Now kept only in `failureReason`. `e2e-checkout-flow.py` payment ids stamped per run (it could not pass twice on one DB).
**Verified:** 589/589 unit tests; `e2e-quick-delivery-flow.py` 26/26 (new; uses non-default 12-18 min / ₹25 so nothing hardcoded passes); `e2e-checkout-flow.py` 102/102; receivables 36/36; reconcile 29/29 — all against a fresh build on :3100 because **the :3000 dev server went down during the session (restart it)**.
**Next:** riders (self sign-up + approval), delivery tasks + auto-offer/accept, rider app API, COD collection + rider cash ledger, failed-delivery reasons, configurable earning rules, `/rider` socket; then admin zone map (OpenStreetMap/Leaflet), customer Quick option, rider app UI.

## 2026-09-26 (latest+2) — Raunak (agent session) — Quick Delivery phase 2: riders, delivery tasks, COD, rider pay (backend)

**WS3.4.** Touches `checkout/fulfillment.service.ts` (assign-rider guard) and reads/writes `orders` rider fields; order statuses unchanged.

**Schema** (migration `20260926071359_riders_delivery_tasks`, 13 new tables, no existing table altered beyond FKs): `Rider` (+ `RiderSession`, `RiderOtp`), `DeliveryTask` (+ events, offers), `CodCollection`, `RiderCashEntry`, `DeliveryFailureReason`, `DeliverySettings`, `RiderEarningRule`, `RiderEarning`, `RiderNotification`. **New env (added to local .env and .env.example): `RIDER_JWT_ACCESS_SECRET`, `RIDER_JWT_REFRESH_SECRET` (32+ chars, must differ from staff/customer), `RIDER_JWT_*_EXPIRES_IN`.** Deploy: migrate deploy + generate + env + restart.
**Module layout:** zones split into `DeliveryZonesModule` (checkout imports it); `DeliveryModule` imports Checkout/Sales/Realtime (never the reverse). `CheckoutModule` now exports `FulfillmentService`.
**Riders:** self sign-up -> phone OTP (storefront OTP mode) -> PENDING_APPROVAL (may sign in, cannot go online) -> staff approve + home outlet -> ACTIVE (code RDR-000001). Password login by phone or email, refresh rotation with reuse detection (revokes session), forgot/reset password by OTP, suspend revokes sessions immediately.
**Dispatch** (`dispatch.service.ts`): packed LOCAL order -> `DeliveryTask` (via `OrderEventsService` + 5 s sweep; idempotent under row lock) -> auto-offer one rider at a time (ACTIVE+ONLINE at the pickup outlet, under task/cash limits, nearest by fresh location else longest idle; timeout/rounds from `DeliverySettings`) -> reject/expire -> next -> none left = `needsManualAssignment` for staff. Accept sets `Order.riderName/Phone` + `RIDER_ASSIGNED` event. Order cancelled -> task cancelled + cancellation pay. Rider coming online retries waiting tasks.
**Task flow** (`task-flow.service.ts`): arrived-pickup (geofence-verified) -> picked-up (**order -> DISPATCHED via SalesService.advance; the stock movement is stamped with the staff member who packed/scanned, fallback assigning staff, then first Super Admin, because StockMovement.performedById must be a User**) -> start -> arrived (geofence) -> COD (exact amount; CASH -> rider cash ledger; marks order PAID + COD PaymentTransaction PAID) -> deliver = existing `FulfillmentService.verifyOtp` (refused until COD collected when `requireCodBeforeDelivery`). Fail with a configured reason (note/photo/arrival requirements) -> order stays DISPATCHED (never auto-cancelled) -> returned-to-store -> staff re-attempt (new task, attempt+1) or AUTO_REATTEMPT reasons. Rider may release before pickup.
**Legacy `POST /orders/:id/assign-rider`** still works and withdraws the board task while no app rider has accepted (race-safe); refused once an app rider holds the order.
**Rider pay** (`earning.logic.ts`, 15 unit tests): rules BASE_PER_DELIVERY, DISTANCE_SLAB, PEAK_HOUR, ZONE_INCENTIVE, DAILY_TARGET, WEEKLY_TARGET, WAITING_TIME (verified arrivals only), OUTCOME_COMPENSATION (cancel stages / failure categories, FIXED or % of delivery). Zone rule replaces the all-zones rule of the same kind; incentives add up; failed/cancelled never earn delivery amounts. Idempotent credit (unique dedupeKey). Default failed-delivery reasons are seeded once (editable).
**API:** `/rider/*` (auth, me, availability, location, dashboard, offers accept/reject, tasks + steps, cod, deliver, fail, returned, release, uploads, failure-reasons, earnings, cash, notifications), `/riders/*` (staff: list/live/approve/reject/suspend/reactivate/update/cash/deposits/earnings/adjustments), `/delivery/*` (tasks board, assign/unassign/redispatch/reattempt, settings, failure-reasons, earning-rules). Socket namespace `/rider` (rider token; own room only; `offer:new`, `offer:closed`, `task:updated`, `notification`; `location` heartbeat). Permissions `riders.view/manage`, `riderCash.record`, `deliveryTasks.view/manage`, `deliverySettings.manage`. Upload folders `delivery-proofs`, `rider-documents`.
**Verified:** 604/604 unit tests; new `e2e-rider-flow.py` 61/61; checkout 102/102; quick 26/26; receivables 36/36; reconcile 32/32 (3 new: COD<->paid<->cash ledger, rider cash never negative, delivered task <-> delivered OTP-verified order + one live task per order). New suites added to `e2e-all.sh`.
**Not built yet:** customer-side real-time (tracking still polls), web push to riders, rider live location on the customer's map, final "undelivered" resolution of a DISPATCHED order whose goods came back (needs a sales transition + stock re-inward). Next: admin screens (zones map, riders, delivery board, pay rules), customer Quick option, rider app UI.

## 2026-09-26 (latest+3) — Raunak (agent session) — Rider app (`svv-balaji-rider`, new) + two backend fixes

**New app `svv-balaji-rider`** (Vite + React + TS strict, port 5176, proxies `/api` and `/socket.io` to the API; installable PWA, shell-only service worker, never caches API). Standalone (no `@shared`): own API client with rider tokens (access in memory, refresh in `svv.rider.refreshToken`, single-flight refresh), `/rider` socket (offers/tasks refetch on events, 30 s location heartbeat while online), Leaflet/OpenStreetMap maps. Screens follow the supplied design (onboarding, Sign In, Create Account, Verification with keypad + resend timer, Select Location, Dashboard with 4 stat tiles + New Orders Accept/Reject, order-detail pop-up Confirm/Reject, orange-pill bottom nav). Adapted from the design: no Facebook/Google login; sign-up asks mobile/city/vehicle instead of Country; brand is SVV. **Built without a design (user to supply):** online/offline switch, request countdown, In-progress list, task screen (map, stepper, navigate/call, one primary action per step), Collect COD, Delivery OTP, Can't deliver, Deliveries, History, Earnings, Cash in hand, Notifications, Profile, side menu, pending-approval screen (licence upload).
**Backend fixes found while screenshotting:** (1) **Privacy** — tasks copied `Order.deliveryAddress`, which ends with the customer's phone, so riders saw the number on a request before accepting. Now built from address fields; `stripPhone()` also applied to offers (older rows). e2e now asserts the digits never appear. (2) **Refresh rotation** logged riders out when a refresh response was lost (retry with the old token = treated as theft). `RiderSession.previousRefreshHash` + `rotatedAt` (migration `20260926075105_rider_refresh_grace`): the just-replaced token is accepted for 2 min; older tokens still revoke the session.
**Verified:** rider app `tsc` strict + `vite build`; headless-Chrome screenshots at 390 px against a seeded demo (no page errors); `e2e-rider-flow.py` 63/63, quick 27/27, 604 unit tests, reconcile 32/32. Demo data removed.

## 2026-09-26 (latest+4) — Raunak (agent session) — Quick Delivery: admin screens + customer Quick option

**Admin** (new menu section **Quick Delivery**, Customer & Retail zone; `leaflet` added to admin deps): **Delivery Board** (`/delivery-board`: every task, needs-a-rider alert/filter, online riders, task drawer with timeline + offers + COD + pay, assign / take back / offer again / re-attempt), **Riders** (`/riders`: status tabs with approval count, approve with home outlet + task limit, reject/suspend with reason, reactivate, drawer with licence photo, cash ledger + record deposit, earnings), **Delivery Zones** (`/delivery-zones`: list with Quick toggle, check-an-address tool, drawer with OpenStreetMap boundary drawing — click to add, drag to move, outlet + radius + other zones shown — pincodes, radius cap, promised minutes, fee/free-above, hours editor incl. overnight, product scope, fallback, priority), **Delivery Settings & Rider Pay** (`/delivery-settings`: pay-rule editors per kind, failed-delivery reasons with requirement toggles and follow-up, dispatch & COD settings). Shared: `shared/api/delivery.ts`, `shared/hooks/useDelivery.ts`, 8 new keys in `shared/auth/permissions.ts`.
**Customer checkout:** `deliverySpeed` sent with quote/session; Delivery card shows Quick (pre-selected when available, greyed with the reason when the zone cannot promise it, hidden outside zones) and Standard with their ETA and fee; a 409 `QUICK_UNAVAILABLE` falls back to Standard with a notice.
**Verified:** admin + customer `tsc`; customer `vite build`; headless-Chrome screenshots of all four admin screens, zone editor map, task drawer, and a 390 px checkout showing "Quick Delivery · In 15-20 min · FREE" vs "Standard · ₹30 · 39-54 min" (no page errors). Demo data removed; reconcile 32/32.
**Not mine, flagged:** untracked `svv-balaji-admin/src/pages/home-sections/` fails `tsc` (`<Can I=...>` / render-prop usage) - someone's work in progress; admin `vite build` is unaffected but `tsc` reports it.

## 2026-09-26 (latest+5) — Raunak (agent session) — Ownership corrected

Raunak owns every workstream (backend, admin, all apps incl. rider/delivery, integrations, testing, deployment); nothing is assigned to Ujjawal. `CLAUDE.md` "Who owns what", `PROJECT_STATE.md` (next-steps heading, A-12/A-13 owners) and today's entries updated accordingly. Historical entries written by Ujjawal are left as the record they are.

## 2026-09-26 (latest+6) — Raunak (agent session) — Rider app: OTP could not be typed

The Verification (and Delivery OTP) screens only reacted to taps on the on-screen keypad, so on a laptop the code could not be entered at all (keyboard / paste did nothing). New `useDigitEntry` in `svv-balaji-rider/src/ui/kit.tsx`: digits, Backspace and paste work alongside the keypad. While OTP is in mock mode the Verification screen shows "Test mode: use 123456" with a Fill button (was a 3-second toast). Server mock code unchanged: `CUSTOMER_OTP_MODE=mock`, `CUSTOMER_OTP_MOCK_CODE=123456` (riders share the storefront OTP setting). Verified in the browser: sign up -> type 123456 -> verified and signed in.

## 2026-09-26 (latest+7) — Raunak (agent session) — Rider app: phone keyboard for OTP, paste works

On-screen keypad removed (Verification and Delivery OTP screens); `useDigitEntry` replaced by `OtpInput` in `svv-balaji-rider/src/ui/kit.tsx`: the design's code boxes sit over one real transparent input (`inputMode="numeric"`, `autocomplete="one-time-code"`, 16 px so iOS does not zoom), so tapping opens the phone's own number keyboard and Android/iOS can offer the SMS code. Paste works for bare codes and whole messages: `cleanCode()` takes the digit group of the right length ("Valid for 5 min: 123456" -> 123456), otherwise all digits. No `maxLength` (it cut pasted messages before they were read). Delivery OTP box count now follows the order's code: rider task detail returns `otpLength` (API addition, the code itself is never sent). Mock OTP unchanged: 123456, with the "Test mode" Fill button. **Verified:** rider `tsc` + `vite build`; headless Chrome at :5176: typing, then pasting "Valid for 5 min: 123456", verified and signed in. Test riders deleted.

## 2026-09-26 (latest+8) — Raunak (agent session) — Admin: Manage Riders hierarchy

**Sidebar:** Quick Delivery now nests a **Manage Riders** sub-menu: Pending Approval (live count badge), All Riders, Live Riders, Rider Earnings, Cash & Deposits, Pay Rules. `NavItem` gained optional `group` (entries sharing a key render as one sub-menu) and `count`; `AppLayout` builds the nested menu, opens the right sub-menu for the current page, and searches group labels. "Delivery Settings & Rider Pay" is now **Delivery Settings** (dispatch & COD, failed-delivery reasons); pay rules moved to `/riders/pay-rules`.
**Pages** (`svv-balaji-admin/src/pages/delivery/riders/`): `/riders/pending` (application cards with licence photo, approve with outlet / reject), `/riders` (status tabs via `?status=`, outlet filter, stat tiles; row opens the rider), **`/riders/:id`** rider page with tabs via `?tab=` (overview + editable dispatch settings, deliveries, earnings with date range + adjustment, cash ledger + record deposit), `/riders/live` (OpenStreetMap, free / busy / stale markers, outlets), `/riders/earnings` (per-rider pay for a period split by earning type, totals row, adjust), `/riders/cash` (who holds how much, cash-limit flag, deposits in a period). Delivery Board opens a task from `?task=<id>`.
**API additions (contract):** `GET /riders/earnings-report?from&to&warehouseId` (default this week) and `GET /riders/cash-report?from&to&warehouseId` (deposits default last 30 days), both `riders.view`; `GET /riders/:id/earnings` from/to now used by the admin. Shared client: `deliveryApi.rider/earningsReport/cashReport`, hooks `useRider`, `useRiderEarningsReport`, `useRiderCashReport`, `EARNING_TYPE_LABEL`.
**Verified:** backend + admin `tsc` (only the known `home-sections` errors), admin `vite build`, both endpoints against live data (bad range -> 400), headless-Chrome screenshots of every new page at 1440 px, no page errors.
**Not built (needs a decision):** rider payouts / settlement of earnings (marking a week paid) - no model for it yet.

## 2026-09-26 (latest+9) — Raunak (agent session) — Rider app: second batch of supplied designs

**Screens (svv-balaji-rider):** order pop-up now shows the product (photo, name, qty, COD, order no., date) with **Confirm / Cancel**; Cancel or Reject opens the **"Write a Specific Reason to Reject Order"** pop-up (scooter art, send button, quick reasons) and the reason is sent with the rejection. New **Orders** tab (`/orders`, replaces "Deliveries"; `/deliveries` redirects) with **New order / Active / Delivered / Returned** tabs (`?tab=`), design cards (product thumb, address, date & time, "Active Order" / "Delivered" chip, pin button). New **Track Your Order** (`/task/:id/track`): full-screen OpenStreetMap, rider's live position to the store (before pickup) or customer (after), dark contact card with chat + call, then Address (Navigate), Delivery Time (ETA range + due time) and Order#; task screen map links to it. **Password Reset** success screen after a reset. Shared order UI moved to `src/ui/orders.tsx`.
**Adapted from the design:** chat opens **WhatsApp** and call opens the **phone dialer** - there is no in-app chat or in-app calling service, so the design's Chat and Calling screens were not built (needs a decision: masked calling / chat provider). Route line is a straight dashed line (no routing engine); Navigate hands over to Google Maps.
**API (additive):** `GET /rider/offers`, `/rider/dashboard` offers and `GET /rider/tasks` now include `items` (first 3: name, quantity, image) and `itemCount`; offers also `offeredAt`.
**Verified:** backend `tsc`; rider `tsc` + `vite build`; headless Chrome at 390 px against a seeded demo (dashboard, order pop-up, reject reason, all four Orders tabs, track, task, full forgot -> OTP -> reset -> success), no page errors. Demo data removed.
**Note:** e2e seed's refresh-replay checks now "fail" by design (2-min grace window added earlier) - the official `e2e-rider-flow.py` already accounts for it.

---

## 2026-09-28 — INCIDENT: local DB wiped, product catalogue restored from 22 Sep backup (Raunak, via agent)

**What happened.** While starting the push-notification feature, the agent ran
`prisma migrate diff --from-migrations ... --shadow-database-url <DATABASE_URL>`. Prisma resets the shadow
database, so the local `svv_balaji` DB was emptied: the schema was replayed from `prisma/migrations`, but every row and
the `_prisma_migrations` table were gone. Local dev DB only - no server DB touched. **Never point a shadow URL at a real DB.**

**Restored (at Raunak's request, catalogue only - not a full restore).** Source: `svv-balaji-backend/svv_balaji_backup_20260922_133114.dump`,
restored into a scratch DB `svv_balaji_restore_0922` (kept for now), then a data-only copy of: `users` (1 row -
admin@svvbalaji.com, required by `price_lists.createdById`), `categories` 16, `products` 7, `product_variants` 1,
`product_specifications` 18, `product_faqs` 2, `product_offers` 2, `price_lists` 42. Verified per-table md5 identical to
the backup and zero orphaned FKs. Safety dump of the DB just before import: `backups/svv_balaji_before_product_import_20260928_152330.dump`.
Extract used: `backups/product_data_from_20260922.sql`.

**Not restored:** stock (FG batches pull the full farmer→raw→production chain), orders, customers, riders, zones,
warehouses, settings, permissions grants, and everything created 23-28 Sep (not in any backup).

**Still broken locally:** `_prisma_migrations` is missing, so `prisma migrate dev` will see drift and offer a reset -
**do not accept it.** Baseline with `prisma migrate resolve --applied <name>` for each migration first. `home_sections`
and `legal_policies` tables are also absent (they never had a migration).

---

## 2026-09-28 — Push notifications (Super Admin broadcasts) + DB recovery follow-ups (Raunak, via agent)

**Recovery (follow-up to the incident entry above).** Also restored from the 22 Sep backup, again only into empty
tables and verified md5-identical with 0 FK violations: the stock chain behind the 7 products (warehouses 2, branches 2,
FG batches 7 + FG stock 7 → 500 units each at Main Store, production batches/consumptions 7, recipes/ingredients 7,
raw batches 8, warehouse_stock 8, stock_movements 22, supplier + 7 transports, 1 farmer + agreement + inspection +
collection, code counters). Every FG batch traces FG → PB → RM → source. **Migration history fixed**: all 53 migrations
marked applied (`migrate resolve`), new idempotent `20260928090000_home_sections_legal_policies` (those two tables only
ever existed via `db push` - safe on DBs that already have them). `migrate status` clean, zero drift.

**Push notifications - new module `src/notifications`.**
- Super Admin screen **`/push-notifications`** (admin, Promotions & Billing): audience = Everyone / Customers (B2C) /
  Retailers (B2B) / Riders / Staff roles (Sales Executive = `SALES_TEAM`, any role, branch) / Specific people (search by
  name, phone, email, business, rider code). Filters: city/state/pincode (customers & retailers; matches signup,
  Customer record or any saved address), sales executive (retailers), outlet + online-now (riders). Live "will receive /
  pop-up now" counts, phone-style preview, optional picture + in-app link, send history with delivered/read counts.
- **Delivery rule** (the client ask): signed in → system notification with the app logo, even with the app closed;
  signed out → **no pop-up**, message waits in the in-app inbox. Enforced twice: apps unregister the token at sign-out,
  and the API only pushes to devices whose login session is still live (CustomerSession/RiderSession not revoked or
  expired; staff: `refreshTokenHash` not null). Verified live: customer signed out without unregistering → 0 devices
  targeted; inbox had the message on sign-in. Real FCM delivery to a Chrome admin tab verified.
- **Schema** (migration `20260928100000_push_notifications`): `push_devices`, `push_broadcasts`, `app_notifications`;
  `rider_notifications` + `imageUrl`, `link` (rider broadcasts land in the rider app's existing inbox, type `BROADCAST`).
- **API (new)**: `GET/POST /notifications/broadcasts`, `GET .../options`, `GET .../recipients?q=`, `POST .../preview`
  (perms `pushNotifications.view` / `.send`, Super Admin only by default); staff self `POST /notifications/me/devices`,
  `GET /notifications/me/inbox`, `PATCH /notifications/me/inbox/read`; `POST /notifications/devices/unregister` (no auth,
  by token); storefront `POST /storefront/notifications/devices`, `GET /storefront/notifications`, `PATCH .../read`;
  rider `POST /rider/push-devices`. Existing VAPID staff order alerts (`/notifications/push/*`) untouched.
- **Apps**: each has `src/push.ts` + a `PushBridge` mounted in the auth provider. Firebase's service worker now registers
  under its own scope (`<base>firebase-cloud-messaging-push-scope`) - the rider app previously registered it on the same
  scope as `sw.js`, so they kept replacing each other. Messages are data-only so the worker draws them (no duplicates)
  with `svv-balaji.png` (added to the customer app). Bells: admin header, field app bar (both layouts), customer home
  page (was a decorative fake red dot linking to /profile) + desktop header; new customer `/notifications` page.
  Field app gained the `firebase` dependency.
- **Config**: `FIREBASE_SERVICE_ACCOUNT_JSON` or `firebase-service-account.json` (git-ignored; present locally). Without
  it push is off and the screen says so. **The key was pasted into an agent chat - rotate it** (Firebase console →
  Service accounts) once things are stable, and because of the malware note below.
- **Security**: the VS Code autorun malware loader was back in commit `39502d3` ("field app completed", 26 Sep):
  `.vscode/tasks.json` folderOpen task + `task.allowAutomaticTasks: true` + `public/fonts/README.md`. Removed/restored in
  the working tree (staged, not committed). Treat this machine's credentials as exposed.

**Verified:** backend `tsc` (only a pre-existing error in `checkout/fulfillment.service.spec.ts` from the uncommitted
checkout changes), `jest src/auth` 50/50; admin/customer/rider/field `tsc` (admin's remaining errors are pre-existing
in HomeSections/Outlets/WarehouseForm) and `vite build` all four. Live API: preview counts, send, dead-token cleanup,
sign-out gating, inbox, validation, 401s. **Not verified:** rider and field apps in a real browser; iOS (needs the app
added to the home screen, iOS 16.4+, for web push at all).
**Test data left locally:** customer account "Push Test Shopper" (9790591235) and 3 test broadcasts.
**Later 28 Sep — storefront notifications use the Desi Tokri logo.** Customer/retailer app push (service worker + in-app
pop-up) and its Notifications page now use `public/images/desi-tokri-emblem.png` (the round "dt" badge - the full
`desi-tokri.png` is mostly whitespace and unreadable at icon size); fallback title "Desi Tokri". Removed the
`svv-balaji.png` copy added to the customer app earlier. 
## 2026-09-30 — Delivery Vercel Config (Raunak, via agent)

- **Vercel deployment config added**: Created `svv-balaji-rider/vercel.json` with SPA rewrite rule `/(.*)` -> `/index.html` matching `svv-balaji-admin` and `svv-balaji-field` pattern.
- **Rider Razorpay Cash Settlement & Payment Successful Popup added**: Added `POST /rider/cash/settle-order` and `POST /rider/cash/settle-verify` to backend `rider-app.controller.ts` & `riders.service.ts`. Added **"Pay Administrator (Razorpay)"** button, Razorpay checkout modal, and custom **"Payment Successful"** celebration modal card on `svv-balaji-rider/src/pages/account.tsx` (`/cash` screen) featuring dark teal circle popper badge, settled amount, payment reference ID, "View Cash History" and "Back to Home" actions.
- **Mode-Specific Delivery Tracking Statuses added**: Updated `svv-balaji-customer/src/pages/orderStatus.ts` and `OrderTrackingPage.tsx` to differentiate tracking timelines by fulfillment mode:
  - **Standard E-Commerce Shipping (3PL / Shiprocket)**: Order Received $\rightarrow$ Ready to Ship / Manifested $\rightarrow$ Picked Up $\rightarrow$ In Transit $\rightarrow$ Arrived at Hub / Reached Destination $\rightarrow$ Out For Delivery $\rightarrow$ Delivered.
- **Customer Vercel Deployment Config added**: Created `svv-balaji-customer/vercel.json` with SPA rewrite rule `/(.*)` -> `/index.html` so refreshing deep URLs like `/orders/SO-20260930-001` or `/order-placed` on Vercel serves `index.html` and avoids 404 NOT_FOUND errors.

## 2026-10-05 — Rider onboarding: documents, Police Clearance Certificate, security deposit, verification gate (Raunak, via agent)

**What.** A rider is only approved, offered orders, assigned by staff, or allowed online once every *mandatory* document
(incl. the PCC) is approved and in date, and the security deposit is paid when Super Admin has that rule on.
- **Backend** `src/delivery/verification/` — `verification.logic.ts` (pure, 20 unit tests) + `RiderVerificationService`.
  Gate stored on `Rider.isVerified` + `verifiedUntil` (earliest expiry of a mandatory approval, so expiry needs no cron).
  `recompute()` runs on every doc review / upload / deposit entry / rule change; a rider who stops qualifying is set
  OFFLINE, loses open offers (deliveries in hand are left alone) and gets a `VERIFICATION` notification.
- **Dispatch**: new skip reason `NOT_VERIFIED` ("Verification incomplete") in `rider-ranking.ts`; `riderFacts` loads it;
  `respond` (accept) and `assignManually` refuse unverified riders. `RidersService.approve` and `setAvailability(online)`
  throw `{ code: 'NOT_VERIFIED', missing: [...] }`.
- **Documents**: Super Admin-managed `RiderDocumentType` list (seeded: Driving licence [mandatory, number+expiry],
  Aadhaar/photo ID [mandatory, number], **PCC** [built-in `isSystem`, always mandatory, number + police station + issue
  date], Vehicle RC [optional]). Each upload is a `RiderDocument` row; re-upload supersedes older pending/rejected rows; an
  approved copy stays in force until a renewal is approved (renewal allowed within 30 days of expiry). Staff can reject
  pending or withdraw an approval, with a reason shown to the rider. Files: photos or PDF, up to 4 pages.
- **Deposit**: `DeliverySettings.securityDepositRequired/Amount` (default OFF). Ledger `RiderDepositEntry`
  (PAYMENT / REFUND / FORFEIT / ADJUSTMENT, signed, never edited). Rider pays online (Razorpay/mock) via
  `RiderDepositOrder` - the amount is fixed server-side and `gatewayPaymentId` is unique, so a replayed verify credits once.
- **API (new)** rider: `GET /rider/verification`, `POST /rider/verification/files` (multipart), `POST /rider/verification/documents`,
  `GET /rider/deposit`, `POST /rider/deposit/pay-order`, `POST /rider/deposit/pay-verify`. Staff: `GET /riders/verification-queue`,
  `GET|POST /riders/document-types`, `PATCH /riders/document-types/:id`, `POST /riders/documents/:id/{approve,reject}`,
  `GET /riders/:id/verification`, `GET /riders/:id/deposit`, `POST /riders/:id/deposit/entries`. `GET /riders` rows gain
  `verified`, `documentsToReview`, `depositPaid`; rider `me`/dashboard gain `verified`. `PATCH /delivery/settings` takes the two deposit fields.
- **Permissions (new)**: `riders.verify`, `riderDeposit.record` (default Branch Manager). Doc types + deposit amount use
  `deliverySettings.manage` (Super Admin only).
- **Migration** `20261005100000_rider_onboarding_verification`: 4 tables, 3 enums, rider/settings columns, seeds the doc
  types, and turns every rider's sign-up `documentUrl` into a PENDING driving-licence submission.
- **Rider app**: `/verification` checklist, `/verification/doc/:typeId` upload (status, rejection reason, re-upload),
  `/deposit` (required/paid/pending/status, pay online in parts, ledger). Pending screen now shows the checklist;
  dashboard banner when not verified; side menu entries. Old single "licence photo" upload removed from the UI (endpoint kept).
- **Admin**: rider detail tabs "Documents & PCC" (approve/reject, upload history) and "Security deposit" (ledger, record
  entry); new **Manage Riders → Document Verification** queue `/riders/verification`; Delivery Settings → **Rider
  onboarding** tab (deposit rule, document list); verification/deposit columns on All Riders; Pending Approval cards show
  progress and Approve is disabled until verified.

**Verified** (throwaway local DB `svv_onboarding_e2e`, API on :3110): new `e2e-rider-onboarding-flow.py` 50/50 (incl. a
real Cloudinary upload); `e2e-rider-flow.py` ALL PASSED; `e2e-retailer-routing-flow.py` ALL PASSED; `e2e-returns-flow.py`
stops at the known pre-existing C1; `jest src/delivery` 75/75; backend/admin/rider `tsc` clean; admin + rider `vite build`
OK; migration applies on a fresh DB with zero drift. The 4 existing rider e2e scripts now clear verification before
approving (`clear_verification` helper). **Not click-tested in a browser.**

**For whoever owns the uncommitted dispatch/pagination work in this tree:** `e2e-broadcast-dispatch-flow.py` fails 2 checks
(66/68) with those uncommitted `dispatch.service.ts` changes, and passes 68/68 with HEAD's dispatch + only this session's
edits. Cause: `handOverToExternalDriver` now locks `orders` then `delivery_tasks`, while `respond` locks `delivery_tasks`
then updates `orders` -> Postgres deadlock (500) in the "outside driver vs app accept" race; the "accept while at limit"
check also returned ACCEPTED. This session only added lines to that file (import, riderFacts select, two verified checks).

**Deploy:** `prisma migrate deploy` + generate + API restart + rider and admin apps. **Behaviour change on deploy:** every
existing ACTIVE rider starts *unverified* and stops getting orders until staff approve their documents and PCC (their
sign-up photo is already waiting as a pending licence). Plan a review pass before/at deploy, or tell me to add a grace setting.

## 2026-10-05 (later) — Broadcast dispatch: deadlock fixed + flaky e2e step made deterministic (Raunak, via agent)

- **Deadlock (real bug, 500 on accept).** The uncommitted dispatch change made `handOverToExternalDriver` lock
  `orders` -> `delivery_tasks`, while `respond` (rider accept) and `assignManually` (staff assign) locked
  `delivery_tasks` -> `riders` and then wrote the `orders` row. An outside-driver hand-over racing an app accept
  deadlocked (Postgres 40P01). Fix in `dispatch.service.ts`: new `lockOrderOf(tx, taskId)`; `respond` and
  `assignManually` now lock the task's order row first. **Lock order for any delivery transaction: orders ->
  delivery_tasks -> riders.** Keep to it in new code.
- **"Accept while at the limit" failure was a flaky test, not a bug.** Step 9 assumed Asha won at least one of the
  random step-5 races; when she won none (about 13% of runs) her limit was 1 with 0 held, so accepting was correct.
  Step 9 now uses whichever round rider holds the most deliveries and asserts it holds at least one.
- Verified: `e2e-broadcast-dispatch-flow.py` ALL PASSED 3/3 on fresh DBs (both race outcomes seen, no deadlocks in
  the API log); `e2e-rider-flow.py` and `e2e-rider-onboarding-flow.py` pass; `jest src/delivery` 75/75; `tsc` clean.

## 2026-10-05 — SECURITY: malware loader force-pushed to origin/main (4th time) - removed (Raunak, via agent)

- **What happened.** After the clean 3 Oct push (`0558499`), someone **force-pushed** `origin/main` to `ad2611c`: the
  identical tree plus `.vscode/tasks.json` (hidden folderOpen task running `node ./public/fonts/fa-solid-300.llf`),
  `.vscode/launch.json`, `.vscode/settings.json` (`task.allowAutomaticTasks: true`), `public/fonts/README.md` and the
  payload `public/fonts/fa-solid-300.llf` (14.8 KB tab-padded obfuscated JS - note the new `.llf` name). Same message
  and author as the real commit; **committer timezone -0700** (ours is +0530). A `git pull` at 14:56 stopped mid-merge
  with all of it staged.
- **Done.** `git merge --abort` (local HEAD `b23e7ad` was clean and already had all work). No sign it executed: no
  process referenced it, no node process started after it landed. All fonts verified by magic bytes; no install hooks
  in any package.json. `origin/main` restored with `git push --force-with-lease=main:ad2611c origin main` -> `b23e7ad`.
- **Still to do (people, not code):** whoever can push to `ujjawal2700/SVV-Balaji` has a compromised machine or token.
  Rotate GitHub tokens / SSH keys for every collaborator, check GitHub -> Settings -> Security log and the repo's
  collaborators / deploy keys, and turn on **branch protection for main (block force pushes)**. Any other clone that
  pulled since 14:56 today must NOT be opened in VS Code until checked: delete `.vscode/tasks.json` and
  `public/fonts/fa-solid-300.llf`, set `task.allowAutomaticTasks` to "off".

## 2026-10-05 (latest) — Raunak (via agent) — Affiliate Marketing system (per-item category commission)

**Did:** New `src/affiliates` module (backend), affiliate page in the customer app, three admin screens.
- **Tracking.** Any storefront URL with `?aff=CODE` -> `useAffiliateTracker` (customer `App.tsx`, runs on every route incl.
  login) calls `POST /storefront/affiliate/track`, which records an `AffiliateClick` and sets an **HTTP-only, signed
  (HMAC) `aff_tracker` cookie**, 30 days (Super Admin setting), path `/`, SameSite=Lax. A new click always overwrites it
  -> **last click wins**. Refreshes from the same IP within 30 min reuse the click. Forged/edited cookies are ignored.
  `?aff=` is separate from refer-a-friend's `?ref=`.
- **Checkout.** `POST /storefront/checkout/sessions` reads the cookie and freezes the live click on
  `CheckoutSession.affiliateClickId` (so a Razorpay webhook with no browser still attributes). After the order commits,
  `CheckoutService.confirm` calls `AffiliateLedgerService.afterOrderPlaced` - best-effort, can never undo an order; a
  10-min sweep re-attributes anything missed.
- **Self-referral (fraud).** Buyer vs affiliate: same Customer, any shared phone (account, customer, shipping address,
  payment contact) or email, or the same payment instrument (UPI VPA / saved-card token from the gateway, or the
  affiliate's payout UPI). Gateway fingerprints are read after verification (`PaymentGateway.paymentFingerprints`, new;
  Razorpay `GET /v1/payments/:id`) and stored on `Order.paymentFingerprints` for **every** online order, so an
  affiliate's own past payments can be matched. Match -> `AffiliateAttribution` status FRAUD with reasons, no commission
  rows, `Logger.warn` "AFFILIATE FRAUD", and the admin Fraud log tab.
- **Commission.** One `AffiliateCommission` row per order item: base = unit price x qty - the item's pro-rata share of
  the coupon (paise-exact, same apportioning as checkout). GST, delivery fee and loyalty/referral coin redemptions are
  excluded. Rate = item's category rate, else nearest parent's, else program default (0 by default); rate and source are
  snapshotted. Status PENDING, `releaseDate` = order date + 7 days.
- **Maturity.** PENDING -> APPROVED only when release date passed AND order DELIVERED AND no open return on that item
  (setting `holdFrom` can count the hold from delivery instead). Order cancelled -> CANCELLED (inside `cancelCore` tx).
- **Partial returns.** `onGoodsReturned` runs in the same transaction that writes `OrderReturn` - both the returns
  workflow (`recordGoodsBack`, i.e. QC accepted / lost in transit / exchange converted to refund) and staff
  `POST /orders/:id/returns`. Per-unit pro-rata, last unit takes the remainder; fully returned -> REFUNDED. Keyed on the
  OrderReturn id (unique) so it deducts once. Already PAID -> a **clawback** adjustment netted off the next payout.
- **Payouts.** Super Admin: list of affiliates with matured balance >= minimum, "Mark paid" with UTR. Locks the affiliate
  and its APPROVED rows, refuses if the amount moved since it was shown (`BALANCE_CHANGED`), marks rows PAID, recovers
  clawbacks. Money moves outside the system.
- **Customer app:** `/affiliate` (Profile -> Affiliate Program): apply, pending/rejected (re-apply), dashboard with
  clicks / successful orders / total earnings, balances, link generator, per-item commission list, payouts, payout details.
- **Admin:** `/affiliates` (Applications, All affiliates, Commission ledger, Fraud log), `/affiliates/settings`
  (program + category rate matrix with inheritance shown), `/affiliates/payouts` (Ready to pay, history).

**Contract changes:** new routes `POST /storefront/affiliate/track` (public), `GET|PATCH /storefront/affiliate/me`,
`POST /storefront/affiliate/apply`, `GET /storefront/affiliate/{commissions,payouts}`; staff `GET /affiliates`,
`GET /affiliates/:id`, `POST /affiliates/:id/{approve,reject,suspend,reactivate}`, `GET /affiliates/{commissions,attributions}`,
`GET|PATCH /affiliate-settings`, `GET|PUT /affiliate-settings/category-rates`, `GET /affiliate-payouts/due`,
`GET|POST /affiliate-payouts`. `PaymentGateway` interface gained `paymentFingerprints()`. `CheckoutService.startSession`
gained an optional 4th arg. New permissions `affiliates.view` (BM), `affiliates.review`, `affiliateSettings.view` (BM),
`affiliateSettings.manage`, `affiliatePayouts.view`, `affiliatePayouts.pay` (the last four Super Admin only by default).
Migration `20261005140000_affiliate_marketing` (additive only: 8 tables, 6 enums, `orders.paymentFingerprints`,
`checkout_sessions.affiliateClickId`). New env `AFFILIATE_COOKIE_SECRET`, `AFFILIATE_COOKIE_SAMESITE` (see `.env.example`).

**Verified:** new `e2e-affiliate-flow.py` **56/56, twice, each on a fresh throwaway DB** (local Postgres
`svv_affiliate_e2e`, API on :3110) - covers all of the above incl. cookie attributes, last click, forged cookie, coupon
split, inherited rate, three fraud kinds, partial return via the rider/QC workflow and via staff record-return, hold +
open-return blocking, cancellation, stale-amount refusal, double-pay refusal, clawback recovered in the next payout,
suspension, and the shipped pack still tracing to the farmer. `affiliate.logic.spec.ts` 23 tests; backend `jest` 774/775
(the 1 is the known pre-existing storefront-auth "pending retailer" test); `e2e-returns-flow.py` ALL PASSED;
`e2e-loyalty-flow.py` 0 failed; migration applies with zero drift; backend/admin/customer `tsc` clean; admin + customer
`vite build` OK; customer `vitest` 30/30. **Not click-tested in a browser.**

**Other developer needs to know:**
- `e2e-checkout-flow.py` has 2 failures that are **pre-existing and not from this change**: "no coordinates -> never
  local" (also fails at HEAD) and "customer is shown a 4-digit OTP" - since `ad83f3c` the customer only sees the
  delivery OTP once the order is DISPATCHED, but the script still expects it right after placement. The script needs
  updating, not the code.
- The cookie is first-party only when the storefront and the API share an origin (`VITE_API_BASE_URL=/api/v1`, the
  documented setup). If the live storefront on Vercel calls the Render API on a different domain, the cookie becomes a
  third-party cookie that Safari / Chrome block - fix with a Vercel rewrite `/api/:path*` -> the API, not with
  SameSite=None.
- Scope: affiliate marketing is not in the FRD or the signed SOW - same bucket as A-10 (B2C additions). Raised in
  PROJECT_STATE; rates default to 0% until Super Admin sets them, so nothing is paid by accident.
- Card payments without a saved-card token have no stable fingerprint from Razorpay, so the payment check covers UPI and
  tokenised cards; phone/email/account checks still apply to every order.

**Deploy:** `prisma migrate deploy` + generate + API restart; set `AFFILIATE_COOKIE_SECRET`; rebuild admin + customer.
Then Super Admin sets category rates under Affiliate Commission Rates (all 0% until then).

**Next:** browser click-through of `/affiliate` and the three admin screens; client confirmation of rates, hold-from
(order vs delivery date) and TDS handling on payouts.

## 2026-10-05 (latest +1) — Raunak (via agent) — Affiliate landing page, notifications, real product share

**Did:**
- **Public landing page** `/affiliate-program` (alias `/become-an-affiliate`), no sign-in needed: hero with "earn up to
  X%", how it works (3 steps), live commission rate per category, benefits, when commission becomes yours, FAQ, terms,
  closing CTA. "Join now" -> login -> `/affiliate` (apply form); signed-in affiliates get "Go to your dashboard".
  Signed-out visitors to `/affiliate` are now sent here instead of to login. Linked from the desktop footer.
- **`GET /storefront/affiliate/program`** (public, new): rules + rates. Only lists categories that are active, have
  products of their own and earn > 0%, so the page never advertises a rate nothing pays.
- **Notifications** to the affiliate's storefront inbox (+ push when FCM is configured) on approve, reject (with reason),
  suspend, reactivate and payout. New `NotificationsService.notifyCustomerAccount()` - best-effort, never throws.
- **Product page Share button** was a stub (only showed "copied"). It now shares/copies the real link; for an approved
  affiliate it is their own `?aff=CODE` link (Amazon SiteStripe-style).

**Contract changes:** `GET /storefront/affiliate/program` (new, public). No migration.

**Verified:** `e2e-affiliate-flow.py` ALL PASSED on a fresh DB (new checks: public program data incl. inherited rates,
approval/rejection/payout notifications). `jest src/affiliates src/notifications` 44/44; customer `tsc`, `vitest` 30/30,
`vite build` OK. Not click-tested in a browser.

## 2026-10-05 (latest +2) — Raunak (via agent) — Affiliate landing page redesigned (Amazon Associates layout, Desi Tokri look)

**Did:** the affiliate-program page rebuilt as a standalone microsite (now OUTSIDE the store shell, like Amazon's program
site): slim sticky header (logo + "Affiliates", How it works / Commission / Calculator / FAQ anchors, Sign in, Sign up),
hero "Recommend real desi food. Earn on every tokri." + "Share karo, kamao." with an illustrated tokri carrying the top
live rates, Sign up -> Recommend -> Earn cards, live rate band, earnings calculator (category rate x monthly sales,
labelled an estimate), "who it's for" cards, click-to-payout steps, FAQ, repeated CTA, mini footer. Emerald + haldi +
kesar on kraft. No testimonials on purpose (none exist yet - add real ones when the client has them). Checked with
headless-Edge screenshots at 1366 and 500 px against the e2e API; no overflow. Contract changes: none.

## 2026-10-05 (latest +3) — Raunak (via agent) — Affiliate landing hero restyled to the client's reference

**Did:** hero of the affiliate-program page now follows the supplied grocery-hero reference: off-white left with a
two-line eyebrow, very large headline "Share Desi Food, Earn With Every Tokri" (Tokri in green), yellow pill CTA, and a
social-proof pill; right side a slanted emerald panel with a giant outlined vertical "TOKRI", the existing
`/images/snacks-basket.jpg` in an arched frame, and three floating badge cards. Deliberately NOT copied from the reference:
the review score / stock avatars - the badges show live data (top rate, tracking days, ₹0 to join) and the proof pill
shows the real active-affiliate count only once it is 10+. The SVG tokri illustration was removed. Screenshot-checked at
1366 and 500 px. Contract changes: none.

## 2026-10-05 (latest +4) — Raunak (via agent) — Legal consent on sign-in, Super Admin-managed Conditions/Privacy, single affiliate sign-in

**Did:**
- **Affiliate page:** one "Join / Sign in" button instead of "Sign in" + "Sign up" - mobile OTP login already signs existing
  users in and creates new accounts, so both buttons went to the same screen. "Already an affiliate? Sign in" removed.
- **"By continuing, you agree to Desi Tokri's Conditions of Use and Privacy Notice."** under the customer login, the
  retailer (Store Partner) login and the retailer registration form (`components/LegalConsent.tsx`), linking to the
  audience's own documents.
- **Storefront legal pages** `/legal/:audience/:doc` (customer|retailer x conditions-of-use|privacy-notice; aliases
  `/conditions-of-use`, `/privacy-notice`) render what Super Admin publishes in the existing **Terms & Privacy Policies**
  screen (`LegalPolicy`, `GET /public/legal-policies/:audience/:type`; server default until one is saved). New "Legal"
  section on both the customer and retailer profile menus.
- **Security fix:** `GET|PUT /legal-policies` had no permission check - any signed-in staff member of any role could
  rewrite the published Terms/Privacy. New keys `legalPolicies.view` / `legalPolicies.manage` (Super Admin only by
  default); admin nav entry uses `legalPolicies.view` (was `users.view`); editor read-only without manage. Public routes now
  400 on an unknown audience/type (was 500).

**Contract changes:** new permissions `legalPolicies.view`, `legalPolicies.manage`; `PUT /legal-policies` now 403 for
staff without it (verified: Super Admin 200, Branch Manager 403). No migration.

**Other developer needs to know:** the built-in default CUSTOMER/RETAILER policy texts still say "SVV Balaji" - Super
Admin should publish Desi Tokri versions before launch. If a non-Super-Admin role needs to edit policies, grant
`legalPolicies.manage` from Roles & Permissions.

**Verified:** live against the throwaway e2e API (save as SA -> served on the storefront page; BM refused); headless-Edge
screenshots of customer login, retailer login, legal page and affiliate header. Backend tsc + `jest src/auth/permissions
src/affiliates` 45/45; customer tsc, vitest 30/30, vite build; admin tsc + vite build.

---

### 2026-10-07 - Raunak (agent) - Affiliate program page: app-view layout

- `svv-balaji-customer/src/pages/AffiliateProgramPage.tsx`: added an app view under 767px (the store's mobile breakpoint)
  with tiers for small phones (<375px) and large phones/small tablets (480-767px). Hero carousel is now compact
  (156px / 140px small / 184px large, was ~300px+ stacked). App bar with back button, step rows, swipe rail for
  "who it's for", vertical payout timeline, and a sticky bottom "Join now" bar. All CSS is inside max-width media
  queries, so desktop (>=768px) is visually unchanged. No API/contract changes.

**Verified:** customer tsc; headless-Edge screenshots via CDP device emulation at 320/375/414/600/1280 with no
horizontal overflow.


## 2026-10-07 — Admin order process: one next step, rider-offer timing, status override (Raunak, via agent)

Reported: staff could not tell what to do next (Pack button still showing after packing), the admin showed "Dispatch"
while a rider was being found, a rider's accept sometimes said "timed out" with time still on the clock, and there was
no way to change an order's status by hand.

- **Two competing button sets (cause of the confusion).** The order header offered the plain Mark packed / Dispatch /
  Mark delivered endpoints while the Pack & Deliver tab ran scan -> rider -> OTP. For storefront orders the header now
  shows only a guide button; a progress bar + "next step" banner (`admin/src/pages/sales/fulfilmentGuide.ts`) reads the
  status and the rider-app delivery. Staff-placed (B2B) orders keep the old step buttons.
- **Pack & Deliver tab** shows the live delivery: offered riders with a server-timed countdown, assigned rider, or
  "nobody accepted - assign". Manual assign stays available ("Assign a different rider").
- **Behaviour change:** `POST /orders/:id/assign-rider` with a *registered* rider's phone no longer moves the order to
  DISPATCHED; it stays PACKED until the rider's pickup (as with a broadcast accept). Outside drivers unchanged.
- **Offer timing (`dispatch.service.ts`).** `OFFER_GRACE_MS = 4000`: accept is honoured until deadline + 4 s; the sweep
  expires offers only after that. A too-late accept now throws **409 `OFFER_EXPIRED`** (was 200 `{status:'EXPIRED'}`, which
  the rider app treated as success). `GET /rider/offers` (and the dashboard's offers) add `secondsLeft`; the rider app
  rebuilds `expiresAt` on the phone's clock from it and only shows "assigned" on `status === 'ACCEPTED'`.
- **Status override:** `POST /orders/:id/override-status {status, reason}`, permission **`orders.override`** (new, Super
  Admin only by default). Forward runs every skipped step for real (allocate FIFO, batches marked checked, stock out +
  tax invoice, loyalty) - only scan/rider/AWB/OTP are skipped. Back only before dispatch: PACKED -> ALLOCATED (scans
  cleared) and ALLOCATED/PACKED -> CONFIRMED (batch reservations released). CANCELLED uses the normal cancel rules.
  Delivery tasks: cancelled on back/deliver/cancel; on -> DISPATCHED only tasks still waiting are cancelled (a rider who
  has it keeps it). Timeline gets each step plus `STATUS_OVERRIDE` with "from → to: reason".
- `GET /orders/:id` now also returns `deliveryTask` (latest task, rider, open offers with `secondsLeft`).

**Contract changes:** new route `POST /orders/:id/override-status`; new permission `orders.override`; `GET /orders/:id`
adds `deliveryTask`; `GET /rider/offers` adds `secondsLeft`; rider accept of an expired offer is now 409 `OFFER_EXPIRED`;
assign-rider (app rider) no longer dispatches. No migration.

**Verified:** new `e2e-order-override-flow.py` ALL PASSED 41/41 (twice, fresh DBs), incl. traceability of an
override-delivered pack back to the farmer; `e2e-broadcast-dispatch-flow.py`, `e2e-rider-flow.py`,
`e2e-retailer-routing-flow.py`, `e2e-returns-flow.py` (79, needs `SHIPROCKET_WEBHOOK_TOKEN` from `.env`) all pass;
`jest src/sales src/delivery src/checkout src/auth/permissions` 164/164; tsc clean in backend, admin, rider, customer,
field. Headless-Edge screenshots of the order page in Allocated / Packed-offered / Packed-needs-rider / rider-coming
states and the Change status dialog. Not click-tested on a real phone.

**Also:** removed a stray `<<<<<<< HEAD` line left in this file by the 5 Oct merge (no other conflict markers).
`OrderDetailDrawer.tsx` is not imported anywhere (dead code) and still has the old step buttons.

## 2026-10-07 (later) — Fix: "Transaction already closed" on Assign rider (Raunak, via agent)

- **Symptom:** `POST /orders/:id/assign-rider` (and so the order screen's Assign rider) failed with Prisma
  "Transaction API error: Transaction already closed" from `DispatchService.assignManually`.
- **Cause:** interactive transactions default to a 5 s limit (2 s to get a connection). Against the hosted Render
  Postgres (~200-400 ms per round trip) the dispatch transactions - row locks + ~10 queries - run past it and Prisma
  aborts them (rolled back, nothing half-written). Not new to today's change; it shows up on a remote DB, not locally.
- **Fix:** `src/common/tx-options.ts` `LONG_TX = { maxWait: 10s, timeout: 30s }` (the values SalesService's stock
  transactions already used) on every transaction in `dispatch.service.ts` (8: task creation, offer round, accept,
  staff assign, pause/resume, outside-driver hand-over, re-attempt, sweep expiry), `task-flow.service.ts` (COD) and the
  status-override transaction. Use `LONG_TX` for any new multi-query transaction.
- **Verified:** tsc; jest sales/delivery/checkout 142/142; `e2e-broadcast-dispatch-flow.py` and
  `e2e-order-override-flow.py` ALL PASSED on fresh DBs. **Deploy:** API restart.

## 2026-10-07 (later) — Notifications: customers get 3 per order; staff get alerts for everything that needs them (Raunak, via agent)

**Customer / retailer (storefront) push + inbox** - `notifications/customer-order-notifications.service.ts`
- Only three order moments notify now (client request): **Order accepted** (CONFIRMED), **Out for delivery**, **Order
  delivered**. "Out for delivery" = rider-app trip start (OUT_FOR_DELIVERY); for a local order handed to an outside driver,
  DISPATCHED; for courier orders, the courier's OUT_FOR_DELIVERY scan. Placed, packed, rider assigned, picked up, arrived,
  failed attempt, returned to store, re-attempt, **cancelled** and courier booking/scans no longer push (still on the
  order's tracking timeline). Return / exchange updates still notify (separate flow).
- Repeats dropped: the same message for the same order within 30 min is not sent again (double clicks, retries).
- Customer tracking history (`storefront-orders.service.ts` `shopperTimeline`): repeats of the same step + detail within
  30 min collapse to one; staff-only steps hidden (SCANNED, OTP_FAILED, STATUS_OVERRIDE, READY_FOR_PICKUP).

**Staff alerts** - new `realtime/staff-alerts.service.ts` (`StaffAlertsService.notify`, global, never throws)
- One alert = header-bell entry (AppNotification STAFF) + live pop-up on open dashboards (socket `alerts:new`) + browser
  system notification (VAPID web push; `public/sw.js` skips it when the dashboard is the focused tab).
- Sent for: new storefront order (orders.view, branch-scoped), rider registered (riders.manage), rider document uploaded
  (riders.verify), customer / retailer return or exchange request (returns.b2c/b2b.manage), affiliate application
  (affiliates.review), retailer registration (customerAccounts.review), support ticket (supportTickets.reply). Recipients
  = active staff whose role holds that permission (Super Admin always).
- Before, only new orders pushed, and only when no dashboard tab was open. The old gateway-only path is removed.
- Admin header button is now "Turn on alerts" for **every** staff member (was orders.view only); a browser that already
  allowed notifications re-registers silently on sign-in. `POST/DELETE /notifications/push/subscribe` no longer require
  orders.view.

**Contract changes:** socket event `alerts:new` {type,title,body,link,tag}; push subscribe open to all staff; customer
notification set reduced as above. No migration.

**Verified:** `e2e-order-override-flow.py` 53/53 incl. new section F (customer inbox exactly 3 per order across rider-app,
outside-driver and override paths; cancelled order only "accepted"; double-clicked rider assignment shows once in history;
override hidden; staff bell has new order / rider registered / rider document / support ticket); `e2e-rider-flow.py`
(assertions updated to the new rule), broadcast and returns e2e pass; jest notifications 28/28, delivery/returns/
affiliates/storefront pass except the known pre-existing "pending retailer cannot sign in" test; tsc backend + admin.
**Not verified:** a real browser receiving the VAPID system notification (needs a real push endpoint) - test by clicking
"Turn on alerts", closing the tab, and placing an order. **Deploy:** API restart + admin app (new sw.js).

## 2026-10-07 (later) — Per-product return window, drives returns and the affiliate hold (Raunak, via agent)

- **Product field `returnWindowDays`** (admin product form, Basic tab: "Return / exchange window", days). Blank = the
  channel default in Return Settings; **0 = not returnable / exchangeable**. Frozen onto each order line
  (`OrderItem.returnWindowDays`) at placement in storefront checkout and staff order creation, so a later change never
  rewrites placed orders. Migration `20261007150000_product_return_window` (two nullable INT columns).
- **Returns / exchanges** (`returns.service.ts`, `returns.logic.ts` `lineWindowHours`): each line is checked against its
  own window from delivery (else the channel's return / exchange hours). Eligibility now returns per item
  `returnWindowDays`; a 0-day line gets "This product cannot be returned or exchanged" / `ITEM_NOT_ELIGIBLE`. Staff
  override still bypasses.
- **Affiliate hold** (`affiliate.logic.ts` `holdFor`, ledger): a line whose product has its own window is held exactly
  that many days **from delivery**; lines without one keep the program hold (Affiliate Settings, default 7 from order
  date). 0 days = matures on delivery. On delivery, `onOrderDelivered` rewrites pending release dates to delivery + window
  (called from `SalesService` DELIVERED, best-effort), so the affiliate dashboard shows the real date.
- Storefront product page shows the enforced window (`returnWindowDays` on the product detail API: product's own, else
  the channel default, 0 when returns are off) instead of the hard-coded "7 Days Return". Affiliate pages say "held until
  each product's return window closes (usually N days)".

**Contract changes:** product create/update + read `returnWindowDays`; order items carry `returnWindowDays`; storefront
product detail adds `returnWindowDays`; returns eligibility items add `returnWindowDays`.

**Verified:** `e2e-affiliate-flow.py` 73/73 incl. new section J (window set, shown on product page, frozen on the line,
return closes delivery+3d, 0-day refused, commission held 3 days despite a 0-day program hold, 0-day commission matures on
delivery, clearing falls back to 7); `e2e-returns-flow.py`, `e2e-order-override-flow.py` pass; unit tests for
`holdFor` / `lineWindowHours`; jest affiliates/returns/sales/checkout/products/storefront pass except the known
pre-existing retailer sign-in test; `migrate diff` against the migrated throwaway DB: no difference; tsc backend, admin,
customer. **Deploy:** `prisma migrate deploy` + generate + API restart + admin and customer apps.

## 2026-10-07 (later) — Customer / retailer storefront: desktop + mid-size layouts (Raunak, via agent)

UI only, `svv-balaji-customer` (customer and retailer use the same pages). **Phones (< 768px) are unchanged** - every new
rule is inside a `min-width: 768px` (or 1024px) media query, and mobile card order is preserved.

- **Header (768-1099px):** it overflowed (cart button cut off at 1024 / 820). Secondary bits now hide at mid widths:
  announcement text, phone number (< 900), account name, "My Cart" label. Class hooks `hdr-*` in `DesktopHeader.tsx`.
- **`layout/DesktopPageHeader.tsx`** (new): breadcrumb + title + subtitle + actions, aligned with the header container;
  replaces the phone "<- Title" app bar on desktop (the app bar is `mobile-flex` / `mobile-only` now).
- **Layout utilities** appended to `styles.css`: `dk-container` (header-width container, desktop only), `dk-wide`,
  `dk-readable` (960px), `dk-form` (760px), `dk-grid-2` (content + 380/400px side column from 1024px),
  `dk-sticky` (clears the sticky header), `dk-cards` (auto-fill card grid), `dk-side-only` / `dk-inline-only`,
  `dk-align` (align a page's own container to the header).
- Pages: **Orders** (header + 2-up order cards), **Order details** (bill + order details in a sticky right column from
  1024px), **Addresses** (card grid, "Add new address" in the header), **Wishlist** (card grid), **Returns**, **Return
  request** (form width), **Rewards**, **Ledger & Credit** (retailer), **Notifications** ("Mark all read" in the header),
  **Search** (search box in the content column, no duplicate full-width bar), **Help**, **Affiliate**, **Refer** (phone
  bar hidden). **Cart:** items column + 400px sticky summary (was 50/50), "1 item". **Checkout / product page:** widths
  aligned to the header, sticky summary clears the header.

**Verified:** headless-Edge screenshots of 16 pages at 1440 / 1024 / 820 (signed-in shopper with cart and orders, on the
throwaway API) - no horizontal overflow at any width; phone captures at 390 unchanged; customer `tsc` and `vite build`.
Not click-tested by hand. No API changes.

## 2026-10-07 (later) — Storefront loading states: skeletons, no guest flash, footer stays down (Raunak, via agent)

Reported: while a page fetches, sections go blank and on desktop the footer jumps up under the header, then drops when
the data arrives. Checked by holding every `/api/v1` call 2.5 s in headless Edge and capturing mid-load.

- **Footer:** `.store-content` is at least `100dvh - 100px` on desktop, so the footer always starts below the fold.
- **`layout/PageSkeleton.tsx`** (new): placeholder shaped like the page (`account` / `catalog` / `detail` / `home`,
  picked from the route; `ProductTiles` exported for in-page use). Replaces the "Loading Storefront…" Suspense text
  and the account guard's spinner.
- **Real bug fixed - guest flash:** while a signed-in session was being restored (refresh + /me), every page rendered as
  a GUEST: header "Sign In", My Orders "Sign in with OTP", cart "No Delivery Address Selected" - and a retailer would
  briefly see consumer prices. `StoreShell` now shows the skeleton while `initialising` (guests have no session to
  restore, so no wait for them) and the header shows a placeholder instead of "Sign In".
- **Per page:** product page and product listing (tile skeletons, were a spinner), Notifications (list skeleton),
  Wishlist (waits for the list before "Nothing saved yet"), Profile stats (placeholders, never a misleading "0 pts" /
  "0 orders"), Cart delivery-address card (placeholder, never "No Delivery Address Selected" while loading).

**Verified:** slow-API captures at 1440 and 390 for orders, cart, profile, notifications, wishlist, product, listing,
home; customer `tsc` + `vite build`. Phones keep their layout (skeletons only while loading). No API changes.

## 2026-10-07 (later) — Admin: affiliate opens as a full page, not a drawer (Raunak, via agent)

- New `svv-balaji-admin/src/pages/affiliates/AffiliateDetailPage.tsx` at **`/affiliates/:id`** (guarded by
  `affiliates.view`), laid out like the order / customer detail pages: header card (back, name, code, status, applied /
  reviewed dates, Approve / Reject / Suspend / Reactivate with the reason dialog), status alerts (pending review,
  rejected / suspended reason), left column (profile, promotion, payout), right column (6 stat cards: clicks, orders,
  on hold, payable now, paid, taken back) and tabs: commission per item, orders through their links (linked to the
  order page), payouts.
- `AffiliatesPage.tsx`: the drawer is gone; clicking a row or Review / Open navigates to the page. `CommissionLedger`
  is exported and takes `affiliateId` (+ `bare`) so the page reuses it.
- Staff alert for a new / repeat affiliate application now links to `/affiliates/<id>` (was the list).

**Verified:** admin `tsc` + `vite build`, backend `tsc`; `e2e-affiliate-flow.py` ALL PASSED; headless-Edge screenshot of
the page for an affiliate with commissions, returns and two payouts. No API changes (uses existing detail /
commissions?affiliateId / attributions?affiliateId / payouts?affiliateId).

## 2026-10-07 (later) — Super Admin Coin & Points Ledger (Raunak, via agent)

There was no all-customer view of coin / point movements (only per customer in Referral Management / customer page,
and per order). New:

- **API (read-only), `loyalty.view`:** `GET /loyalty/ledger` - every `CoinTransaction` newest first with customer
  (code, channel, phone), order, referral ("A referred B"), staff member, expiry; filters `reason`, `source`
  (LOYALTY | REFERRAL), `channel`, `from` / `to` (YYYY-MM-DD IST, inclusive), `search` (customer name / code / phone or
  order number), `customerId`; `page` / `limit` (max 100). `summary` = issued (loyalty earned + referral rewards), used
  at checkout (net of cancellation give-backs), taken back (returns), expired, staff +/-, customers, entries, by-type
  breakdown - same filters except type; `outstanding` = what customers of the channel hold now.
  `GET /loyalty/ledger/export` = same filters as CSV (up to 20,000 rows). Bad filter values -> 400.
  `src/loyalty/coin-ledger.service.ts`.
- **Admin page** `/loyalty/ledger` "Coin & Points Ledger" (menu: Referrals, Affiliates & Loyalty, after Loyalty
  Rewards): totals cards, filters, table linking customer and order pages, by-type breakdown, Export CSV.

**Verified:** new `e2e-coin-ledger-flow.py` (run after `e2e-loyalty-flow.py` on the same fresh DB) ALL PASSED - paging
covers every row, summary equals the sum of rows, every filter, CSV line count, 400s, Branch Manager 200 / Logistics
403; backend + admin tsc, admin build; screenshot of the page. No migration.

## 2026-10-08 — "Not built or still fake" pass: reports, finance, credit notes + GSTR-1, rider payouts, undelivered close, live rider map (Raunak, via agent)

Went through everything that was missing or showing made-up data and built it against real data. **Three migrations;
deploy them in order.** Every new screen is behind a new permission key (registry + `shared/auth/permissions.ts`); A-14
backfills them onto configured roles on boot.

**Fakes removed**
- Admin **Customers** list no longer falls back to `MOCK_CUSTOMERS` when empty. **Customer detail** read every customer
  and searched them (broke past page 1) and showed invented orders, coins, reviews, "₹2,070 LTV", "4.8 ★" and an "admin
  note": now `GET /customers/:id` (adds `stats`: orderCount, lifetimeValue, lastOrderDate, averageRating, reviewCount;
  order rows carry `_count.items`) + the existing wallet / reviews endpoints.
- **Commerce dashboard** ("₹12.4L / ₹3.2L", "234 active carts", fake low-stock list) -> new `GET /dashboard/commerce`.
- **Earnings & Financial MIS** (`/earnings`, 1,480 lines of mock) rewritten on `GET /reports/finance`.
- Rider app **Earnings**: the "Withdraw funds" button only showed a toast; "Available" was this week's earnings,
  "Total earned" double-counted, Weekly/Monthly did nothing and the bars had invented heights with no data. Now: Unpaid /
  Today / This week / Paid out so far from `GET /rider/payouts`, payouts in the history, flat bars when empty.
- `pages/complaints/ComplaintsPage.tsx` (mock) is dead code - `/complaints` already redirects to Support Tickets. Left in
  place (agent could not delete files); safe to delete.

**New backend** (`src/reports/`, `src/invoices/credit-notes.*`, `gstr1.*`, `src/delivery/earnings/payouts.service.ts`)
- `GET /reports/sales` (+ `/export` CSV) - `reports.sales` (BM, ST): KPIs vs previous period, trend (day/week/month),
  sources, top products, categories, states, status mix, B2B reorder cycles (due / overdue at 1.5x usual gap), monthly
  cohorts. Gross margin explicitly unavailable (no product cost - FRD34 Q1).
- `GET /reports/finance` - `reports.finance` (BM): billed vs paid per channel (B2C / B2B / POS), money received by mode
  (online, COD cash/UPI, credit receipts, POS), refunds, GST net of credit notes, receivables ageing, payables. Note:
  `Order.amountPaid` only tracks credit receipts; online / COD-paid orders are PAID without it - the report uses status.
- `GET /dashboard/commerce` (dashboard.view).
- **GST credit notes** (migration `20261008120000_credit_notes`: `credit_notes`, `credit_note_lines`,
  `gst_settings.creditNotePrefix` default CN). `POST /invoices/:id/credit-notes` (`creditNotes.issue`, BM) - per line a
  quantity, an amount, or both; never beyond what was invoiced; s.34(2) deadline (30 Nov after FY end) enforced; B2B notes
  get an IRN (type CRN) when the invoice has one. `GET /credit-notes`, `/credit-notes/:id`, `/invoices/:id/creditable`,
  `POST /credit-notes/:id/cancel` (own month only). **Automatic:** refunded returns get a note (net of return shipping /
  restocking kept); **POS refunds** now cancel the invoice only in the same IST month (and IRN window), otherwise issue a
  full credit note (they used to be refused). **An invoice with live credit notes can no longer be cancelled.**
- **GSTR-1** `GET /gst-returns/gstr1?month=YYYY-MM` (+ `/download` JSON) - `gstReturns.view` (Super Admin only by
  default): b2b, b2cl (inter-state B2C over ₹1 lakh), b2cs net of notes, cdnr, cdnur, nil, HSN split B2B/B2C, doc_issue,
  warnings. For review in the offline tool - nothing is filed.
- **Rider payouts** (migration `20261008140000_rider_payouts`: `rider_payouts`, `rider_earnings.payoutId`).
  `GET /rider-payouts/due`, `GET /riders/:id/payouts/preview`, `POST /riders/:id/payouts` (`riderPayouts.record`, BM:
  every unpaid line up to a date, bank/UPI need a reference, optional COD cash set-off written to the cash ledger),
  `GET /rider-payouts[/:id]`, `POST /rider-payouts/:id/void`, rider `GET /rider/payouts`.
- **Close undelivered** (migration `20261008160000_undelivered_refund`: RefundWalletReason UNDELIVERED_REFUND).
  `POST /orders/:id/close-undelivered` (`orders.closeUndelivered`, BM): DISPATCHED order whose goods are back (task
  RETURNED_TO_STORE, courier RTO delivered, or `goodsInHand`) -> packs STOCK_IN to their original batches, allocations
  released, online prepaid amount to the Refund Wallet, coins / wallet / coupon / affiliate reversed, CANCELLED, then the
  invoice cancelled or credited. Timeline events CLOSED_UNDELIVERED, GST_REVERSED (hidden from shoppers).
- **Live rider location** `GET /storefront/orders/:no/live-location` - own LOCAL order only, only while PICKED_UP /
  OUT_FOR_DELIVERY / AT_DROP; first name, last fix, distance, `stale` > 2 min. Rider app now sends location every 10 s
  while carrying (30 s otherwise).

**New admin screens:** Sales Analytics (`/reports`), GSTR-1 (`/gst-returns`), Rider Payouts (`/riders/payouts`), Credit
notes tab + panel in Tax Invoices, "Could not be delivered - close order" on the order page. Small SVG chart kit
`components/charts.tsx` (no new dependency). **Customer app:** live map card on order tracking - **adds `leaflet@1.9.4`**
(same version as admin / rider).

**Verified** (throwaway local DB + API on :3110): new `e2e-reports-flow.py` 44/44 (figures cross-checked against the DB,
branch scoping, 403s), `e2e-credit-notes-flow.py` 41/41, `e2e-rider-payouts-flow.py` 27/27 (incl. a 3-way race),
`e2e-undelivered-flow.py` all pass (incl. the FG pack tracing to the same farmer before and after), `e2e-live-location-
flow.py` 8/8; `e2e-pos-flow.py`, `e2e-returns-flow.py`, `e2e-receivables-flow.py`, `e2e-loyalty-flow.py` still pass.
Jest 810/811 (only the known pending-retailer test). tsc + `vite build` for admin, customer, rider. Headless-Edge
screenshots of every new screen at 1440. **Not click-tested by hand; admin panel at phone width not checked.**

**Deploy:** `prisma migrate deploy` (3 migrations) + generate + API restart + admin, customer (npm install) and rider apps.

**Still open (blocked, not built):** real GSP + e-way bills (A-11), franchise module (future scope), in-app chat /
masked calling (provider decision), FRD34 production cost / machine utilisation reports (client answers).

**Agent incident, logged for honesty:** while seeding test data, `e2e-receivables-flow.py` was run twice without
`DATABASE_URL` exported; its Prisma cleanup steps read `.env` (hosted Render DB). Every statement targeted a UUID created
seconds earlier on the local test DB and failed, so nothing on the hosted DB could have matched - but check if anything
looks odd there.

## 2026-10-08 (later) — Review fixes on the "not built or still fake" pass (Raunak, via agent)

- **Sweep starvation (real bug):** the credit-note sweep took 50 refunded returns without a note, unordered; returns that can
  never get one (past the s.34(2) deadline, nothing left to credit) would hold those slots forever and new returns would never
  be credited. Now newest first. The dispatch sweep's auto re-attempt had the same shape (pre-existing, worsened by closed-
  undelivered orders): now only orders still DISPATCHED with no live attempt, newest first.
- **Finance MIS** now counts refunds of orders closed as undelivered (Refund Wallet `UNDELIVERED_REFUND`) under Refunds, per
  channel. `refunds.undelivered` added to `GET /reports/finance`.
- **Report date defaults:** only `to` given used to report one day; now the 30 days ending at `to` (only `from` -> to today).
- Lint: unused imports / dead lazy imports removed (admin App, navigation, customer pages, OrderDetailParts; backend
  fulfillment, credit notes). No behaviour change.

Verified: jest reports/invoices/delivery/sales 180/180; `e2e-reports-flow.py`, `e2e-undelivered-flow.py` ALL PASSED; sweeps run
with no errors in the API log; admin + backend tsc and eslint clean on touched files. No migration.

## 2026-10-08 (later) — Google Maps: address search + live tracking map (Raunak, via agent)

**Env (keys are NOT in git):** backend `GOOGLE_MAPS_API_KEY` (server: Places, Geocoding, Routes); customer
`VITE_GOOGLE_MAPS_API_KEY` (browser: Maps JavaScript). Both blank in `.env.example`; blank = everything falls back to
OpenStreetMap / straight-line distance / typing the address. The key currently used is one unrestricted key for both -
**restrict it** (browser: HTTP referrers; server: separate key, IP-restricted) before production.

**What the key's Google project has enabled (checked 8 Oct):** Maps JavaScript, Geocoding, Places (legacy) - yes.
**Routes API and Places API (New) - NOT enabled.** Enable both in Cloud console for road routes / ETA and the newer Places.

- Backend `src/maps/` (global `MapsModule`, `MapsService`): Places autocomplete + details (tries New, falls back to legacy;
  backs off 10 min from an API that says "not enabled"), reverse geocode, Routes `computeRoutes` (TWO_WHEELER, traffic aware,
  cached 90 s per key). Every call has a 4 s timeout and returns empty / null instead of throwing.
- New storefront routes (customer sign-in required, so the quota cannot be spent anonymously):
  `GET /storefront/maps/autocomplete?input&session[&lat&lng]`, `GET /storefront/maps/place/:placeId?session`,
  `GET /storefront/maps/reverse?lat&lng`. `session` = one UUID per address search (Google bills it as one session).
- `GET /storefront/orders/:no/live-location` adds `route: { etaMinutes, distanceMeters, polyline } | null` (null until Routes
  is enabled; not computed from a stale fix). `distanceKm` is by road when a route exists.
- Customer app: `src/maps/googleMaps.ts` loader (lazy, key-less / blocked / `gm_authFailure` -> Leaflet fallback);
  `LiveRiderMap` on Google Maps (rider marker glides between fixes, POIs hidden, road route drawn when available, dashed
  straight line otherwise, "~N min" ETA); address form gets a Google search box ("powered by Google") that fills area,
  city, state, pincode and pins the location; "Use my current location" now fills empty fields by reverse geocode.
  Adds dev dependency `@types/google.maps@3.58.1`.

**Verified live against Google** with the key: autocomplete (legacy fallback) returns Arera Colony suggestions, place
details and reverse geocode fill city / state / pincode, 401 without sign-in, 400 on a bad session; headless-Edge: Google map
renders on order tracking, typing "Arera Colony E" lists suggestions, choosing one filled E-7 Arera Colony / Bhopal /
462016 / Madhya Pradesh. `src/maps` unit tests 7/7 (fallback New -> legacy, Routes disabled -> null and cached, no key -> no
calls). `e2e-live-location-flow.py` still ALL PASSED. customer tsc + build, backend tsc + eslint clean.

**Not done:** dispatch ranking by road distance (needs Routes enabled to verify; `MapsService.route` is ready), Advanced
Markers (needs a Map ID - legacy `google.maps.Marker` used, deprecated but supported), admin / rider / field maps (still
OpenStreetMap by design). Google ToS: Google route / Places data is shown only on Google maps; the Leaflet fallback draws
straight lines only.

## 2026-10-08 (later) — Product page pincode check was a mock; now real (Raunak, via agent)

`ProductDetailPage.tsx` decided delivery by pincode prefix (500/506 = "Quick, today 7:30 PM", 400/501 = "Standard ₹40",
everything else "Delivery not available") - so e.g. 452001 Indore showed "not available". Replaced with
`GET /storefront/delivery-check?pincode&productId&quantity[&b2b=true]` (public, `src/checkout/delivery-check.service.ts`):
the pincode is located with Google Geocoding (cached in memory per pincode; `MapsService.geocodePincode`), then the SAME
decisions as checkout run - Quick zone (`ZonesService.quickDecision`), same-day outlet in range with stock, else courier from
the central warehouse (`FulfillmentRouterService.resolve`), ETA via `etaWindow`, fee rule from Checkout Settings, COD from
settings. Response is marked `approximate` (pincode area, not a door); checkout re-decides on the exact pin.
`unavailableReason` explains a no (e.g. "Not in stock for delivery to this pincode right now"). The page's Cash on
Delivery badge now hides when COD is switched off.

Verified on the throwaway DB: 452001 -> same day from Indore City Express Outlet (29-44 min, free above ₹499); 110001 ->
not in stock (product only stocked at the Indore outlet, none at the central warehouse - checkout refuses the same way);
invalid pincode -> 400; repeat pincode answered from cache (7 ms). Screenshot of the product page. jest maps + checkout 34/34.

**Still fake, not touched:** the header "Delivering to Central Hub, Sec 18" (HomePage.tsx:221, DesktopHeader.tsx) is
hard-coded text; the cart's pre-quote delivery estimate falls back to an invented "₹50 under ₹500" before an address is chosen.

## 2026-10-09 — Home Sections product picker redesigned (Raunak, via agent)

Admin → Homepage Sections drawer: the "Select Products to Display" multi-select dropdown is replaced by
`svv-balaji-admin/src/pages/home-sections/ProductPicker.tsx` (a Form.Item control, same `productIds: string[]` value - no
API change). It has a search box (name / SKU / brand / pack size), Main category and Sub-category filters (sub list narrows
to the chosen main; derived from `product.category` + `category.parent`), "Select all shown" with indeterminate state,
"Selected only" toggle, and a checkbox list with thumbnail, pack, SKU and category › sub-category. A tray on top shows the
picked products numbered in selection order (that order is what's saved) with one-click remove / Clear all. Drawer widened
600 → 760. Also removed unused imports in `HomeSectionsPage.tsx`. admin tsc + eslint clean (one pre-existing hook warning).

## 2026-10-09 (later) — Homepage sections fully admin-managed; outlet State/District pickers (Raunak, via agent)

**Homepage.** "Best of the Basics", the "Starting from ₹X" price strip and "Popular Products" were hard-coded in the
customer `HomePage.tsx` and invisible in Admin → Homepage Sections. `HomeSection` now has `kind`
(`PRODUCTS` hand-picked | `DAILY_STAPLES` | `TOP_PICKS` auto from the product flags | `PRICE_DEALS` tiles), `layout`
(`SHELF` | `GRID`), `productLimit` and `tiles` (JSON). Migration `20261009100000_home_section_kinds` adds the columns and
**inserts the three former blocks as rows** (positions 10/20/30, same copy). `GET /storefront/home-sections` now returns
`kind`, `layout`, `tiles[]` (with `categorySlug` / `parentCategorySlug`) and drops empty sections; admin list previews
products for auto kinds too. Customer HomePage renders only these sections (one `ManagedSection` renderer, old card
markup kept). Admin drawer: section-type selector, card style, price-tile editor (`PriceTilesEditor.tsx`, live preview,
category link, colour). Also fixed: section "View All" linked to `/products` (no such route) - removed; `ProductsPage`
accepts `?sub=<slug>` so a tile can open a sub-category.

**Deploy:** run `prisma migrate deploy` on the hosted DB and restart the API (the running dev API locked the Prisma
engine DLL, so `prisma generate` wrote types but not the DLL - restart picks it up). Verified on throwaway DB
`svv_homesec_e2e` + API on :3110: the three sections come back, PATCH with a sub-category tile resolves
`/products/atta-flour?sub=chakki-atta`, bad colour → 400.

**Outlets.** Register/Edit store: State and District are searchable dropdowns (district list follows the state; free
text for states with no list). State saves the GST name ("Delhi", not "Delhi (NCT)") and adds Ladakh / Andaman.
`stateCodeFromName` now also ignores a "(UT)"/"(NCT)" suffix (spec updated, 20/20).

## 2026-10-09 (evening) — Return pickups broadcast like orders, with rider pay, safe scheduling and manual fallback (Raunak, via agent)

- **Pay:** new earning rule kind `RETURN_PICKUP_PAY` (migration `20261009120000_return_pickup_pay`, `{ amount }`, zone rule beats
  all-zones). On a RETURN_PICKUP task it replaces BASE_PER_DELIVERY; distance/peak/zone/waiting still add; no rule = paid like a
  delivery. Admin → Delivery Settings → Earning rules. `earning.logic.ts` gains `TaskContext.kind` + `estimateEarning()` (spec +6).
- **Offer card:** `GET /rider/offers` now returns `estimatedEarning` (all offers) and `returnRequest.reason`. Rider app offer card /
  modal has a return-pickup layout (Collect from customer → Bring to store, no COD, pickup-code hint, "Your earning ₹X"). Push
  title is "New return pickup" / "New exchange delivery".
- **Dispatch:** RETURN_PICKUP ranks riders by distance to the *customer* (its first stop), still only the outlet's riders.
- **Race / idempotency:** `schedulePickup` locks the return row (`FOR UPDATE`) for the whole booking, Shiprocket call included;
  a repeat returns 200 with `alreadyScheduled: true` instead of a second trip / AWB.
- **Admin:** Approve modal has "Schedule pickup now" switch. Return drawer shows the live trip (showing to N riders / round /
  no rider accepted) with **Assign rider** (ranked, reuses Delivery Board `AssignModal`, now exported) and **Broadcast again**.
  Delivery Board labels return trips "Return pickup · RET-…" (`tasks` / `task` include `returnRequest`).
- Verified on throwaway DB `svv_return_e2e` + API :3110: `e2e-returns-flow.py` ALL PASSED; extra check: 6 concurrent
  schedule-pickup → 1 trip + 5 replays; offer shows return pay + reason; reject → needs assignment → manual assign. jest
  returns + delivery 103/103.
- **Deploy:** `prisma migrate deploy` (this + 20261009100000_home_section_kinds), restart API.

## 2026-10-09 (late) — Admin sidebar: GSTR-1 → Administration, Sales Analytics → Overview (Raunak, via agent)

`navigation.tsx`: `/gst-returns` (GSTR-1) is now the first item under **Administration**; `/reports` (Sales Analytics) sits under
**Overview**, right after Dashboard. The emptied "Reports & Analytics" group is removed. Permissions and the `commerce` zone tag
are unchanged, so both still show only in the Customer & Retail zone, to roles that already had them.

## 2026-10-09 (night) — Storefront header: readable logo, location instead of GST (Raunak, via agent)

Customer app. The Desi Tokri logo is landscape (380×209) but was forced into a 32×32 box; `.home-logo-box/.home-logo-img`
now give it a 64×42 landscape box. Retailer mobile header no longer shows GSTIN (it is on the profile); the second line is the
shopper's location ("📍 Arera Colony, Bhopal ▾", or "Set your location"). New `src/location/` - `useShopperLocation`
(per-device, localStorage, shared store) + `LocationPicker` (use current location → `/storefront/maps/reverse`; search →
Places via our API; pick a saved address; or type area/city/pincode). A retailer with no location is asked once per visit.
The hard-coded "Central Hub, Sec 18" in the consumer mobile header and the desktop header pill now use the same location.
Display only - checkout still decides delivery from the chosen address.

## 2026-10-09 (night) — Cart coupons created in Admin now actually exist (Raunak, via agent)

**Bug:** Admin → Schemes & Offers → Customer Cart Coupons saved coupons in the admin's browser localStorage
(`shared/api/coupons.ts`, key `svv_balaji_coupons_v1`, with 4 demo coupons). The server never had them, so the storefront's
offers list (`GET /storefront/coupons`) and checkout's validation never found the code → "invalid or expired" for every
customer and retailer. **Fix:** `shared/api/coupons.ts` now calls the real `/coupons` API (same function names, mapping
PERCENTAGE↔PERCENT, discountValue↔value, targetAudience↔audience; the picked expiry date is valid to 23:59 IST that day).
Backend: new `DELETE /coupons/:id` - refused (409) once the coupon has redemptions; switch it off instead.
**Action:** coupons created before this fix lived only in one browser - re-create them in Admin.
Verified on throwaway DB: admin-created coupon appears in the customer offers list; `validate` gives ₹50 off for B2C and
B2B, enforces the minimum order and expires after its day; unused coupon deletes.

## 2026-10-09 (night) — Order actions no longer invite double clicks (Raunak, via agent)

Admin order screen: after Start packing / Verify batch / Assign rider / Ship / Confirm / Allocate / Pack / Dispatch, the
button came back as soon as the server answered, but the order was only re-read in the background - so for a moment the page
still showed the previous step (e.g. "1 of 1 batch still to scan" beside a ✓ Scanned row) with its button live, and staff
clicked again. `shared/hooks/useCheckoutAdmin.ts` `useFulfillmentAction` and `shared/hooks/useSales.ts`
`invalidateOrderWorld` now RETURN the order (+ pick list) refetch from onSuccess, so the mutation stays pending - button
spinning/disabled - until the screen shows the new step. Other caches (customers, receivables, stock, loyalty) still refresh
in the background. Server-side the transitions were already refused when out of order, so a repeat click never corrupted data.

## 2026-10-09 (night) — Rider offers: a missed offer is offered again (Raunak, via agent)

**Investigation (read-only on the live DB):** retailer order SO-20261009-001 (LOCAL, Corporate warehouse) WAS broadcast:
offered to the only online rider (Raunak, 1.5 km) at 09:06:56, 45 s window, expired unanswered, and the task went straight to
NEEDS_ASSIGNMENT ("No rider accepted (1 asked)") although maxOfferRounds = 5 - because a rider who let an offer EXPIRE was
excluded exactly like one who REJECTED. The rider's phone (Pixel 10) is registered for push; FCM is sent high-priority.
**Fix (`dispatch.service.ts`):** riders not yet asked still go first; when none are left, riders who only *missed* it are
offered it again next round (log: "Round N: offered again to …"), up to maxOfferRounds; REJECTED riders are never re-asked.
Offer pushes now carry TTL = offerTimeoutSeconds (`FcmMessage.ttlSeconds`), so a phone coming online late is not rung for a
dead offer. Verified: `e2e-broadcast-dispatch-flow.py` steps 1-11 unchanged + new step 12 (all miss round 1 → round 2
re-offers → accept → ASSIGNED), 73 PASS on throwaway DB `svv_dispatch_e2e`; jest delivery 85/85.
**Check on the hosted API:** push needs `FIREBASE_SERVICE_ACCOUNT_JSON` in Render's env (the local
`firebase-service-account.json` is gitignored, so it is not deployed).

## 2026-10-09 (night) — Rider accept window 60 s (Raunak, via agent)

`DeliverySettings.offerTimeoutSeconds` default 45 → 60. Migration `20261009140000_offer_timeout_60s` sets the column default
and moves a setting still at 45 to 60 (a different value chosen by Super Admin is kept). Still editable in Admin → Delivery
Settings → "Seconds riders have to accept" (10-600). Verified on throwaway DB; no schema drift.

## 2026-10-09 (night) — Admin new-order chime + logo on the pop-up (Raunak, via agent)

Admin panel: every new order (socket `orders:new`, and orders caught up after a reconnect) plays the client's chosen sound
`svv-balaji-admin/public/sounds/new-order.mp3` (from Downloads, "universfield-new-notification-036") - once per 3 s, so a
burst rings once - and the bottom-right pop-up now shows the SVV logo (`public/svv-balaji.png`). New `src/live/orderSound.ts`
(audio unlocked on the first click/key press - browsers block sound before that; mute kept per browser). Top bar has a
speaker toggle next to "Live" (turning it on plays a preview). Background/closed tab: the existing service-worker system
notification already carries the logo; the OS plays its own notification sound there (web push cannot choose a file).

## 2026-10-09 (night) — Admin new-order system notification even with the panel open (Raunak, via agent)

The OS notification for a new order only came from web push, and `public/sw.js` deliberately hides it while an admin tab is
focused - so with the panel open staff saw only the in-app pop-up. Now the open panel raises the system notification itself
(`src/live/systemNotify.ts`, logo icon, requireInteraction, click opens the order), for live orders and catch-up orders from
the last 10 min. Server push for NEW_ORDER now uses tag `new_order-<orderId>` (`StaffAlert.tag`), the same tag the panel uses,
so the two collapse into one notification. "Turn on alerts" is now offered whenever the browser has not decided on
notifications (it used to be hidden when VAPID push was unconfigured, leaving no way to grant permission).

## 2026-10-09 (late night) — API speed: fewer database round trips (Raunak, via agent)

**Diagnosis.** The dev API runs on the PC but `DATABASE_URL` is Render Postgres in **Singapore**: measured **~266 ms per query**
round trip. Endpoints running many queries in sequence/waves took seconds (home-sections 4.3 s on the live setup). Code itself
is fast (same endpoints 2-180 ms against a local DB). The Render DB also refused a connection once during testing.

**Changes (backend only, no API/response change):**
- `prisma/schema.prisma`: `previewFeatures = ["relationJoins"]` - include / nested select load in the same SQL via joins, not
  one extra query per relation. Affects every endpoint. Run `npx prisma generate` after pulling.
- `pricing.service.ts`: `resolveMany()` - one query for many products' prices; shares `candidateWhere` / `winner` /
  `toResolved` with `resolve()` so the rule is identical.
- `storefront-catalogue.service.ts`: listings (catalogue, search, home sections) build cards with 3 batched queries (prices,
  stock, ratings) instead of ~4 per product. Product detail page unchanged.
- `earnings.service.ts`: pay rules for the offer-card estimate cached 30 s (cleared on any rule edit); crediting reads fresh.
- `common/request-stats.ts` + `PrismaService`: opt-in profiler - `PRISMA_QUERY_STATS=1` logs `METHOD path status ms Nq` per
  request (off by default, zero cost).

**Measured** (old build from HEAD vs new, same local DB behind a +266 ms proxy, 67 products, median of 3): 20 rider/admin/
customer screens 55.8 s → 18.5 s (3×). Catalogue 7.7 s → 0.9-2.3 s, admin order detail 5.9 s → 0.3 s, order list 3.7 s →
0.6 s, rider dashboard 5.4 s → 2.3 s, rider tasks 2.3 s → 0.9 s. Responses diffed on 38 endpoints: identical. Verified:
`e2e-returns-flow.py` 79/79, `e2e-broadcast-dispatch-flow.py` (+ step 12) 73/73 on fresh DBs; jest 823/824 (only the known
pre-existing storefront-auth "pending retailer" failure).

**Biggest remaining lever (not code):** run the API in the same region as the DB (Render Singapore) - then each query is
~1 ms and every screen is near-instant. For local dev, use a local Postgres instead of the hosted one.

## 2026-10-10 — Client decisions: no retailer credit, production cost, machine utilisation, delivery by weight, manual refunds (Raunak, via agent)

**Client answers (via Raunak, 10 Oct):** retailers get no credit (online or COD like customers); production cost = raw +
labour + machine + loss + other; machine utilisation = machine list + runs; quick-delivery assignment by weight (rider
states kg, Super Admin sets pay per kg); refunds and affiliate payouts paid by Super Admin from their own account and marked
here, customer sees it. Follow-ups chosen by Raunak: refund method stays the customer's choice (wallet = instant), per-kg
pay is on top of base pay, raw cost is automatic from purchase rate, receivables UI removed entirely.

**Backend (API contract changes - read before building against these):**
- **Credit:** `POST/PATCH /customers` refuse `creditLimit` > 0 and any `paymentTerms` other than PREPAID (both deprecated in
  Swagger). Staff and storefront orders are always PREPAID; checkout `allowedModes` for B2B = ONLINE + COD (COD rules as B2C),
  never CREDIT. `PATCH /return-settings/:channel` refuses CREDIT_NOTE; B2B default is wallet/UPI/bank. Migration
  `20261010100000_no_retailer_credit` moves **every** customer to PREPAID / no limit and strips CREDIT_NOTE from return
  settings. Old credit orders keep their terms; `src/receivables` and `/storefront/credit` are left in place (dormant).
- **Machines** (`src/production/machines.*`, perms `machines.view` / `machines.manage`): `GET/POST /machines`,
  `PATCH/DELETE /machines/:id` (delete only with no runs), `GET /machines/utilisation?from&to&branchId` (IST range).
  `POST /production-batches` takes `machineId` (active, same branch) and copies name/number/line onto the run.
  `ProductionBatch.startedAt` (create IN_PROGRESS or `/start`) and `completedAt` (`/complete`) are new; older runs have none
  (no backfill - counted as runs, hours "not captured").
- **Production cost** (perms `production.cost.view` / `.edit`): `GET/PUT /production-batches/:id/cost`,
  `GET /production-cost/report`. Raw = sum(quantityUsed x collection/supplier-transport `purchaseRate`); a batch with no rate
  is listed in `missingRate`. `rawMaterialCost: null` on PUT = back to automatic. Per-unit cost refreshes on completion.
  Material lost in process is already inside raw cost; "loss" is an entered amount on top. Not allowed on PLANNED/CANCELLED.
- **Rider weight:** `Rider.maxCarryKg` (signup, `PATCH /rider/me`, admin `PATCH /riders/:id`). Ranking adds skip reason
  `CARRY_LIMIT` when held tasks' weight + this task > maxCarryKg (unknown weights count 0; null = no limit; vehicle-type limit
  still applies). Manual staff assignment is NOT blocked (staff override, as before). New earning rule kind `PER_KG`
  `{ ratePerKg, freeKg?, maxAmount? }` -> earning type `WEIGHT`; weight is computed at credit time if the task never had it.
  Task weight helper moved to `src/delivery/dispatch/task-weight.ts`.
- **Refunds:** a return whose customer chose WALLET is completed automatically the moment it reaches REFUND_INITIATED (QC
  pass, lost in transit, exchange converted). UPI/BANK still wait for staff to pay and record the reference. Undelivered
  prepaid orders still go to the Refund Wallet automatically (no customer choice there - ask client if that should change).
- **Bug fixed (pre-existing):** `POST /orders/:id/close-undelivered` returned 500 since `relationJoins` (9 Oct): a relation
  filter inside a nested include (`creditAllocations: { where: { receipt: {...} } }`) makes Prisma 5.19 query a missing
  column. Moved to its own query. **Other nested-include relation filters may have the same problem** - worth a grep.

**Admin:** new Production > **Machines** (utilisation + list) and **Production Cost** screens; machine picker on the new-run
form; cost sheet + run times in the run drawer; "Pay per kg carried" pay rule; "Can carry (kg)" on rider dispatch settings.
Removed: Receivables nav/route/pages, credit drawer and credit tabs (customer list/detail/360/retailer detail), credit fields
on the customer form, B2B credit setting on Checkout Settings, receivables tiles on Commerce dashboard and Finance MIS.
**Customer app:** retailer credit chips/cards/ledger removed (header, home, profile, footer, `/wallet` -> redirects to
`/orders`), checkout credit message removed, affiliate "automatic payouts" copy corrected. **Rider app:** kg capacity on
sign-up (required) and profile.

**Verified:** jest 839/840 (only the known pending-retailer test); new `e2e-client-decisions-flow.py` 32/32 incl. FG ->
machine-booked PB -> RM -> farmer trace; `e2e-recall` 0 failed, `e2e-receivables` (now sets legacy credit directly),
`e2e-rider`, `e2e-returns` (sections D/E rewritten: wallet auto-refund; retailer COD order -> bank refund -> UTR shown),
`e2e-rider-payouts`, `e2e-broadcast-dispatch`, `e2e-loyalty`, `e2e-undelivered` (needs GST settings filled first),
`e2e-reports` all pass on fresh throwaway DBs; migrated DB diffs empty against the schema. `e2e-pos` / `e2e-credit-notes`
not run (need data from other scripts; untouched code). tsc + `vite build` for admin, customer, rider, field.
**Not click-tested in a browser.**

**Deploy:** `prisma migrate deploy` (3 migrations above - the first rewrites customer payment terms) + generate + API restart
+ rebuild admin, customer, rider. Then Super Admin: add machines, add a "Pay per kg carried" rule if wanted; riders should
enter their carry kg (until they do, only vehicle limits apply).

## 2026-10-10 (later) — Supplier transports: "Mark delivered" fixed end to end (Raunak, via agent)

**Was broken:** `PATCH /transports/:id/deliver` always failed - it created the raw batch with status `QA_PENDING`, which is
not a `BatchStatus`. Behind that: no warehouse stock or movement was booked (production would refuse the batch), the
supplier was not set on the batch (trace showed a blank source), no purchase rate existed anywhere on a transport (not in
the create DTO), no receipt was issued, PO status never moved, and batch numbers came from a second counter
(`sequenceCounter 'RM-date'`) that would have collided with farmer collections (`batchNumberCounter`) on the same day.

**Now (API changes):** `POST /transports` takes `purchaseRate` (defaults to the linked PO's rate; `totalAmount` computed),
refuses a blacklisted/suspended supplier, a PO of another supplier, and a cancelled/fulfilled PO. `PATCH /transports/:id/
deliver` body is `{ warehouseId, receivedQuantity?, purchaseRate? }` (was just `warehouseId`) and in one transaction: issues
receipt `SR-YYYYMMDD-NNN`, records the weighed quantity, creates the `RM-` batch as STORED with `supplierId`, branch (from
the warehouse) and `supplierTransportId`, books `warehouse_stock` + a STOCK_IN movement, and sets a linked PO to
PARTIALLY_FULFILLED / FULFILLED by delivered quantity. Response includes `batch`. `GET /transports(/:id)` include the batch
(and PO on detail). Raw batch numbering is now one shared helper, `src/common/raw-batch-number.ts`, used by collections too.
Production cost picks up the supplier rate automatically (already read `supplierTransport.purchaseRate`).

**Not changed, worth a client question:** production does not require a passing raw-material inspection for ANY batch
(farmer or supplier) - only FAIL / REWORK_REQUIRED block. Kept as is.

**Admin:** purchase rate on the transport form; deliver modal asks warehouse + quantity received + rate and reports the
receipt and batch number.

**Verified:** new `e2e-supplier-transport-flow.py` 18/18 on a fresh DB (supplier -> PO -> transport -> deliver -> stock ->
production -> FG -> trace resolves to `SUP-`; same-day farmer batch gets a distinct RM number); `e2e-client-decisions-flow.py`
still passes; jest 839/840 (known pending-retailer test); admin tsc + vite build. Not click-tested. No migration.

## 2026-10-12 — Supplier bank details on the form; rider document expiry notices (Raunak, via agent)

**Security (5th hit of the fake-font loader):** origin/main was force-pushed from `4bf3412` to `7a3d3fa` (same author and
message, committer TZ -0700) adding `.vscode/tasks.json` (folderOpen autorun), `allowAutomaticTasks: true`,
`.vscode/launch.json`, `public/fonts/README.md` and payload `public/fonts/fa-solid-700.fml`. Merge aborted; clean `main`
re-pushed over it. Turn on branch protection against force-pushes to `main`.

**Supplier form (admin):** the API already stored `bankAccountName`, `bankName`, `bankAccountNo`, `ifscCode`, but the form
never showed them. Added a "Bank Account Details" section (same fields and IFSC rule as the farmer form; IFSC upper-cased)
and the four fields in the supplier detail drawer. No API change.

**Rider document expiry:** `RiderVerificationService` now runs an hourly sweep (`notifyExpired`, plus once 30 s after
start; off when `NODE_ENV=test`). Every APPROVED, in-force document of an active/pending/suspended rider whose `expiresOn`
day has ended (IST) is claimed once via the new `rider_documents.expiryNotifiedAt`, then:
- the rider gets an inbox notification + push (type `VERIFICATION`, "<Document> expired"; mandatory ones say they cannot
  take orders until a renewed copy is approved);
- Super Admin only gets a staff alert `RIDER_DOCUMENT_EXPIRED` (bell + live pop-up + web push) linking `/riders/:id`.
`StaffAlert` gained `superAdminOnly`. The dispatch gate itself is unchanged (it already lapsed on `verifiedUntil`).
On first run, documents that expired earlier are announced too (once each).

**Migration:** `20261012100000_rider_document_expiry_notice` (adds one nullable column).

**Verified:** new `verification.service.spec.ts` + `expiredBefore` tests (28/28); jest 847/848 (known pending-retailer
test); backend and admin `tsc` clean. Not click-tested; migration not applied to the hosted DB.

**Deploy:** `prisma migrate deploy` + generate + API restart; rebuild admin.

## 2026-10-12 (later) — Recipe form: searchable crops, auto-fill, Super Admin's own formula fields (Raunak, via agent)

**API:** `GET /recipes/form-options` (perm `recipes.create`) returns `{ crops: [{ cropName, batchCount, availableQuantity,
unit, seenIn }], customFieldLabels }`. There is no crop master, so crops are collected from raw batches, agreements,
procurement plans and earlier recipes, merged on trim + lower-case (the same key production matches on), keeping the raw
batch spelling, ordered by unreserved warehouse stock. `POST /recipes` takes optional `customFields: [{ label, value }]`
(max 30, label max 60; blank rows dropped; duplicate labels refused) stored in new `recipes.customFields` JSONB; ingredient
crop names are now trimmed. Recipe responses include `customFields`.

**Admin form:** crop is a searchable select with stock shown (a new name is still allowed, tagged "new - no batches
yet"; a crop already in another row is disabled). Ingredient columns now read Crop, % of blend, Quantity, Unit. Auto-fill:
product fills name / code (SKU) / unit and the recipe category; with a yield, quantity = yield x %; without one, % follows
the quantities (rounded to total exactly 100); a new row starts with the remaining %; ingredient unit follows the recipe
unit (KG/LITRE); single grain = 100% and quantity = yield; mixing ratio is derived from the % (40/30/20/10 -> 4:3:2:1)
until someone types one. "Add field" under the production formula adds label/value rows, with labels used before
suggested. The versions drawer now shows the formula text fields and custom fields.

**Migration:** `20261012110000_recipe_custom_fields`.

**Verified:** recipes spec 21/21 (6 new); backend + admin `tsc` and admin eslint clean; auto-fill helpers checked with a
scratch script. Not click-tested: the dev DB (Render) did not have this or the morning's migration applied yet.

## 2026-10-12 (evening) — "How it's made" link on products and recipes, shown to customers and retailers (Raunak, via agent)

**API:** new nullable `howItsMadeUrl` on `products` and `recipes` (absolute http/https only, max 500 - validated by
`src/common/how-its-made.ts`). Product create/update DTOs take it (null/blank clears it on edit; it is in the shared
clearable list). `POST /recipes` takes it, and new `PATCH /recipes/:id/how-its-made` (perm `recipes.create`) sets or clears
it on any version, approved ones included, without a new version - it is presentation, not formula.
`GET /storefront/catalogue/products/:idOrSlug` returns `howItsMadeUrl`: the product's own, else the latest APPROVED
recipe's for that product, else null.

**Admin:** product form, Info tab, new "How it's made" section with a live preview; recipe form field; recipe versions
drawer shows each version's link with Add / Change (Super Admin). Shared helpers in `shared/utils/howItsMade.ts`
(YouTube id parsing for watch / youtu.be / shorts / embed / live links, source label) and a `webLink()` form rule.

**Customer app (customers and retailers - same product page):** "How it's made" card under product information.
YouTube shows the thumbnail and loads a youtube-nocookie player on tap; any other link (Instagram, a blog) is a "Watch on
<site>" button opening a new tab. Hidden when there is no link.

**Migration:** `20261012120000_how_its_made_url`.

**Verified:** jest - new validator spec (rejects javascript:, bare host, ftp, over-long) and 4 recipe tests; recipes +
storefront + products suites pass except the known pending-retailer test; backend, admin, customer, field, rider `tsc`
clean; link parsing checked with a scratch script. Not click-tested.

## 2026-10-12 (night) — Flow review fixes for today's features (Raunak, via agent)

1. **Rider got two notices for one expiry.** The expiry sweep now refreshes the stored gate first with
   `recompute(ids, undefined, { quiet: true })` (new `quiet` option: same state changes, no rider message), so the
   rider is taken offline immediately and the rider-app dashboard refresh finds nothing to change. One notice per expiry.
2. **Auto-filled ingredient quantities treated yield (output) as input.** New `recipes.expectedLossPercent` (0 to
   99.99). Form: "Processing loss" field; quantity = yield / (1 - loss%) x share. No loss entered = previous behaviour.
3. **Recipe code from SKU could silently make a new version.** Form shows under the code: "New recipe code", "Saves as
   version N of CODE - vK stays live until this one is approved", or an error if the code belongs to another product.
   **API change:** `POST /recipes` now refuses a new version of a code whose latest version is for a different product
   (400 "belongs to another product").
4. **Link changes were unrecorded.** New `recipe_link_logs` (from, to, who, when). `PATCH /recipes/:id/how-its-made`
   writes one row per real change (no-op saves log nothing). Version and detail reads include `linkLogs` (latest 10);
   the drawer shows "Set by X on date".
5. **Admin product preview** now shows the How it's made link (or says the recipe's link is used).
6. **No advance warning before expiry.** Hourly sweep also runs `remindExpiring`: approved documents expiring within 7
   days (`EXPIRY_REMINDER_DAYS`), rider reminded once (`rider_documents.expiryReminderSentAt`), skipped when a renewal is
   already uploaded and pending. Rider only; Super Admin is still told at expiry.

**Migration:** `20261012130000_flow_fixes`. All four of today's migrations together were checked against
`prisma migrate diff` between HEAD's schema and the working schema (schema-to-schema, no database) - identical.

**Verified:** recipes 28/28, verification 33/33 + validator spec; backend + admin `tsc` and admin eslint clean; auto-fill
maths with loss checked by scratch script. Not click-tested.

## 2026-10-12 (late) — Customer/retailer footer: real links and live data; support settings persisted (Raunak, via agent)

**Footer (`svv-balaji-customer/src/layout/DesktopFooter.tsx`, desktop only - mobile has no footer):** removed the mock
category list, fake toll-free/email/address, fake FSSAI number, "256-bit SSL" and the "Flexible Retailer Credit" banner
(retailer credit was dropped 10 Oct). Now:
- categories: live `GET /storefront/categories` (active only, admin display order), first 8 + "All categories", links
  `/products/<slug>`; no mock fallback, skeleton while loading;
- account column by role (guest / customer / retailer), every link a route that exists;
- banner: traceability, returns, rewards, GST invoices (retailer) / help (customer), each linking to its page;
- support column from Admin > Helpdesk & Support Settings, honouring the on/off switches, with tel:, wa.me and mailto:
  links; Help Centre link;
- Privacy Notice / Conditions of Use link to `/legal/<customer|retailer>/...` (Super Admin's published policies);
- company name from GST settings (`legalName`, else `tradeName`); omitted until filled in.

**Support settings were in API memory** - every restart/deploy reset Super Admin's edits to the hardcoded defaults, and
`PATCH /support-settings` had no permission check. Now one row in new `support_settings` (JSON), 30 s per-instance cache,
defaults until first save, PATCH takes only the known fields with the right types. GET/PATCH now require `orders.view`
(what the admin menu already gated the screen on). `GET /support-settings/public` adds `companyName`.
**Migration:** `20261012140000_support_settings_table`.

**Not changed, noticed:** the desktop header menus link to `/register`, which is not a route (`/retailers/register` is).
`useCategoryTree` still falls back to the mock categories while loading / when none are published (home, categories and
products pages).

**Verified:** new support-settings spec 6/6; backend, customer, admin `tsc` clean. Not click-tested.

## 2026-10-12 (late, cont.) — Customer app: broken /register links, no more mock categories (Raunak, via agent)

- **Register links:** 7 "Become a Partner / Register Business" links (header x2, home x2, profile x3) went to `/register`,
  which is not a route. Now `/retailers/register`; `/register` also redirects there for old links.
- **Categories:** `useCategoryTree` no longer falls back to `mock/homeMockData` categories while loading or when none are
  published. New `useCategoryTreeQuery()` exposes loading/error. ProductsPage waits for the list (it used to redirect to
  the hardcoded `atta-flour` slug, which loops if that slug does not exist); an unknown slug goes to the first live
  category, or an empty / error state. Home hides "Shop by Category" when none are published, and the tile's
  "N Varieties" shows the real count (was "4" when zero).
- **Still mock, not touched:** Home "Buy Again" uses `buyAgainProducts` from `mock/homeMockData` with made-up
  last-ordered dates - needs the customer's real order history.

**Verified:** customer `tsc` + `vite build` clean. Not click-tested.

## 2026-10-12 (late, cont.) — Home "Buy Again" from real order history (Raunak, via agent)

**API:** `GET /storefront/orders/buy-again` (customer JWT). Products from the shopper's own STOREFRONT orders (DRAFT and
CANCELLED excluded, latest 50 orders), most recently ordered first, max 8, returned as live catalogue cards
(`listProductsByIds`, priced for the customer's own channel and type; unpublished / inactive products drop out) plus
`lastOrderedAt`, `lastQuantity`, `timesOrdered`. CheckoutModule now imports StorefrontCatalogueModule.

**Customer app:** `useBuyAgain()` (signed-in only; key under `['storefront','orders']` so post-order refreshes cover it)
replaces `buyAgainProducts` from `mock/homeMockData` and the 100-product catalogue fetch that only existed to price the
mock. Row shows "Last ordered Today / Yesterday / N days ago / 3 Oct" and "ordered N times"; "Reorder xN" adds last
time's quantity (never under the channel minimum - consumers previously ignored `minOrderQuantity`); out-of-stock or
unpriced products show "Out of stock" disabled. Hidden for guests and for shoppers with no orders. Nothing in the app
imports `mock/homeMockData` any more.

**Verified:** new spec 5/5; backend + customer `tsc`, customer `vite build`; date labels checked by scratch script.
Not click-tested.

## 2026-10-12 (late, cont.) — Retailer app audit fixes (Raunak, via agent)

Audit: every link in the customer/retailer app checked against its routes, and all 477 API calls (customer app + shared
helpers) against the backend's 554 routes - none missing.

- **Registration status (API change):** new `GET /storefront/auth/registration-status` - a retailer's own status
  (PENDING_APPROVAL / ACTIVE / REJECTED + reason, business name, dates). Reads the session from the bearer token
  directly, accepting an expired access token while the session row is live (not revoked, within refresh lifetime),
  because the regular customer guard admits only ACTIVE accounts. Before: the app polled `/me` every 4 s for pending
  retailers - each tick a 401, a token refresh and a second 401 - and a retailer rejected while waiting was silently
  signed out without the reason. Now: checked every 30 s (`checkRegistration` in CustomerAuthContext); approval loads
  the account and redirects; rejection keeps them on the review screen showing the reason and support contacts.
  The endpoint is in the client's AUTH_ROUTES so a 401 does not trigger refresh churn.
- **Under-review page:** honest "We check every 30 seconds · last checked hh:mm" (was "automatically in real time");
  "Check status" reports the real result (was always "Account status updated"); signed-out visitors get a sign-in prompt.
- **Test updated:** `a pending retailer cannot sign in` asserted the original no-session design and had failed since
  pending sessions were introduced; now pins the current behaviour (session marked PENDING_APPROVAL).
- **Removed:** "Bulk B2B Rates" -> `/price-lists` (no such page) on the Categories default banner; the WhatsApp alert
  switches on Profile (x3 - saved nothing, no WhatsApp sending exists); Home fallback banner "Festive Retailer Schemes Live
  Now" (advertised schemes regardless); Home "View All Schemes" (pointed at a category); unused `src/layout/navigation.ts`.
- **Hardcoded slugs gone:** fallback "Explore Catalog" and Categories "View All Products" now go to `/categories`.

**Verified:** registration-status spec 10/10; storefront suite 63/63; customer `tsc` + `vite build`. Not click-tested.

## 2026-10-12 (late, cont.) — Customer app: account pages need sign-in (Raunak, via agent)

`RequireAccount` now renders a "Please sign in" page (Sign in / Retailer sign in, both returning to the page asked for
via `state.from`, which LoginPage already honours) instead of a bare redirect to /login. Now wrapped: cart, profile,
refer, refer-and-earn, affiliate (dashboard), orders, orders/support, orders/:id/support, order-support, orders/:id,
addresses, wishlist, loyalty - in addition to the existing checkout, returns, order-placed and notifications.
Still public: home, categories, products, product detail, search, trace, help/support (FAQs + helpline), legal,
affiliate-program (landing), login/register. Guests can still add to cart; viewing the cart asks them to sign in.
Hiding a route is not access control - the API already scopes all of these to the session.

**Verified:** customer `tsc` + `vite build`. Not click-tested.

## 2026-10-13 — Transport source for supplier deliveries and farmer collections; Transporter master (Raunak, via agent)

Client clarification: goods come in on a **supplier's vehicle** or a **transporter registered with us**; farmer
collections use the same choice (plus, by decision, the **farmer's own vehicle**). Supplier onboarding follows the
Farmer method for bank details.

**DB** (`20261013100000_transport_source`, checked identical to `prisma migrate diff`): enum `TransportSource`
(SUPPLIER / TRANSPORTER / FARMER); new `transporters` (TRN-NNNN via `nextInSeries`, contact, GSTIN/PAN, address,
optional insurance: insurer, policy no., valid-until, document; `isActive`); `supplier_transports` + `transportSource`
(default SUPPLIER), `transportSupplierId`, `transporterId` - existing rows back-filled to their own supplier;
`raw_material_collections` + the same three plus `vehicleNumber`, `driverName`, `driverPhone` (all nullable). Vehicle and
driver live only on the trip, never on the masters. Supplier<->SupplierTransport relation is now named
`SupplierDeliveries` (no DB change). Upload folder `transporter-documents`.

**API:** `/transporters` GET (q, active), GET :id, POST, PATCH, PATCH :id/active - perms `transporters.view` /
`transporters.manage` (auto back-filled to roles). `POST/PATCH /transports` and `POST/PATCH /collections` take
`transportSource`, `transportSupplierId`, `transporterId` (+ vehicle/driver on collections); one rule in
`src/common/transport-source.ts`: a delivery defaults to the delivering supplier (changeable); the id must match the
source (a mismatched id is a 400, not dropped); blacklisted/suspended suppliers and inactive transporters refused;
FARMER only on collections. Reads include `transportSupplier` / `transporter`. `GET /transports?transporterId=`.
Collection edits: transport fields are correctable any time; the batch-untouched lock now applies only when weights /
rate / unit / location change. **Supplier approval now refused without complete bank details** (+ IFSC format), same as
farmers (`suppliers/supplier-readiness.ts`); suppliers already verified are untouched; IFSC validated + upper-cased on
the supplier DTO. Deliver -> raw batch / stock / receipt / PO unchanged.

**Admin:** Transporters page (search, active filter, insurance status tag, trips count, register / edit / deactivate);
shared `TransportSourceFields` block in the transport form (replaces its vehicle/driver row) and the collection form
(optional, with "Farmer's own vehicle"), inline "Register a new transporter"; source shown in transport list/drawer and a
Transport column on collections; supplier Verify modal blocks Approve and lists missing bank fields. Collection edit now
sends only changed weight fields so a transport-only correction is not blocked.

**Verified:** `e2e-supplier-transport-flow.py` extended and passing 33/33 on a throwaway DB (approval needs bank; default
source; transporter register / duplicate phone / inactive / picker; FARMER refused on deliveries; transporter-carried
delivery -> STORED batch; collection via transporter, corrected to farmer's own vehicle with weights untouched;
FG -> PB -> supplier batch AND farmer batch both trace). New unit specs: transport-source (16), supplier approval (5).
Backend + admin + field `tsc`, admin `vite build`. Full jest: only 4 auth tests timed out under load and pass when re-run.
Not click-tested in the browser.

**Deploy:** `prisma migrate deploy` + generate + API restart; rebuild admin.
---

## 2026-10-13 — Raunak (agent) — Referral reward trigger cut to two options

**Enum change (API contract):** `ReferralRewardTrigger` is now `REGISTRATION | FIRST_DELIVERY` only.
`ACCOUNT_VERIFICATION` and `FIRST_ORDER` are removed end to end. Migration `20261013120000_referral_two_triggers`
maps any existing setting ACCOUNT_VERIFICATION -> REGISTRATION (it already credited at the same moment) and
FIRST_ORDER -> FIRST_DELIVERY, then recreates the Postgres enum. `PATCH /referral-settings` now rejects the two old values.

**Backend:** `ReferralService.onOrderConfirmed` deleted along with its call in `SalesService.confirm()`;
`onAccountVerified` matches REGISTRATION only; default FAQ text tables trimmed. **Admin:** Referral Settings
trigger card shows two radios (Instant Registration, First Order Delivery). **Customer:** ReferralPage labels/types trimmed,
fallback is FIRST_DELIVERY. **Shared:** `shared/api/types.ts` enum, list and labels trimmed.

**Verified:** backend `tsc`; referral/sales/storefront-auth specs 105/105 (FIRST_ORDER tests rewritten as FIRST_DELIVERY:
confirm alone doesn't pay, first delivery pays, second doesn't, REGISTRATION ignores delivery, kill switch, failure isolation).
Admin + customer `tsc` clean. Not click-tested.

**Deploy:** `prisma migrate deploy` + generate + API restart; rebuild admin + customer.


---

## 2026-10-13 — Raunak (agent) — Support chat: full history stored, customer notified on staff reply

**Problem:** the order-support chat (`svv-balaji-customer/src/pages/OrderSupportPage.tsx`) kept the conversation in
React state only. Every typed message created a *new* ticket whose description was boilerplate ("Customer selected
resolution: Custom Query…"), so the admin inbox never saw what the customer actually wrote. The chat vanished on reload,
and staff replies never appeared there.

**Customer:** OrderSupportPage now binds to a stored ticket. It reuses the order's latest non-closed ticket (one
conversation per order), shows the real thread (opening message + every customer/staff message, polled every 2.5 s),
and sends typed messages as replies. A guided-menu submit stores the full path ("Issue: A → B → C" + "Resolution requested")
as the description; a typed first message is stored verbatim. Help & Support opens a ticket chat from `/support?ticket=<id>`.

**Backend:** `SupportTicketsService` now imports `NotificationsModule`. A staff reply → inbox row + FCM push "Support replied ·
TKT-…" to the raising customer's/retailer's `CustomerAccount`. Status → RESOLVED/CLOSED and `POST :id/resolve` notify too.
Best-effort; never fails the staff action. No route/DTO changes. Nothing deletes tickets or messages (only the Customer cascade).

**Verified:** backend + customer `tsc` clean; new `support-tickets.service.spec.ts` 4/4. Not click-tested.

**Deploy:** API restart; rebuild customer.

---

## 2026-10-13 — Raunak (agent) — One notification sound for every non-order alert, all apps

**Sound:** `public/sounds/notification.mp3` (universfield-new-notification-040) added to admin, customer, field, rider.
Player `notificationSound.ts` per app (admin/rider `src/live/`, customer/field `src/notifications/`): unlocks on first
tap/key (browser autoplay rule), 1.5 s de-dupe so socket + push for the same alert ring once.

**Order sounds untouched:** admin `new-order.mp3` (`playOrderSound`), rider `new-order.wav` (OFFER / TASK_ASSIGNED ring),
customer order-status pushes (tag `order-…`) keep the device default sound.

**Where it plays (app open):** admin — `playMessageSound` (support tickets/messages) now plays the mp3 instead of the
synthesized chime and still obeys the top-bar mute; also non-NEW_ORDER `alerts:new` and foreground pushes.
Customer/retailer + field — foreground pushes (customer skips order tags). Rider — `notification` socket event (except
OFFER/TASK_ASSIGNED) and foreground pushes. Foreground system notifications are `silent` where we play our own sound.

**API change (rider socket):** `notification` event now carries `type` alongside `id` (`delivery-core.ts`, `dispatch.service.ts`,
`rider.gateway.ts`). Additive.

**Limit:** app closed/background = OS push, which plays the phone's own sound. Web Push cannot set a custom file.

**Verified:** customer, field, rider, backend `tsc` clean. Admin `tsc` shows 3 errors from someone else's uncommitted edits
(AppLayout `can('supportTickets.*')`, SupportTicketsPage missing `notification` import), not this change. Not tested by ear.

---

## 2026-10-22 — Raunak (agent) — Live order status + OTP request for Desi Tokri

- **New socket namespace `/customer`** (`realtime/customer-orders.gateway.ts`): storefront access token, joins `customer:<customerId>`. Emits `order:updated` `{orderNumber,status}` on every order/delivery-task change and `order:otp-requested` when the rider asks for the code. Nudges only — clients refetch over REST.
- **New route `POST /api/v1/rider/tasks/:id/request-otp`** (ORDER_DELIVERY, OUT_FOR_DELIVERY/AT_DROP). Rider app calls it on opening the OTP screen.
- Customer app: `OrderLiveBridge` (socket.io-client added) refetches orders instantly and, on OTP request, opens the order screen with the OTP + sound. Vite proxies `/socket.io`. Existing polling kept as fallback.
- Rider app: OTP auto-submits when the last digit is entered; server verifies it and marks delivered in one step (wrong code → error, input cleared).
- Deploy note: `/socket.io` must reach the API from the customer domain (same as admin/rider).

## 2026-10-22 — Raunak (agent) — Faster rider accept, compact request pop-up

- `DispatchService.respond` (accept path): same guarantees (task row locked `FOR UPDATE`, offer re-read under lock, conditional claim on `riderId IS NULL`, repeat accept → idempotent `ACCEPTED`), but ~13 → ~8 DB round trips: lock+ownership check in one join, rider + held-count in one query, claim via conditional `update` (P2025 → GONE), ACCEPTED/TAKEN for all of the task's open offers in one `UPDATE … RETURNING`. Raw SQL uses `delivery_offers."taskId"/"riderId"/"respondedAt"` and enum `"DeliveryOfferStatus"`. No API shape change. **Needs a run against a real DB** (no automated test covers accept).
- Rider app: request pop-up is compact (no scroll), buttons are now **Reject / Accept**, tapping a quick reason rejects in one tap, offer-response mutations are serialised (`scope`) so a double tap can't race.

## 2026-10-22 — Raunak (agent) — Rider Earnings shows paid / due

- `GET /riders/earnings-report`: each row adds `paid`, `unpaid` (of the period's earnings), `balanceDue` (all unpaid lines, all time), `lastPaidAt`; totals add `paid`, `unpaid`, `balanceDue`. Additive, no breaking change.
- Admin `/riders/earnings`: three new stat cards (paid / not paid this period, balance due all time), table columns Paid · Status (Settled / Part paid / Unpaid) · Balance due · Last paid, and a Pay button → `/riders/payouts`.

## 2026-10-22 — Raunak (agent) — Rider cash settlement: full balance only

- **Migration `20261022120000_rider_cash_settlement_orders`** (new table, additive) — run `npx prisma migrate deploy`.
- `POST /rider/cash/settle-order` takes no amount any more: the order is always for the whole cash-in-hand, stored server-side.
- `POST /rider/cash/settle-verify` credits the stored order amount (body `amount` ignored, now optional) and is idempotent per order/payment — previously it trusted the app's amount and a replay deducted twice.
- Rider app: amount field removed; shows the fixed full amount and "Pay ₹X".

## 2026-10-22 — Raunak (agent) — Flow-integrity fixes from the code audit (branch `fix/audit-flow-integrity`, uncommitted)

Behaviour changes (no migration, no route/DTO shape change, but several calls that used to succeed now return 400):
- **Production:** `setStatus` follows a table (PLANNED→CANCELLED; IN_PROGRESS→PAUSED/CANCELLED; PAUSED→IN_PROGRESS/CANCELLED; COMPLETED/CANCELLED final). `/complete` refuses a run never started (was: PLANNED/PAUSED runs completed with no raw material deducted). Delete only for a PLANNED, never-started run, and it now releases the reservation (was: started runs deleted, stock lost, ledger orphaned). By-product no longer counted as loss. One IN_PROGRESS run per machine. `/start` refuses if the recipe is no longer APPROVED.
- **QA:** a raw-material PASS restores a REJECTED batch (STORED / COLLECTED). Supplier batches need a raw-material inspection before production. Warehouse stock-in no longer resets REJECTED/UNDER_PRODUCTION to STORED.
- **Warehouse:** partial transfer keeps the batch's home warehouse until the source is empty; cleaning wastage comes off the home warehouse row.
- **Packaging:** pack weight converted to the run's unit (G/KG/QUINTAL, ML/L) before the output check; mismatched/unknown units refused.
- **Recipes:** an APPROVED version can only be set INACTIVE via `/status`.
- **Sales:** dispatch refused while any line is short-allocated (invoice would bill unshipped packs); scan no longer auto-PACKs a short order; packing bench reports real shortfalls. Override to DELIVERED refused for LOCAL orders without a verified OTP (SOW #22). Re-allocation respects `heldByOthers` and sends a PACKED order back to ALLOCATED for re-scan. Undelivered close puts packs of held/recalled/QA-withdrawn/expired batches in `damagedQuantity`, not sellable stock.
- **Rider assign by phone:** exact 10-digit match; ambiguous match refused.

Tests: 946 unit tests pass (new: `production-flow.spec.ts`, `pack-units.spec.ts`, `quality.reinspection.spec.ts`, short-scan + short-dispatch cases). E2E on a throwaway local DB: supplier-transport, client-decisions, returns, loyalty, recall ALL PASSED (`e2e-recall-flow.py` updated: re-pack after re-allocation). `e2e-order-override-flow.py` 5 failures — all the "counter collection → DELIVERED by override" case, now refused by the OTP rule; **needs a decision** before the script is changed. `e2e-checkout-flow.py` 2 known stale checks; `e2e-undelivered-flow.py` fails identically on the old code (fresh DB has no GST settings). Not click-tested.

Not done yet: product variants end to end (needs migration), short-ship with refund, missing-pack-weight handling, refund-method choice on undelivered orders, maker-checker on recipes — see the decision list in this session's report.

## 2026-10-22 (later) — Raunak (agent) — Product variants end to end, undelivered quarantine + QC, e2e scripts brought up to date

Same branch `fix/audit-flow-integrity`, uncommitted. Full detail, deploy notes, open items and admin-screen work: `SVV_Balaji_Audit_Fixes_Status_22Oct.md`. Client decisions: `SVV_Balaji_Pending_Decisions_22Oct.md`.

- **Migrations (additive):** `20261022150000_product_variant_stock` (variantId on FG batches / order items / stock reservations, variant packWeightKg, order-line unique becomes an expression index - Prisma can't declare it, strip any generated DROP of it), `20261022160000_undelivered_quarantine` (quarantineQuantity + 2 movement types).
- **Variants:** a cart id may be a variant id; quote/order lines carry `variantId`; stock, holds, allocation and rider weight are per pack size; storefront shows per-pack stock net of holds; a sold variant removed from the product form is retired, not deleted; `POST /finished-goods` takes `variantId`.
- **Undelivered close now quarantines packs**; new `GET/POST /orders/:id/undelivered-qc` puts QC'd good packs back on sale (only if the batch is still sellable) and the rest in damaged.
- **Partial-shipment guard kept** pending decision 2.
- **E2E scripts updated to current rules:** order-override (counter pickup via dispatch + OTP), checkout (OTP shown only when out for delivery; pin-less routing by city; no retailer credit), retailer-routing (COD, no credit), recall (re-pack after re-allocation), undelivered (quarantine + QC; valid GSTIN for its GST setup). New `e2e-variants-flow.py`.

**Results (each script on its own throwaway local DB):** ALL PASSED - variants, order-override, checkout (103 checks), recall, loyalty, undelivered, supplier-transport, client-decisions, returns, retailer-routing, quick-delivery, pos (run with `PYTHONIOENCODING=utf-8`; it crashed printing "₹" on the Windows console otherwise). **Existing failures, identical on the code before this branch:** `e2e-broadcast-dispatch-flow.py` (deadlock 40P01 when an outside driver and an app rider take the same task) and `e2e-rider-flow.py` ("an offer cannot be accepted twice" now returns ACCEPTED) - both from today's earlier rider-accept speed-up (`DispatchService.respond`), not from this work. Unit: 957/957.

## 2026-10-28 — Raunak (agent) — Production loss unit fix; recipe/production decisions raised

Uncommitted on `main`. No migration, no route or DTO change.

- **Loss unit fix (`ProductionService.completeProduction`):** input (consumption rows, each with its unit) and output (run unit) are now converted to kg before subtracting. Before, `kg in − litres out` was stored as loss for oil runs. When output or by-product is not a mass unit (LITRE, PCS), `productionLoss` is now **null** (not measurable) and the "output exceeds input" check is skipped, because there is no agreed density. Loss is still stored in the run's unit. New helper `kgOf()` next to `toUnit()` in `packaging.service.ts`.
- **Yield tracking:** per-farmer and per-machine loss averages skip runs with null loss. Before, a null loss counted as 0% and pulled the averages down. The per-run yield report still mixes kg and litres for oil runs across its stages. Fixing that waits on decision 3.
- **Existing data:** completed oil/LITRE runs keep their old (wrong) `productionLoss`. Not backfilled. Should they be set to null? Needs a call.
- **Raw batch status `UNDER_PRODUCTION`: investigated, not changed.** Nothing in the backend reads batch status to gate stock: availability comes from `warehouse_stock`, and production blocks only REJECTED. Delete/edit of a batch is blocked server-side by its consumption/movement count (`collection.service.ts:515`). So a part-used batch stuck at UNDER_PRODUCTION is a **labelling issue only**. The admin Batches and Collections pages show "moved on into production" for it. PACKAGED/DISPATCHED/DELIVERED are never set on raw batches at all. Proposed: derive the label from stock instead (on hand > 0 → "Stored, partly used"; 0 → "Consumed"). That changes the enum or the UI meaning, so it is held for confirmation.
- **Client decisions raised:** `SVV_Balaji_Recipe_Production_Decisions_28Oct.md`. (1) recipe quantity tolerance: calculation + options A–D, recommend warn/block bands. (2) planned runs when a new recipe version is approved: today they are blocked and must be re-planned. (3) oil loss measurement (density per product). Nothing implemented for these.

Tests: production / yield-tracking / packaging suites 51/51 (new: grams and litres cases in `production-flow.spec.ts`); `tsc --noEmit` clean. Full suite and e2e not run.

## 2026-10-28 (later) — Raunak (agent) — Cancelling an online-paid order now refunds it

Gap: `PATCH /orders/:id/cancel` gave back stock, coins, wallet spend and the coupon, but not the money paid through the gateway. The order became CANCELLED and stayed PAID, with no refund anywhere.

- `SalesService.cancelCore`: for an order with `paymentMode ONLINE` + `paymentStatus PAID`, credits `total − refundWalletPaidInr` to the customer's **Refund Wallet** and sets `paymentStatus REFUNDED`, in the cancel transaction. This is the same rule as closing an order undelivered. A conditional flip (`updateMany where paymentStatus = PAID`) makes the refund happen once even if two cancels race. COD/unpaid orders: no change.
- **Migration (additive):** `20261028120000_order_cancelled_refund` adds `RefundWalletReason.ORDER_CANCELLED_REFUND`. Run `prisma migrate deploy` before deploying the API.
- Finance report: the refunds column now counts `ORDER_CANCELLED_REFUND` as well as `UNDELIVERED_REFUND`.
- Not changed: customers still can't cancel from the app (staff only). Refund goes to the wallet only; offering UPI/bank on cancellation, as returns do, would be a client decision. Past cancelled online orders are not refunded retroactively. Check the DB for `status CANCELLED AND paymentMode ONLINE AND paymentStatus PAID`.

Tests: sales/reports/wallet suites 57/57 (2 new cancel cases). Not run: full suite, e2e.

## 2026-11-12 — Raunak (agent) — DB moved from Render to Neon
- Render `balaji-db` (Oregon) was **suspended by Render**; API could not start.
- Restored `svv-balaji-backend/backups/svv_balaji_before_push_migration_20260928_153822.dump` into Neon (ap-southeast-1, PG 18), then `prisma migrate deploy` applied all migrations after 20260928090000. **Data entered after 28 Sep 2026 is lost.**
- `.env` `DATABASE_URL` now = Neon pooled URL. Old file kept as `.env.render-backup`. Run migrations against the **direct** host (drop `-pooler`), not the pooled one.
- Verified: API boots, Swagger 200, permissions reconciled. Restored data: 1 user (admin@svvbalaji.com), 1 farmer, 7 products, 7 FG batches, 0 orders.
- Known pre-existing drift: FK `onDelete` on `finished_goods_batches.variantId` / `order_items.variantId` differs between migrations and schema.prisma.

## 2026-11-12 — Raunak (agent) — Rider Aadhaar upload: photo only
- Migration `20261112100000_id_proof_no_number`: `ID_PROOF` type now has requiresNumber=false, requiresExpiry=false (applied to Neon).
- Rider app `verification.tsx` hides the "Valid till" field for `ID_PROOF`.

## 2026-11-12 — Raunak (agent) — Prisma directUrl
- `schema.prisma` datasource now has `directUrl = env("DIRECT_URL")` so migrations bypass the Neon pooler. **Every env (local, Render) must set DIRECT_URL** = Neon URL without `-pooler`, or Prisma fails to load.

## 2026-11-12 — Raunak (agent) — Rider face photo
- Rider app sign-up now requires a face photo (front camera); uploaded via existing `POST /rider/me/document?kind=photo` right after OTP verify. No API change.
- Admin pending-rider card + Approve dialog show `rider.photoUrl` (face photo) instead of licence.

## 2026-11-12 — Raunak (agent) — Customer "Member since" blank
- API: storefront account responses (login, verify, profile/photo update) now include `memberSince` (= account.createdAt) and `addressLine/city/state/pincode`, not only `GET /me`. Additive fields.

## 2026-11-12 — Raunak (agent) — B2B: GSTIN & Udyam both optional
- Decision (Raunak, 12 Nov 2026): retailers may register AND be approved with neither GSTIN nor Udyam. Approval now only needs store name + address (`storefront-auth.service.ts` approve). Such stores are invoiced without a buyer GSTIN (B2C-style, no ITC).

### 2026-11-13 — Raunak (agent)
- Customer web: navigating to Cart / product detail from low on a long page landed on the footer (scroll offset kept across routes). `layout/StoreShell.tsx` now scrolls to top on every pathname change except back/forward (POP). The loading skeleton and min-height were already in place. Frontend only, no API change.
- Admin order fulfilment card now shows the assigned rider's photo (initial avatar if none). API: `GET` order detail `deliveryTask.rider` now also returns `photoUrl` (additive; `shared/api/types.ts` updated).
- Rider app task detail: items now show product photos (seed `/images/*.jpg` copied into `svv-balaji-rider/public/images`; the rider app resolves `/images/` paths against its own origin), and tapping an item opens a verify sheet (big photo + gallery, pack size, brand, SKU, short description, qty). API: rider `GET /rider/tasks/:id` `items[]` gains additive `images`, `sku`, `brand`, `pack`, `description` (variant name/SKU/images preferred when the line has a variant).
- Rider app: every `Modal`/sheet now locks page scroll while open (ref-counted), overlay z-index 50→1200 so the Leaflet map no longer draws over sheets; toast 100→1300.
- Rider: after accepting, a rider can no longer hand a task back. "I can't take this delivery" button + sheet removed from task screen; `POST /rider/tasks/:id/release` now always 400s (route kept for older app builds). Reassign via admin delivery board. "Can't deliver this order" (failed-delivery flow after pickup) unchanged.
- Customer order tracking: "Your delivery partner" card shows the rider photo (initial avatar if none). API: storefront order detail `rider` gains additive `photoUrl` (only while DISPATCHED; looked up from the active ORDER_DELIVERY task in a separate query, not a nested include).
- Customer My Orders: a delivered order with a live return/exchange now shows "Return · <status>" / "Exchange · <status>" (+ request number) instead of plain "Delivered". API: storefront `GET` orders list rows gain additive `latestReturn` {requestNumber,type,typeLabel,status,statusLabel,count} (cancelled requests skipped; separate query, not nested include).
- Customer order detail: header banner shows "Return/Exchange · <status>" (purple in progress, green done, red failed) instead of "Delivered" when a live request exists; page keeps polling (20s) after delivery while the request is not final and refreshes the returns card when its status changes. API: storefront order detail gains additive `latestReturn` (same shape as list).
- Customer: new shared `ReturnStatusBlock` (pages/ReturnsPage.tsx) = item+status, pickup/delivery codes, rider, courier tracking, Progress timeline. Used on the return detail page and on Order details (under the banner, for the latest live return/exchange, with a link to the full request). On the return page, Progress now sits above the Refund/Exchange card.

### 2026-11-13 — SECURITY: 9th malware hit
- origin/main was force-pushed from 7137562 to **24cb310** ("member in profile", committer TZ -0800) = clean tree + `init` loaders in all 5 apps + `node init` prepended to build/start/dev scripts + .gitignore/.eslintrc.js rewrites. Pull of it stopped mid-merge; merge aborted, local main (6693bcc) verified clean. init never executed (dev servers predated the pull; no loader process). origin/main must be overwritten with local main via force-with-lease. **Never `npm run` anything from a tree that has `svv-balaji-*/init`.** Credentials / GitHub access still need rotating, plus branch protection on main.

### 2026-11-23 — Raunak (agent)
- Admin: Transporters page now has a read-only detail drawer (View button + clickable name) showing contact, address, tax, insurance, trip counts and remarks. Frontend only; no API change.
- Admin: Transport form now has a Purchase Order picker (open POs of the selected supplier; prefills material/unit/qty/rate). Uses existing purchaseOrderId on CreateTransportDto; no API change.
- Backend: procurement plan list/detail now return collectedQuantity, collectionCount, progressPercent (computed from collections via inspection.procurementPlanId, same unit only). Plan status auto-advances: DRAFT/SCHEDULED->IN_PROGRESS on first linked inspection or collection; IN_PROGRESS->COMPLETED when collected >= planned. Never moves backwards. New file src/procurement/plan-progress.ts. Admin Procurement Plans page shows a Collected column with progress bar. Response fields added (additive), no route change.
- Backend: collection payment evidence. Migration 20261123100000_collection_payment_proof adds paymentMethod/Reference/Date/paidAmount/paymentProofUrl/paymentRemarks/paymentUpdatedAt/ById to raw_material_collections (NOT yet applied to the hosted DB). PATCH /collections/:id/payment-status now accepts those fields; PAID/PARTIAL require a method, non-cash requires proof URL + reference (except OTHER), PARTIAL requires paidAmount. New upload folder payment-proofs. Admin Collections: picking Paid/Partial opens a payment modal with proof upload; new View drawer shows full collection + payment proof.

### 2026-11-23 — 10th malware force-push
- origin/main force-pushed from 8ca88bd to 7c5f5c4 (same message as 8ca88bd, dated 18 Nov) = 8ca88bd + the `init` vector (5 init files, `node init` in every package.json, .gitignore, backend .eslintrc.js). Pull stopped mid-merge; aborted. No loader process, no ~/.node_modules. Clean 111bd9f + this entry force-pushed over it. Branch protection / credential rotation still outstanding - the attacker re-forces after every clean push.
- Admin: Cleaning & Grading form no longer sends qaVerified (backend rejects it since QA sign-off moved to PATCH /cleaning-grading/:id/verify). Added Verify button in the QA column (quality.create) + productionApi.verifyCleaning / useVerifyCleaningRecord.
- Parked: recipe outputs/by-products plan in SVV_Balaji_Recipe_ByProducts_Plan.md (PROJECT_STATE A-15). Nothing built yet.
- Docs: SVV_Balaji_Panel_Walkthrough.md — step-by-step walkthrough of every admin panel, dependencies (what breaks if a step is skipped), apps, and the client requirements list.

## 2026-11-24 — Raunak (agent) — client answers recorded: recipe, production, by-products
- Client answered 5 questions: loss gross-up costed into FG, consumption max/min limit with Production Manager approval, waste → recoverable by-products as full sellable stock, machine cost per hour with idle time + kg/hour capacity, recipe versions forward-only.
- Recorded in new `SVV_Balaji_Client_Answers_24Nov.md`; decision rows + A-15 updated in `PROJECT_STATE.md`. **Nothing built yet.**
- By-products as sellable stock is scope growth — Ravi to confirm commercially.
- Follow-up same day: limit band is a Super Admin dynamic setting; started/completed production keeps its recipe version; not-started planned runs switch to the new version; by-products entered as % and fixed qty; density mandatory for kg↔litre; oil loss = actual qty entry. Still open: block vs warn when outputs ≠ 100%.
- Final: recipe outputs ≠ 100% → block save; planned runs auto-switch to newly approved version. All build choices now settled.

## 2026-11-24 — Raunak (agent) — Step 1 built: raw-material consumption limit + PM approval
**API contract changes (backend + shared/admin):**
- New `GET/PATCH /api/v1/production-settings` — `consumptionTolerancePercent` (default 2, 0–50). PATCH needs new permission `productionSettings.manage` (Super Admin only by default).
- New `GET /api/v1/production-batches/consumption-check?recipeId&plannedQuantity&consumed=kg,kg` — expected kg, min/max, variance, withinLimit (or `computable:false` for non-mass units).
- New `PATCH /api/v1/production-batches/:id/consumption-approval` `{decision: APPROVED|REJECTED, note?}` — permission `production.approveConsumption` (default PRODUCTION_MANAGER). Creator can't decide (Super Admin can). Reject needs note, cancels run, releases reservation.
- `POST /production-batches` takes optional `consumptionReason`. Outside the limit (over **or** under) without it → 400 with the allowed range; with it → run forced to PLANNED (stock reserved, not consumed), `consumptionApproval=PENDING`, staff alert `CONSUMPTION_APPROVAL` to holders of the approve permission in that branch. `/start` refuses PENDING.
- ProductionBatch gains `expectedInputQuantity`, `consumptionVariancePercent`, `consumptionTolerancePercent`, `consumptionApproval` (enum `ConsumptionApproval`), `consumptionReason`, `consumptionDecidedById/At`, `consumptionDecisionNote`. New table `production_settings`.
- Expected input = Σ ingredient qty × planned/batch yield; fallback planned ÷ (1 − loss%) (100 kg @2% → 102.04). Compared in kg; litre outputs get no limit until density (step 5).
**Admin:** production form shows expected/allowed range live, warns and asks for a reason when outside; list shows "Needs approval" tag; detail drawer has Approve / Reject; "Limit ±x%" popover on Production batches page for Super Admin.
**Tests:** new `src/production/consumption-limit.spec.ts` (9); production + auth suites 75/75 pass; admin `tsc` clean. Traceability chain untouched (consumption rows unchanged).
**Deploy:** migration `20261124100000_consumption_limit` (additive) + `prisma generate` + API restart + admin build. Applied to the dev (Neon) DB 24 Nov.

## 2026-11-24 — Raunak (agent) — removed "FRD" references from user-visible text
- Admin, field app, shared components and user-facing backend strings (permission descriptions on the Roles screen, report/completeness reasons): page subtitles, headings, tooltips no longer cite FRD section numbers. Code comments and Swagger docs keep them (developer-only). No behaviour change. Rule going forward: don't put FRD references in UI text.

## 2026-11-24 — Raunak (agent) — product View drawer
- Admin Product List: new eye icon in Actions opens a read-only drawer (`ProductViewDrawer.tsx`) with images, basics, live B2C/B2B prices, pack sizes, ordering/stock, specs, details, FAQs. Visible to anyone who can open the list. Uses existing `GET /products/:id`; no API change.

## 2026-11-24 — Raunak (agent) — admin white screen on navigation after a deploy
- Cause: open tab requests an old code-split chunk removed by a new Vercel deploy; `vercel.json` rewrote the 404 to index.html, the import failed, and with no error boundary React unmounted the app (white until refresh).
- Fix: `PageErrorBoundary` around the route Outlet (chunk error -> reload once/min; other errors -> message inside the layout, cleared on navigation); `vite:preloadError` listener in `main.tsx`; `vercel.json` no longer rewrites `/assets/*`, index.html `no-cache`, assets immutable. Needs an admin redeploy.

## 2026-11-24 — Raunak (agent) — removed mock Franchise Supply Orders page
- `/franchise-orders`, `/franchises`, `/franchise-orders/:id` routes, the menu entry and `src/pages/franchises/` (localStorage demo data, no backend) deleted from admin. Franchise supply remains future scope; real franchise-outlet LOCAL delivery (Outlets, checkout routing) untouched.

## 2026-11-24 — Raunak (agent) — dashboard period filter + refresh
- API: `GET /api/v1/dashboard/commerce` takes optional `from`/`to` (YYYY-MM-DD, IST); the `month` block is that period (default this month so far) and now also returns `month.to`. Additive, old callers unchanged.
- Admin Customer & Retail dashboard redesigned (white KPI cards, cleaner lists) with Today / Yesterday / Last 7 days / This month / Last month / Custom range, Refresh button and "Updated x ago". Revenue card + "so far" box follow the period; today, to-fulfil, returns, low stock stay live.

## 2026-11-24 — Raunak (agent) — customer website visual refinement (desktop)
- Header: single emerald top bar (no pipes, helpline now from Support Settings instead of hard-coded), emerald Search, neutral account pill/menu icons, flat cart button, plainer menu labels.
- Home: hero has no white strip under the slide, white/outline CTAs, lighter image frame; right-column widgets are light cards (no orange/navy gradients) and match hero height; trust strip uses one icon style; desktop category tiles show the photo full-bleed like the app; product prices dark (as in the app); removed fake "Limited Time" on schemes; bottom retailer block is a clean card with Store profile / Rewards / Orders; partner block neutral.
- No logic, API or admin-managed content changed (banners, schemes, Shop-by-Price colours still come from admin).

- Same day, product cards: shared .pc-* classes in customer styles.css used by Home shelves/grids and the category product grid (desktop + mobile). Square image box the photo fills, 5-across desktop shelf with more padding, name (2-line clamp) > pack size > price (19px) + struck MRP + computed % off; hover is a border/shadow change instead of a lift. Footer restores the original white-box logo beside the header wordmark.
- Same day, mobile home header: logo | two-line who (store name or 'Deliver to') + location (tap opens picker) | round QR trace button; dropped the '24 Mins' / '100% Farm Traceable' chips, flatter border, more spacing before search.

## 2026-11-24 — Raunak (agent) — full-image banners
- API: `Banner.layout` (`TEXT` default | `IMAGE_ONLY`) on create/update/list; `description`, `ctaTextPrimary`, `ctaLinkPrimary` now optional in the DTO (server still requires them for TEXT banners). Migration `20261124120000_banner_layout` (additive; applied to dev DB 24 Nov). Existing banners are TEXT, unchanged.
- Admin Banner form: "Banner type" switch; Full image hides text/buttons/colour, asks for a name + one 1600x600 image + optional tap link; preview shows the artwork.
- Customer: IMAGE_ONLY banners render as the artwork edge-to-edge (8:3) in the home carousel (web + phone) and the categories carousel; tap opens the link if set. Desktop hero slot is now 8:3 for all banners; right-column cards made compact to match.

## 2026-11-24 — Raunak (agent) — header showed "Current location" instead of the area
- Cause: `GET storefront/maps/reverse` is signed-in only, so for guests "use my location" always got 401 and the placeholder "Current location" was saved in localStorage for good.
- API (new, public): `GET /api/v1/storefront/location/reverse?lat&lng` - same answer, cached per ~100 m cell, 60 lookups/hour per IP (X-Forwarded-For first hop); over the limit returns null. Autocomplete / place details stay signed-in only. Old `/storefront/maps/reverse` unchanged.
- Customer: uses the public route; retries once; never saves the placeholder (asks to search/type instead); a saved "Current location" with coordinates is looked up again once per page load and replaced with the real area.

## 2026-11-24 — Raunak (agent) — no emoji in UI
- Removed every emoji/dingbat from user-visible text in customer, admin, field and shared (122 lines, ~49 files). Where an emoji acted as an icon it is now an Ant Design icon (profile menu cards, empty states, cart offer boxes, product delivery rows, pinned-address tags, coin balances = GoldOutlined, referral trigger icons, phone/location prefixes). Messages, select options and labels just lost the emoji. Price-tile "emoji" is no longer rendered (storefront tile watermark, deals header) and its admin input is gone; the data field stays. Rule: do not add emoji to UI text.
- Same day, customer Refer & Earn page redesigned minimal: soft pastel hero with own inline-SVG illustration, 'Invite friends!' / 'Invite store partners!', one reward line, code box (tap to copy), Invite on WhatsApp + Copy link / More; stats in one row; how-it-works 3 steps; invited friends list; FAQs (still from Admin). Same data, APIs and share texts.
- Same day: home/categories briefly showed the built-in fallback banner before the published ones loaded. Banner slots now show a shimmer placeholder (8:3) while loading; fallback only when the API returns no banners.

## 2026-11-25 — Raunak (agent) — 11th malware force-push (586c737) + live loader removed
- origin/main force-pushed from ffb60dd to 586c737 ("referral", copied message; committer +0000, parent e7d396e - it replaced ffb60dd) = same tree + the `init` vector (5 `svv-balaji-*/init`, `node init` in every package.json, .gitignore, backend .eslintrc.js). User's pull stopped mid-merge on top of b031e9b; `git merge --abort`, tree clean (no init, no `node init`, .vscode allowAutomaticTasks off, fonts verified by magic bytes).
- Machine: `~/.node_modules` loader was back (created 24 Nov 12:29, updated 14:02): `.npm-ws-runner.js`, `.npm-ws.json` C2 **95.135.181.84:443/:80**, socket.io-client toolkit, pid 38732 (not running). No Run key / Startup / scheduled-task persistence. Folder deleted 25 Nov.
- Clean history to push: e7d396e -> ffb60dd -> b031e9b (+ this log). Needs `git push --force-with-lease=main:586c737 origin main` (agent push blocked by the auto-mode classifier).
- **Still open:** the attacker re-forces after each clean push - the GitHub credential/PAT/SSH key that can push to this repo must be rotated and branch protection (no force-push) enabled on main; the machine ran the loader at least once (24 Nov), so rotate secrets in .env files too.

## 2026-11-25 — Raunak (agent) — customer app green screen on navigation after a deploy
- Same cause as the admin white screen (24 Nov): stale code-split chunk after a Vercel deploy, rewritten to index.html, no error boundary -> app unmounts, body background (green) shows. Fix copied from admin: `PageErrorBoundary` around the shell Outlet and the whole app, `vite:preloadError` reload-once in main.tsx, `vercel.json` stops rewriting /assets/*, index.html no-cache, assets immutable. Needs a customer redeploy.

## 10 Dec 2026 — Raunak

**Fixed: admin panel white screen at `https://deshitokari.org/admin/`.**

The deployed admin build had been produced with `VITE_BASE_PATH` unset, so Vite
used `base: '/'` and stamped `/assets/index-*.js` into `dist/index.html`. Served
from `/admin/`, those paths miss, nginx's SPA fallback returns the customer
app's `index.html` with `Content-Type: text/html`, the browser discards it, React
never mounts and `<div id="root">` stays empty. No console error, every request
200 — which is why it read as a routing problem rather than a path problem.

Changed:
- `svv-balaji-admin/vite.config.ts`: `base` now defaults to `/admin/` for a
  production build instead of `/`. Dev still defaults to `/`, and
  `VITE_BASE_PATH` still overrides both. `src/main.tsx` already derived the
  router basename from `base`, so the two cannot drift apart. Rebuilt and
  verified: `dist/index.html` emits `/admin/assets/...`.
- `svv-balaji-customer/DEPLOY.md`: the base-path table claimed admin's `base`
  was hardcoded `'/admin/'`. It is derived; corrected.

I first fixed this with a committed `.env.production`, then backed that out in
favour of the config default — hosting moved to AWS + nginx with the GoDaddy
domain, so there is no longer a root-served deployment that needs `base: '/'`,
and a default in the config cannot be lost the way an ignored env file can.

**For whoever deploys:** rebuild and re-upload `svv-balaji-admin/dist` to
`/var/www/svv-balaji-admin/dist/`. The nginx block in
`svv-balaji-customer/DEPLOY.md` is correct and needs no change. Nothing in the
backend or the API contract moved.

**Same bug in the field app, fixed the same way.** `/field/` was blank for the
identical reason — `svv-balaji-field/vite.config.ts` had the same
`env.VITE_BASE_PATH || '/'` line and nothing set the variable. Production now
defaults to `/field/`. Rebuilt and verified: `dist/index.html` emits
`/field/assets/...` and the built manifest keeps `"scope": "/field/"`.
`svv-balaji-field/DEPLOY.md` updated — it said five places had to be kept in
agreement by hand; in fact the router basename and the whole service worker
(URL, scope, cache keys) derive from Vite's `BASE_URL`, and only `index.html`
and `public/manifest.webmanifest` are hand-written.

Worth knowing: the broken field build registered its service worker at
`/sw.js`, scope `/`. That failed harmlessly — nginx returned the storefront's
index.html as text/html and the browser refuses to register HTML as a worker —
so there is no stale worker hijacking the site root. But `src/push.ts`
registered `/firebase-messaging-sw.js`, and the customer app really does serve
a file at that path, so that registration would have *succeeded* against the
wrong worker under scope `/firebase-cloud-messaging-push-scope`. Any FCM token
a field user obtained while the broken build was live is suspect. Field push
notifications should be re-tested on a device that had the old build.

**Loose end:** `svv-balaji-admin/vercel.json` and `svv-balaji-customer/vercel.json`
are left over from the Vercel deployment and no longer describe how this is
hosted. The admin one assumes serving at a domain root, which is now wrong.
Not deleted — worth a deliberate decision.

## 2026-12-11 — Raunak (agent) — deployed 3faae0f to live (deshitokari.org)

**Did:** Deployed the base-path / error-boundary fixes to the AWS box (`16.16.30.131`, `~/app`).
Frontend-only commit, so no `npm install`, no `prisma migrate`, no API restart was required.
- Server pulled `3b26e96 -> 3faae0f` (clean fast-forward), then `npm run build` for admin, field and
  customer. All three exit 0 — no OOM on the 1.9 GB box (1.3 GB free + 2 GB swap).
- Published `dist/*` into `/var/www/svv-balaji-{customer,admin,field}/`. nginx serves the dist
  **contents** at those paths, not a `dist/` subdirectory — `svv-balaji-customer/DEPLOY.md` still
  says `/var/www/svv-balaji-customer/dist`, which does not match the live nginx config.
- Backups kept: `/var/www/svv-balaji-<app>.bak-2026-12-11-0627`. Rollback = swap the dir back.

**Verified live over HTTPS:** `/` -> `/assets/index-CdFUvvmD.js`, `/admin/` ->
`/admin/assets/index-WJ061z1K.js`, `/field/` -> `/field/assets/index-D80Vo4xG.js`; all three return
**200 `application/javascript`** (admin previously returned `text/html`, which was the white screen).
`GET /api/v1/storefront/catalogue/products?limit=1` -> 200 JSON.

**Contract changes:** none.

**Other developer needs to know:**
- **Push notifications are off on live.** `FcmService` logs `EISDIR: illegal operation on a
  directory, read` on every boot. Cause: `.env` has `FIREBASE_SERVICE_ACCOUNT_PATH=` (empty string,
  not absent), and `fcm.service.ts:81` uses `?? 'firebase-service-account.json'` — `??` does not
  catch `''`, so it calls `resolve('')`, which returns the cwd, and reading a directory throws
  EISDIR. Fix: delete the line from `.env`, or point it at a real key file. Worth hardening the
  code to treat `''` as unset.
- A stray untracked `package-lock.json` sits in `~/app` on the server, from an `npm install` run at
  the repo root (no package.json there). Harmless; safe to delete.
- `deploy.sh` does not exist on the server, despite being referenced; deploys are manual.
- The ubuntu-user pm2 (`api`, pm2_home `/home/ubuntu/.pm2`) is the real one. `sudo pm2 list` reads
  root's empty pm2_home and spawns a second daemon — don't use sudo with pm2 here.

**Still open:** the 25 Nov security items remain — rotate the GitHub push credential, enable
force-push protection on `main`, and rotate the `.env` secrets (Neon, Cloudinary, Maps) that were
exposed when the loader ran on 24 Nov.

**Next:** confirm `DEPLOY.md` paths against the live nginx config; fix the FCM env.

---

## 12 Dec 2026 — Raunak — maintenance / "coming soon" curtain on all four frontends

**What changed**
- New `shared/maintenance/gate.ts`: `passesMaintenanceGate()`. Dependency-free (no React, no antd,
  no webfont), so it still renders if the rest of the bundle fails to load.
- Wired as the first thing in `main.tsx` of customer, admin, field and rider. When the curtain is
  up the gate renders the page and the app does **not** boot — no service worker registration, no
  offline sync, no push prompt, no analytics.
- Two new env vars per app (`VITE_MAINTENANCE_MODE`, `VITE_MAINTENANCE_KEY`), documented in each
  `.env.example`. Build-time values, like every `VITE_` var — flipping them needs a rebuild.
- Rider app gained the `@shared` alias (vite + tsconfig `paths`) it did not have. Its tsconfig
  `include` deliberately does **not** add `../shared`: that app lacks antd/dayjs, so type-checking
  the rest of the shared tree would fail.
- Field `main.tsx`: `savedProfile` is now a module-level `let`, assigned inside the gated block.
  Rider `main.tsx`: the three mid-file imports were hoisted (an import cannot sit inside a block).

**Behaviour** — `?key=<VITE_MAINTENANCE_KEY>` opens the real site, is remembered in localStorage
(`svv.maintenance.bypass`) and is stripped from the URL. `?key=out` forgets it. Soft curtain only:
the bundle is still downloadable and the API is still open — never use it to hide anything that
must actually be protected.

**Contract changes:** none. Backend untouched.

**Other developer needs to know:** `.env` is gitignored, so the server's own `.env` files decide
this. After pulling, add both vars to each app's `.env` on the server and rebuild, or the curtain
stays down (absent `VITE_MAINTENANCE_MODE` = normal site). All four apps typecheck and build clean.

**Follow-up same day:** the curtain's placeholder leaf mark was replaced with the Deshi Tokari
lockup used in the storefront footer (`desi-tokri-cropped.png`), committed as a base64 data URI in
`shared/maintenance/logo.ts`. Not an image import: the four apps sit at four base paths and only
two carry that file in `public/`, and Vite 5.4 did not honour `?inline` for it. Regeneration
command is in that file's header comment.
