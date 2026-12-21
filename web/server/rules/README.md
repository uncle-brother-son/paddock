# server/rules

The business rules ported from the Retool backend functions, grouped by subject. Each rule takes
plain arguments and a `Queryable`, never a request or a staff context, so the staff, customer and
public routes can all call the same rule. Routes only parse input, call the rule and return.

Each ported file names its Retool source on its first line. `testing/` holds the test databases
and the replay harness: see `testing/README.md`.

`orders/` holds step C. `price-basket.ts` is the only place a basket is added up, and it reads
everything it needs in one statement (`load-basket.ts`), because each database round trip costs about
20 ms through Hyperdrive.

## The order transaction (T1, from W06)

`place-order.ts` places an order in one `db.transaction`: one statement locks (`locks.ts`), one reads
(`load-basket.ts`, the quote's own read), `priceFromFacts` prices, then one statement writes the order
with everything that doesn't need the booking (the gift card bought, the event's places, its booking
and attendees (W08), the lines, the stock claimed and its ledger rows, the pass bought, the address
saved to the customer, and from W09 the promo code's use, the store credit and the gift card used to
pay), one the booking with its line,
add-ons and add-on credits (`write-booking.ts`), one the audit rows. The order comes first (W07)
because a booking can be paid with a pass bought in the same basket, and that pass needs its line.
With no Stripe step it finishes inside T1: seven round trips for a basket with a booking, six
without (BEGIN and the time limits go as one), plus three in the route (the staff member and the
idempotency key, before and after). The rules it keeps:

- **Every refusal is a throw.** A `return` inside `db.transaction` would commit.
- **One lock order:** `LOCK_ORDER` in `locks.ts`. Every later Worker write that takes row locks
  takes them in that order, or two of them can deadlock. A slice that adds a lock adds it in its place.
- **Locks before reads.** The credit period is locked in its own statement before anything counts its
  bookings: a statement that waited for a lock still counts what it saw before waiting.
- **Postgres's own refusals** (the one-booking-a-day trigger, the overlap constraint, quote_booking)
  end the transaction, so they are turned into their reasons after the rollback, from
  `postgresRefusal` in `server/db/errors.ts`.
- **A deadlock is run once more.** Two orders inserting overlapping bookings at once can deadlock in
  the exclusion index (40P01). T1 calls nothing outside the database, so when it opened the
  transaction itself it runs once more (`inTransaction` in `place-order.ts`); a transaction it joined
  is its caller's. Work that calls Stripe or anything else outside the database must not do this.
- **Row order is set explicitly.** now() doesn't move inside a transaction, so rows that are read
  `ORDER BY created_at, id` (seats, order lines, booking add-ons, stock ledger rows, audit rows) get
  created_at from `clock_timestamp()`, a millisecond apart, in the INSERT. The booking's line is
  written from the order statement's clock, passed on, so it keeps its place among the others.
- **A gift card's code must be new, without poisoning the transaction** (W03-plan 2.4 item 3). Its
  INSERT is `ON CONFLICT (code) DO NOTHING`, every other write in the order statement waits on it, so
  a taken code writes nothing and the statement runs again with a new code: five tries, then
  `gift_card_code_exhausted`, as createOrder.
- **Stock is claimed once per variant**, for all the basket takes of it, with a guarded UPDATE, after
  the variants were locked in id order with the rest; the ledger keeps a row per line.
- **An event's places are claimed with claim_event_places's own guard** (on sale, not cancelled, room
  for every place), written into the order statement rather than called: a function in a CTE only runs
  if the CTE is read. The event is locked after the variants. Its booking is written only from the
  claim, its attendees only from its booking, so a claim that finds no room writes none of them and
  T1 refuses with `event_full`; the counts are checked as well (W08).
- **A pass is only written joined to its own line**, and the counts are checked, so neither can be
  kept without the other (checklist B3).
- **A promo code is locked FOR UPDATE, after the customer** (W09). Its uses are counted in the facts,
  after the lock. FOR UPDATE, not FOR NO KEY UPDATE, because the old createOrder claims a use by
  inserting a `promo_code_redemptions` row and then counting: its foreign key check waits for T1, so its
  count sees T1's use. The redemption is written only with the order.
- **Store credit is claimed with store_credit_apply's own guard**, written into the customer's one
  UPDATE in the order statement (which also saves the delivery address: a statement can't update a
  row twice), with its ledger row only from the claim, and the amount exactly as sent. A claim that
  finds the balance short refuses `store_credit_insufficient`, one that writes nothing otherwise
  `store_credit_failed`, as store_credit_apply's two answers did (W09).
- **A gift card used to pay is locked last**, and claimed with createOrder's guarded UPDATE (enough
  left, not voided, not expired on today's London date), marked redeemed when used up, with its
  redemption row only from the claim; `gift_card_insufficient_or_invalid` when it finds nothing (W09).
- **What orders.payment_method records** is W03-decisions Q9's table (`recordedPaymentMethod`), and
  the confirmed figures are checked in W03-plan 2.7's order: the cash figure, then the over-the-total
  reasons, then `payment_method_required`, then `amount_changed` (Q11's words). The amount due is
  checked when it is sent; the screen sends it from W14 (W09).
- **What isn't built yet answers NOT_BUILT** before any transaction opens. The list is in
  `place-order.ts`; each slice takes its part off it.

## The saved card: T1, collect, T2, and the one undo (W10)

A card order with something to charge runs W03-plan 2.1's pipeline:

1. **T1** (`place-order.ts`) does everything above, but writes the order `pending`, with its pending
   record in `orders.reader_payment` (`pending-order.ts`: a superset of the old reader snapshot, never
   with the old reader's `payment_intent_id`, so the old sweep leaves it alone), its event booking
   `pending`, and the delivery address not yet saved to the customer. Its claims are made and held.
   It commits **before** any Stripe call. The Stripe client is made before T1, so a missing key fails
   with nothing written. W03-decisions Q10: a card order while the customer has another order pending
   and under 15 minutes old is refused first, with the decided words (`order_still_processing`); and
   (W92lmn2, the last section) any order, however it is paid, while that other one holds a membership or
   pass it is buying.
2. **Collect** (`collect-saved-card.ts`) charges the saved card once: key `<orderId>:charge`,
   `metadata.order_id`, the description createOrder sent, all fixed by the pending record so a retry is
   the same request. A definite refusal (card error, invalid request) means nothing was taken; anything
   else is unknown and is sent once more with the same key. Still unknown: PAYMENT_UNCONFIRMED (502),
   the order held pending and **never undone here**; reconcile decides (W12). The Stripe client has
   10 seconds a call and no retries of the SDK's own (`ORDER_STRIPE_LIMITS`), so the Stripe part of an
   order takes 20 seconds at most.
3. **T2** (`finalise-order.ts`, one transaction) locks the order, re-checks it is pending, checks the
   PaymentIntent (succeeded, exact pence, gbp, this order, this Stripe customer), marks it paid with the
   PaymentIntent, confirms the event booking, saves the address when asked, and records `order.paid`.
   Safe twice. A PaymentIntent that doesn't check out leaves the order pending for a person. A
   database failure after the charge leaves it pending too, answering PAYMENT_UNCONFIRMED: a good sale
   is never refunded for a fault. T2 on an order already undone records `order.charge_without_order`.
4. **The one undo** (`undo-order.ts`, one transaction) on a definite refusal: locks the order (it,
   then LOCK_ORDER), refuses a paid one, gives back every claim exactly once (places, a pass session,
   add-on credits, stock and its ledger rows, event places, store credit and its ledger row, a gift
   card's balance and `redeemed_at` when this order set it, the promo's use with the order) and
   removes every row, recording `order.undo` with the snapshot (W92o3: but for the mobile and date of birth the
   checkout asked for; staff's close by hand the same). Run twice, the second finds nothing.

`LOCK_ORDER` now starts with an existing order: T2 and the undo lock it first.

W16 removed the dry run (`dryRunOrder` and `POST /api/v1/staff/orders/dry-run`), the staff app's shadow and the
parity route with it. `order-rows.ts` (the read-back) stays for the tests. `parity_log` and its 30-day purge are dropped by
migration 034 (W68).

## Step F's foundations (W36)

Step F (the staff app's `briefs/F-plan.md`) moves the membership, customer, store credit and gift card actions here,
slice by slice (W37 to W43). W36 adds what they share, with nothing switched on and no route:

- `contracts/account.ts`: every F route's input and output, in the old functions' field names.
- `memberships/failure-messages.ts`, `customers/failure-messages.ts`, `gift-cards/failure-messages.ts`: every word
  staff see from those actions, moved word for word and held to the old code by the test beside each.
- `memberships/membership-switch.ts`: step F's two kinds of `ORDER_SWITCH`. `membership_changes`: the cancel and
  undo, and moving memberships to a replaced card (W42). `payment_date_changes` (W41a): the payment date change's
  press and the legacy change-payment-date route's guard, and nothing else, so the date change can be switched off
  (and the old staff app put back for it) while the cancel and undo stay on. Each is off until the lead adds it; off
  answers `MEMBERSHIP_PATH_OFF`, naming its kind. The quotes, reconcile and the check never ask either.
- `memberships/left.ts`: a Stripe step left to do after the database change, for the two steps that are safe to
  repeat (a subscription's cancel date set or cleared; its card). Written in the action's transaction as a
  `membership.step_left` audit row (no new table), read before it is sent, sent again by reconcile every run, and
  closed by a `done` row (W40: only once it is older than the press's window, and at most 10 a run; see "Turns"
  below). A step Stripe refuses for good gets a `refused` row: it is then listed for a person on the
  stuck list (`steps`) and never sent again, until someone marks it sorted (the manual close's `left_step`). The
  newest step for a subscription and kind closes an older open one as `replaced`. Nothing here charges or refunds.
  W29's left cancel of a refunded membership's subscription (`orders/refund-subscription.ts`) ends the same way from
  W36: refused for good on reconcile's retry, it is recorded as `refused`, listed with its own words and not retried.

## Membership cancel and undo, and the membership reads (W40)

F-plan 4.3. The staff app's `setMembershipCancellation` and `getSubscriptions` are thin calls to these.

- `memberships/cancel.ts`, `POST memberships/:id/cancel` and `POST memberships/:id/undo-cancel`. The database first,
  Stripe second (the old routes did it the other way round):
  - **M1**, one transaction under the membership's lock: who may (staff with Issue refunds, read from the signed-in
    staff member; or, on the customer channel, the membership's own customer: the website's, W92g); found and
    active; cancel: no cancel scheduled, no payment date change in progress, a next renewal date that is after today
    in London (W40a, Wayne 16 Nov: on the renewal day, or while it is overdue, the cancel is refused
    `renewal_due_today` until the payment has moved the date on; the end would be a day already here); undo: a cancel
    scheduled whose last day hasn't passed; no step of the last change still being sent. Then the last day written or
    cleared, a `membership.cancel_scheduled` or `membership.cancel_undone` audit row with the `cancel_at` it will
    send, and the Stripe step left (`left.ts`) when the membership has a subscription.
  - **The end date** (`membershipEnd`): yearly, the next renewal. Monthly, the later of the next renewal and
    start + 2 months, where a day the later month doesn't have is that month's last day (Q33: started 31 December,
    28 February; the old sum gave 3 March). `cancel_effective_date` is the day before (the last day of access);
    `cancel_at` is London midnight at the start of the end date.
  - **Stripe**, after M1, for the membership's own subscription (never found by its order): read first, then
    `cancel_at` set or cleared with `proration_behavior: 'none'`, under a key from the step's id. Went: the step is
    `done`. Refused: M1 is put back in one transaction (`membership.cancel_put_back`; the date only if it is still
    what M1 wrote), the step closed, and the press refused with Stripe's reason (`stripe_refused`). No clear answer:
    the step stays left, the answer carries `left`, and reconcile finishes it.
  - **The webhook stays.** `customer.subscription.updated` still copies Stripe's date onto the membership
    (`membership_sync_cancel_at_period_end`). An unrelated event between M1 and the Stripe step clears the date for a
    moment; the step's own event puts it back.
  - Gated by `membership_changes`: off, both routes answer `MEMBERSHIP_PATH_OFF` before anything is read.
- **Turns** (`left.ts`; W36 review S1). Reconcile sends a step only once it is older than the press's window
  (`PROCESSING_MINUTES`); a new cancel or undo is refused while a step of the same kind on that subscription is still
  inside the window ("still being sent"); after its send, reconcile looks again under the membership's lock, and for a
  step a newer one has replaced it writes nothing and settles the newest instead; a press Stripe refuses leaves again
  the wish its step had replaced (W40a: only while its own step is still the newest). Reconcile takes at most
  `MAX_STEPS_PER_RUN` (10) steps a run.
  - W40a (W40 review S1). When the newest step was already closed `done` by its own press, and the run's send of it
    isn't confirmed, or the run's own send of the replaced step got no clear answer (it can still land in Stripe
    later), the newest step's wish is left again as a new step (`keepForALaterRead`; its `left` row carries
    `leftAgainFor`). It is listed, a new press waits its window, and the next run past the window reads Stripe after
    any late send and sends the wish again if needed. A newest step still open is left open in the second case.
    Without this a stale send could be the last word with every step closed and nothing listed.
  - W40a. "Newest" (`newestOf`) follows the `replacedBy` links and, past a step that is closed with no link (a
    press's `done`, a put-back), takes the latest step left after it: a closed step is never linked to the next
    press's step.
  - W40b. A newest step still open in that second case is also marked (a `stale_send` row, not an ending), before
    Stripe is asked about it. Its own press, finishing after the run, finds the mark and leaves the wish again
    instead of closing the step `done` (`recordStepDone`). If the transaction that leaves a wish again (or writes the
    mark) fails, the run answers the item as `left` with the reason `step_not_left_again` and its `order.reconcile`
    row names the step (`leaveAgain`); every later run tries again (`leaveAgainLater`, no Stripe call) until a row
    with another outcome settles it. `left.ts`'s header says what is guaranteed and what isn't.
  - W40c. The net under all of that: every step that closes (done, replaced, put back, sorted by hand, left again)
    is checked once more, 20 minutes after it closed (the window plus 5), by one read of its subscription set against
    the newest wish for that subscription and kind (`checksDue`, `checkAfterClosing`; never the membership's row,
    which the webhook makes agree with Stripe). Agrees: one `membership.step_check` row (`checked`). Something else:
    the newest wish is left again as a new step in the same transaction as the row, under the membership's lock and
    only while it is still the newest; it is listed, a new press waits, and the next run past the window sends it.
    A subscription Stripe can't find, or has ended with an undo still wanted, is left again already refused: listed
    for a person, never sent. No clear read: nothing written, tried again every run, and left again (so listed) after
    2 hours (W40d; 24 before). At most 5 checks a run (`MAX_STEP_CHECKS_PER_RUN`), before the run's own steps; a check
    is an item in the run's answer only when it leaves a step (`step_check_disagreed`, `step_check_unread`,
    `step_refused`).
  - W40d (W40c review S1, S2, L4, and a loop guard). A sorted wish is a person's: a step marked sorted is never read,
    held to Stripe or sent again (its check is one `checked` row, no read), so a hand fix that differs from the wish
    stands; a press made after it is checked as any other. The loop guard: when the check disagrees about a wish that
    a check itself left again and that was then sent and closed `done`, it is not left to send again but left already
    refused, for a person with Mark sorted (a Stripe that stores a value differently from the one sent can't make the
    same change go out over and over). W40d also gave the two legacy routes (`app/api/memberships/cancel` and
    `undo-cancel`) a guard, `memberships/legacy-guard.ts`: both routes and the guard were removed at W44.
- `memberships/list.ts`: `GET memberships` (the Subscriptions list) and the profile's membership rows
  (`customerMemberships`, used by `customers/read.ts`), from the same code: named columns, the payment date button's
  refusal (`payment-date-status.ts`), and `refunded`, worked out from the membership's own order line
  (`order_line_items.refunded_at`; no column of its own). Any active staff member.
- The stuck list's `steps` say what each is (`what`: a cancel date to set, with `lastDay`; a cancel date to clear; a
  card), when it was left, and the words: while it is being sent, what to do if it stays (set it in Stripe by hand:
  the step is read first, so the next check closes it); once Stripe has refused it, what to put right before Mark
  sorted; and, when Stripe can't find the subscription at all, that. The manual close of a step writes the
  `order.close` row every other close writes, against the step.

## The payment date change (W41)

`memberships/payment-date.ts` (F-plan 4.4, 4.10; bugs FB1 to FB4; Q10 / lead call L8; Q18; R7). The one step F action
that takes money, on the saved-card pattern: the record first, every Stripe key from the record, an unclear answer
held and reconciled, and the card never charged a second time.

- **The quote** (`GET /api/v1/staff/memberships/:id/payment-date/quote?newRenewalDate=`): the old quote, field for
  field; any active staff member; never asks the switch.
- **The press** (`POST /api/v1/staff/memberships/:id/payment-date`, body `newRenewalDate`, `override`,
  `overrideReason`, `confirmed.amount`; Issue refunds; a press key; behind its own kind, `payment_date_changes`, W41a):
  - **P1**, one transaction, no Stripe: the customer's lock, then the membership's; every old refusal in the old
    order (W41a: and, in the quote too, a renewal due today or earlier in London, `renewal_due_today`, as W40a's
    cancel: Stripe takes that payment later in the day, and the date must not move before it lands); the window; nothing to charge; the six-month rule and its override; Q10 (the order's own test and words);
    Q18 (the figure worked out now against `confirmed.amount`, half a penny either way, else `TOTAL_CHANGED` with the
    new quote); no cancel or undo step still open on the subscription; the `pending` row (one per membership); the
    `membership.payment_date_changed` row `started`, which carries everything the later steps need (no new table).
  - **S1** the subscription read and the legacy route's checks (the stale-date guard included): refused, the row
    `failed`, nothing charged.
  - **S2** the charge, once, key `<changeId>:charge`, `metadata.change_id`: declined, the row `failed`; unclear, held
    (`PAYMENT_UNCONFIRMED`, step D's words).
  - **S3** the date move (`trial_end`, `proration_behavior: 'none'`), key `<changeId>:move`: refused, a `refunding`
    mark is committed, then the charge is refunded once (key `<changeId>:refund`) with its watch (W32) written in the
    transaction that fails the row; unclear, held. A refund Stripe refuses outright leaves the row pending for a person.
  - **P2**, one transaction: the order (paid, card, the payment), its membership line, `next_renewal_date`, the row
    `done`, the audit row.
- **A pending row holds the membership**: no second change, no cancel, no undo, however old it is.
- **Reconcile** (`orders/reconcile.ts`, `reconcilePaymentDateChange`; item kind `date_change`): never charges. It
  lists the customer's payments by `metadata.change_id`: none, the row is failed; one paid, it lists the payment's
  refunds (a refund of ours, or the mark: the refund is recorded or sent and the row failed; with no mark, a refund
  nobody here made: left for a person), then reads the subscription (the date as asked: P2; else the move again under
  a key of the run's own, then P2 or the refund). Only with a key of the record's own mode is "nothing found" taken as
  "nothing charged". W41a (W41 review B1 to B3): before the move is sent again, S1's checks are run again on the
  subscription just read, and a failure (Stripe renewed it since the press, a cancel was set) refunds the charge with
  the check's words instead of moving the date over a month already paid for; a refund reconcile sends goes under
  `<changeId>:refund:<requestId>` (Stripe replays a 500 saved against the press's key for ever); and a refund is ours
  only when its `metadata.change_id` says so: with the mark and a part refund someone made by hand, ours (no amount)
  gives back the rest.
- **The stuck list** (`paymentDates`) shows each one past the window with what it is waiting on. **The manual close**
  (`held_payment_date`, Issue refunds) is only for one reconcile has left for a person (`PAYMENT_DATE_CLOSE_REASONS`):
  it records what Stripe last showed, fails the row, and sends nothing.
- **The legacy route** `/api/memberships/change-payment-date` was removed at W44, with its guards (W41, W41a). With
  `payment_date_changes` off nobody can change a payment date until it is on again: there is no old route behind it.
- Tests: `payment-date.test.ts` (every refusal in order, each Stripe outcome, a crash at each step, reconcile each
  way, the close), `payment-date-postgres.test.ts` (two presses at once; a press against a cancel, both ways),
  `testing/replay/payment-date-replay.test.ts` (the 42 recorded scenarios, with their named differences).

## Members change plan (W96)

`memberships/plan-change.ts` (the press), `plan-change-options.ts` (what each change is and costs) and
`plan-change-scheduled.ts` (one waiting for its renewal). From the desk and from the member's account, the same rule.

- **What each change is.** Dearer at the same billing: at once, the difference for the days left charged to the saved
  card. The same price: at once, free. Cheaper, or monthly to yearly: from the renewal. A member from Wix with no
  payment taken here yet: at once and free, either way, a payment date moved meanwhile included
  (`BEFORE_FIRST_PAYMENT_SQL`). £45 to £105 with 10 of 30 days left is £20.00.
- **The charge is ours, not Stripe's proration**: one payment under `<changeId>:charge`, then the subscription's price
  moved with `proration_behavior: 'none'`. An unclear answer is held (`charging`) and reconcile settles it
  (`PAYMENT_UNCONFIRMED`); it is never charged again. Paid, but the membership has changed meanwhile: refunded once.
- **The credits** are the database's own sum (`membership_plan_change_figures`, 056): the new plan's allowance less what
  has been used this month, never below zero. `apply_membership_plan_change` is the one writer of `plan_id`.
- **At the renewal**: the row waits as `scheduled`, with Stripe already on the coming price. The hourly credit job
  applies it on the day, before it gives any credits. Anything that shows or charges the next payment must read the plan
  it renews on (`renews-on-sql.ts`), not `plan_id`.
- **Monthly to yearly** is the one price step that may cross intervals, and only with `trial_end` beside it: without it
  Stripe gives the member a free year (`left.ts`).
- **A cancel drops a scheduled change**, and keeping the membership doesn't bring it back. A payment date change is
  refused while one is scheduled, and the other way round.
- **The switch**: `member_plan_changes` (not `plan_changes`, the catalogue's prices). Online also needs
  `customer_memberships`. Off stops new changes; reconcile and the credit job never ask it.
- Locks: the plans (shared, so a price change waits), the customer, the month of credits, the membership, the change.

## Credits, Herd and store credit (W37)

Step F's first slice: the four actions that never touch Stripe (F-plan 4.5). Each write is one transaction with its
audit row, behind a press key, and has no switch kind (lead call L3): there is nothing to stop part way.

- `memberships/credits.ts`, `POST memberships/:id/credits` (adjustMembershipCredits). Issue refunds, a whole number
  that isn't 0, `session` or `addon`, and a reason, in that order. Then it locks **the membership's current credit
  period, then the membership** (`CREDIT_ADJUSTMENT_LOCK_SQL`, in `LOCK_ORDER`): a booking paid with a session credit
  locks the credit period (`lockForOrder`, `lockForBooking`), not the membership, and one that draws or returns an
  add-on credit locks the membership, so an adjustment queues behind either (bug FB7). The facts are read after the
  locks, in their own statement. Session credits move the period's allocation **from what is there** and are refused
  below what is used; add-on credits are refused below zero (FB10; migration 025 is the database's backstop). The
  `membership_credit_adjustments` row and a `membership.credits_adjusted` audit row go in the same transaction (FB8).
  W149 (WQ557): so does the member's email, `membership_credits_adjusted`, one for each adjustment (`email/credit-emails.ts`),
  unless staff took "Email the customer" off (`emailCustomer` false; left out, it is on). The route sends it after commit. The audit
  row's `email` says how it went: `queued`, `not_asked`, or why none was written (`account_closed`, `no_address`,
  `membership_ended`, `kind_not_live` before migration 061). It says what changed and what the member has now, read as it is sent,
  never the reason nor who pressed. Tests: `email/credit-emails.test.ts`, `testing/migration-061.test.ts`.
- `GET memberships/:id/credit-adjustments` (getMembershipCreditAdjustments): the history, newest first. Any active
  staff member.
- `POST memberships/:id/herd` (setMembershipHerd). Issue refunds. Under the membership's lock: true or false sets the
  override and the flag; null clears the override and applies the automatic rule **to this membership only**
  (`HERD_RULE_SQL`, the expression of the database's `refresh_herd_flags()`, held to the saved function word for word
  by `credits.test.ts`: a migration that changes the rule must change both). A `membership.herd_set` audit row holds
  who, and the flag and override before and after (FB11; no reason is asked for, lead call L13).
- `customers/store-credit.ts`, `POST customers/:id/store-credit` (adjustCustomerStoreCredit). The old checks in the old
  order (mode, amount, reason, then Issue refunds), then the database's `store_credit_apply` (which locks the customer)
  and a `customer.store_credit_adjusted` audit row. No upper limit on any of them (lead call L14).
- `account/refusal.ts`: how every step F action refuses (`accountRefusalDetailsSchema`: the reason, the words, the
  action). Issue refunds is checked by the rule, not the route's `permission`, so the refusal carries the old words.
- A fault inside the transaction answers INTERNAL with nothing changed, and that answer is stored against the press
  key like any other: the same press again gets it back (the screens say "no answer" and keep the key); a new press
  runs afresh.


## Gift cards (W38)

The five gift card actions (F-plan 4.6; lead call L2 for picked up and shipped). None touches Stripe: each write is one
transaction with its audit row, behind a press key, and has no switch kind.

- `gift-cards/admin.ts`, `POST gift-cards/:id/extend` (extendGiftCardExpiry). Issue refunds, then a whole number of
  months from 1 to 120 (W38a; Wayne, 16 Nov: above 120 is `invalid_months`, refused before the database is touched),
  then under the card's lock (`FOR NO KEY UPDATE`: the lock an order paying with the card and a refund
  voiding it both take; a gift card is last in `LOCK_ORDER`, and nothing else is locked). The facts are read after
  the lock, in their own statement.
  - **Q46 (Wayne, 15 Nov; bug FB13):** a **voided** card whose own order line has been refunded
    (`order_line_items.gift_card_id`, `refunded_at` set: the refund voids the card and stamps the line in one
    transaction, and its undo clears both) is refused `voided_by_refund`; one whose balance was moved to store credit
    (a `store_credit_transactions` row of reason `migrated_from_gift_card` naming the card: migration 010) is refused
    `voided_to_store_credit`. Each refusal says why in words. A card voided with neither on record is un-voided, as
    before. **Anything new that voids a card must leave one of these two marks, or add its own here,** or Reactivate
    brings the card back. `gift-cards/voided-writers.test.ts` (W38a) holds this: it finds every statement in the
    Worker that writes `gift_cards.voided` and fails when one appears beyond today's (one that voids, in
    `orders/refund-lines.ts`, which stamps the line in the same transaction; two that un-void, the extension here
    and the refund's undo).
  - **Q47 (Wayne, 15 Nov; bug FB14):** a card that has already expired (its expiry before today's London date, as
    `claimGiftCard` reads it) counts the months from today; one still in date has them added to its expiry.
    Postgres's own date sum, so a month on from the 31st is the month's last day (Q33).
  - A `gift_card.extended` audit row: who, the months, the old and new date, where they were counted from, and
    whether the card was voided (FB15).
- `POST gift-cards/:id/picked-up` and `…/shipped` (setGiftCardPickedUp, setGiftCardShipped). The card must be one to
  pick up (or to ship). Under the card's lock: the flag with who and when, or cleared, and a `gift_card.picked_up` /
  `gift_card.shipped` audit row with what was there before. Any active staff member, setting or clearing (FB24: the
  old functions let someone with no staff record clear a flag).
- `GET gift-cards` (getGiftCards: the Gift Cards page and New Order's gift card search) and
  `GET gift-cards/:id/redemptions` (getGiftCardRedemptions). Named fields (`GIFT_CARD_COLUMNS`, held to the saved
  schema by `admin.test.ts`: a new column on `gift_cards` fails the test until someone decides whether staff see it).
  Any active staff member (FB16).

## Customers (W39)

The three customer actions (F-plan 4.6). None touches Stripe: the one write is one transaction with its audit row,
behind a press key, and has no switch kind.

- `customers/create.ts`, `POST customers` (createCustomer). One rule for every channel that makes a customer:
  `staff` today; `customer` is the website's sign-up and guest checkout (F-plan 4.9), which the rule takes but no
  route sends yet. Every field trimmed and the email lower-cased, then the old checks in the old order with the old
  words (a first name, a last name, an email that looks like one, a date of birth, not in the future, 18 or over on
  London's date). Each refusal now carries a reason beside its words (`CREATE_CUSTOMER_REASONS`).
  - **W39a (review L1):** an email holding a control or format character (a zero-width space U+200B, a byte-order
    mark U+FEFF: nobody can see either) is refused with the email words, never stripped. It would otherwise be stored
    as an address of its own that no sign-in matches. The spaces, tabs and line ends around an address are still
    trimmed.
  - **FB23:** the date of birth must be a day the calendar has. The old check asked only whether JavaScript could
    read it, and JavaScript reads 1990-02-30 as 2 March, so the database's own words reached staff.
  - **FB21:** an email already on file in any case is refused with the old duplicate words (`lower(email)` on both
    sides, inside the transaction). Two creates of one address at once both pass that check; the second insert waits
    on the first's and the database's unique rule refuses it: the key on `email` as written, or migration 027's index
    on `lower(email)` (`CUSTOMER_EMAIL_UNIQUE_RULES`). The rule answers that violation as the same duplicate refusal
    once the transaction has rolled back, never as a fault. **A writer that doesn't lower-case is only stopped by
    027** (lead call L10): until it is applied, an address in capitals written outside this rule can still sit beside
    ours if the two are written at the same moment.
  - A `customer.created` audit row: who and the channel (on the customer channel, the new customer).
  - **For the website build:** the website gives a date of birth only when the account holder attends or buys a
    membership or pass. W85a: migration 036 lets `customers.date_of_birth` be null, and the website's sign-up is its
    own rule (`customer/sign-in.ts`, below), not this one: this rule still asks for a date of birth on both channels,
    as staff's New customer form does. Still to do (the checkout brief): a check wherever a date of birth is needed
    (the account holder attending a session or an event, a membership or pass purchase), asking for it then.
- `customer/sign-in.ts` (W85a, backend log 9, 25): the website's sign-in, on routes of their own mode,
  `customer_sign_in` (a verified login that may have no customer yet; `server/http/route.ts`). The login's email is
  the token's `email` claim, confirmed by Supabase's own user record (`createSignInVerifier`, one `getUser` call;
  `user_metadata.email_verified` is not trusted, as the user can write it), never the request's.
  - `POST customer/sign-in/link`: the login's customer (by login, else by email in any case, locked); one with no login
    is linked (`customer.login_linked`); one with another login refuses CONFLICT `email_linked_elsewhere`, with a
    `customer.sign_in_refused` audit row on that customer (the refusal is returned out of the transaction so the row
    commits, then thrown); none answers `needs_details`. Safe twice.
  - `POST customer/sign-in/create`: first and last name, phone optional, no date of birth. One transaction: as link
    first; else the insert, `ON CONFLICT DO NOTHING` on every unique rule, so a customer of this email (or this login)
    written at the same moment makes it write nothing, and the transaction links that customer instead
    (`sign-in-postgres.test.ts`). A unique refusal from the link's update runs the transaction once more. W85 (Wayne,
    30 Nov): `marketingConsent` (the popup's "Email me with news and offers") is saved on the new customer
    (`marketing_consent`, and in `customer.created`'s details); left out is no. W85 Level 3: a customer found instead
    keeps their details, but a tick turns their consent on, never off (`answerKeepingTick`, a `customer.marketing_consent`
    audit row; nothing written when it was on already).
  - `GET customer/me` (`customer` mode): first name, email and the account sections, from what the customer has ever
    had (`ACCOUNT_SECTIONS` in `contracts/sign-in.ts`).
    - WQ102 (Wayne, 27 Nov): the Orders section lists every order (bookings, events, shop, gift cards, memberships),
      so it unlocks on any order, as built.
    - **WQ103 (Wayne, 27 Nov), not built yet:** a section unlocks only on a paid or confirmed row, never on an unpaid
      or abandoned checkout. Today `readMe` counts any row (a pending order, a cancelled booking, a membership row
      written before Stripe confirms). To be built with the website's checkout, where "paid" is defined.
  - WQ101 (Wayne, 27 Nov): only an email-code login is taken (`app_metadata.provider` `email`, read from Supabase's
    user record, not the token), until another provider is reviewed; any other refuses FORBIDDEN `email_login_only`.
  - A login deleted in Supabase leaves its customer (migration 037, WQ99: `customers_auth_user_id_fkey` is ON DELETE
    SET NULL, where it was CASCADE): the customer keeps everything, unlinked, and signing in again links them again.
    A linked login whose email changes in Supabase is still found by its login; `customers.email` is not changed.
- `customers/read.ts`, `GET customers` (getCustomers: the Customers page, the customer picker and New Order's payment
  step). One customer by id, or a search (every word in a name, the email or the phone, or the whole search in "first
  last"), or the newest 200. Named fields (`CUSTOMER_LIST_FIELDS`): never the Stripe ids, the website login or the
  consents.
- `GET customers/:id` (getCustomerDetail: the profile). Memberships, session passes, booking history, store credit
  and its last 100 movements, event bookings, in the old function's shapes. The membership and pass rows name every
  column the old `cm.*` and `csp.*` gave but `order_line_item_id`, which no screen reads and W36's contract left out
  (`CUSTOMER_MEMBERSHIP_COLUMNS`, `CUSTOMER_PASS_COLUMNS`, `CUSTOMER_COLUMNS_NOT_SENT`, held to the saved schema by
  `customers.test.ts`: a new column on either table fails the test until someone decides whether staff see it).
  From W40 the membership rows are read by `memberships/list.ts`, with the Subscriptions list. W92c2 (WQ201):
  `addon_credits_period_id` (migration 042) is not sent either: the Worker's own bookkeeping, no screen reads it.
- `memberships/payment-date-status.ts`: why "Change payment date" is refused on a membership row, for the profile
  and, from W40, the Subscriptions list. Ported from the read part of the staff app's `shared/membershipPaymentDate.ts`.
  From W41 it is the rule's one home (the quote and the press read it too), with one change: a pending change holds
  the membership with no 15-minute expiry. `payment-date-status.test.ts` holds it to the frozen copy but for that.
  W96: refused too for a member from Wix until their first payment here (`BEFORE_FIRST_PAYMENT_SQL`), in its own words.
- All three routes: any active staff member (FB16: the old reads checked nobody).

## The reader: T1, the intent, finalise and cancel (W11)

A reader order runs the same pipeline, with the screen collecting between the intent and T2:

1. **T1** (`place-order.ts`) writes the order `pending` with its pending record (`ReaderSnapshot`,
   `method 'reader'`), its event booking `pending`, every claim held, and **no** payment method yet
   (createOrder's reader branch left it unrecorded until finalise; T2 records Q9's). It commits **before**
   the intent (bug 14). Q10 covers the reader as it covers the card: a held Worker card or reader order
   counts however old, any other pending order for 15 minutes, and only when the reader has something to
   take. Nothing left for the reader is refused in T1 with createOrder's `reader_nothing_to_charge`.
2. **The intent** (`reader-intent.ts`): the Stripe customer found or made (`ensureStripeCustomer`, its
   first real user, under `<customerId>:stripe-customer`), then one `paymentIntents.create` with the
   legacy route's parameters (`card_present`, `setup_future_usage` only when the customer agreed to save
   the card, `supabase_customer_id`, `order_id` and `flow` in the metadata), under `<orderId>:reader-intent`,
   for the server's figure. A definite failure, or no Stripe customer, means no intent: the one undo, and
   the old words (`reader_intent_failed`, PAYMENT_FAILED). Anything else is sent once more with the same
   key; still unclear: PAYMENT_UNCONFIRMED, held, never undone. The intent's id, its Stripe customer and its
   Stripe mode (`livemode`, W11a) are then written onto the pending record (in their own transaction, so
   Postgres bounds the write) as the old reader's own `payment_intent_id`, on purpose, so the old
   finalise, cancel, sweep and stuck list can still finish a Worker reader order (switching back,
   W03-plan 3.2). The order answers `pending_reader` with `pendingReaderPayment`. Creating an intent
   takes no money: only the tap, against the secret the screen is given, can.
3. **Finalise** (`reader-order.ts`, `POST /api/v1/staff/orders/:orderId/finalise`): reads the order and
   the PaymentIntent, checks it to the **exact penny** (`amount` and `amount_received`), this order's,
   gbp, this Stripe customer; reads the card when the customer agreed to save it (`server/stripe/saved-card.ts`,
   the legacy resolve route's reading); then T2 marks it paid in one transaction, with the method, the
   card (`customers.saved_*`, `customer.card_saved`), the address and the event booking. A card that
   can't be saved never stops it: paid, with the old warning (bug 7). A payment that doesn't check out,
   a Stripe read with no clear answer, or a database fault in T2 leaves the order pending: never refunded,
   never undone. Answers as data, the old function's union.
4. **Cancel** (`POST /api/v1/staff/orders/:orderId/cancel`): the legacy route's cancel (read; succeeded is
   never cancelled; cancel; read again if that fails), then the one undo. A payment that had in fact
   succeeded is finalised instead, with the PaymentIntent just read. Anything unclear from Stripe changes
   nothing: a 401, 403 or 400 on the read, or a failed cancel whose read after isn't succeeded or
   canceled. A 404 means "never existed" (undone) only when the key in use is of the mode recorded with
   the intent (W11a): Stripe answers 404 to the other mode's key for an intent that exists. The undo takes
   the add-on lines with the order (bug 8) and clears a gift card's `redeemed_at` only when this order
   set it (bug 9).

Every Stripe call on these routes (the setup intent's too, from W11a) is answered by 30 seconds after the
request started, each with what is left (at most 10 s) and none with under 2 s left
(`server/stripe/deadline.ts`). `ensureStripeCustomer`'s read and write-back of the Stripe customer run in
their own transactions with the lock and statement limits cut to what is left, so they end by it too. Finalise and cancel are
safe twice and against each other: T2 and the undo lock the order and re-check it, and Stripe's own state
decides which can go. Memberships on the reader
stay NOT_BUILT (W13). Card saving with no order (`payments/terminal.ts`): the
SetupIntent (`ensureStripeCustomer`, then `card_present` for off-session use under a key from the customer
and the press), and the saved card, ported as it is (W03-decisions Q19).

**The card reader is driven from here** (W131, `payments/card-reader.ts`; Stripe's server-driven integration): the staff
app never talks to a reader. `GET /api/v1/staff/terminal/readers` lists those at `TERMINAL_LOCATION_ID`, on or off.
`POST .../readers/:readerId/start` asks one for a card; it is sent an order (`orderId`), a booking change (`pendingId`)
or a card save (`setupIntentId` with its `customerId`), never a PaymentIntent: the rule reads that from the record, which
must still be waiting, and refuses a reader at any other location. One send per record, under `<record>:reader-process`,
sent once more with the same key when Stripe gives no clear answer; Stripe charges an intent once whatever is sent.
`GET .../status` (asked every second or so) says `succeeded` only when the intent has, and a decline with its reason.
`POST .../cancel` says `cancelled` only when it is true: Stripe accepts a cancel after the card has gone through too, so
the intent is read again after it; while the card is being processed Stripe refuses, and the answer says it is too late.
It leaves another payment on the reader alone. None of the four changes an order: the finalise, cancel and saved-card
routes do, reading Stripe for themselves as before. On a test key a simulated reader is given Stripe's test card
(`presentTestCard`); on a live key never. The Terminal SDK's connection token and the reader answers' client secret went
in W134.

W134 (WQ484). **One reader, two desks:** a start is refused (`reader_busy`, "The card reader is busy with another
payment.") while the reader, as Stripe says, asks for another payment's or card save's card. One asking for an intent that
has ended is free, and so is one whose card save has been left over 15 minutes (its tab closed; a card save has no record
for the 15-minute check to find). **A card save that is cancelled** has its SetupIntent cancelled at Stripe too, once the
reader has stopped or when it isn't answering, so a reader that missed the cancel can't save the card later; an order's or
booking change's own cancel does the same for its payment. **The 15-minute check** (`reconcile`) tells the reader to stop
(`stopReaderFor`) before it cancels an order or change left waiting, only if that reader is asking for that payment. A
scheduled run has no `process.env`, so `server/scheduled.ts` hands it `TERMINAL_LOCATION_ID`.

W135 (WQ495). **Stop the reader** (`payments/stop-reader.ts`, `POST .../readers/:readerId/stop`): staff end at once what a
closed tab left on the reader, or another desk started. It names only the reader: what it asks for is read at Stripe and
matched to the order or booking change waiting for that payment. The reader is told to stop as by the desk's own Cancel
(which cancels a card save too), then the order's or change's own cancel runs, as in the 15-minute check. Unlike that
check, nothing is cancelled when Stripe refuses the reader's cancel or gives no answer, as a customer may be tapping. A
card that went through is never undone: the answer is `already_taken`, and that cancel finishes the sale. `GET .../busy`
says whether the reader is asking for a card, whoever started it; the staff app's header shows the button by it.

## Reader flows, reconcile and the schedule (W12)

**Reader flows** (`orders/reader-flow.ts`, routes `POST /api/v1/staff/reader-flows/:pendingId/finalise` and `/cancel`):
finaliseReaderPayment and cancelReaderPayment for Move, Settle and Add Guest, rows in the old shapes. Finalise
checks the PaymentIntent to the penny, then one transaction locks the flow row, records the payment (order and
line), the gift card part, a move's old places and pass session, an Add Guest's add-on lines, marks the row and
writes `reader_payment.finalise`. The undo is one transaction too (`reader_payment.cancel`). Only flows the Worker
started (their record carries `method: 'reader'` and `request_id`, written by step D); the old screens' are refused
(`old_reader_flow`). A database fault after the payment holds the row (`finalise_failed`); it is never refunded for it.

**The undo refuses `changed_since`** (W10 review L1): T1 writes `held_booking` (session, party size) on the pending
record; if old code has since cancelled, moved or resized the booking, or the event booking isn't pending, the undo
changes nothing and the order waits for a person.

**Reconcile** (`orders/reconcile.ts`): Worker orders and flows pending over 15 minutes (Q14), oldest first, after the
automatic refunds. It reads Stripe with list (never search), cancels an intent nobody can pay, runs T2 or the undo,
and refunds a payment that landed on an order or flow already undone (`<id>:refund-charge` / `:refund-reader`, its
row written first, listed until Stripe confirms). It never sends a charge. A 401/403 stops the run with one
`reconcile.stripe_refused` row. "Nothing found" counts as nothing taken only when the record's `livemode` is the
key's. Every action is an `order.reconcile` row. Old orders and flows are counted and left to the old sweep.

**W12a (the W12 review's fixes).**
- **Orders the old screens moved out of pending** (`orders/changed-elsewhere.ts`, review S1): from minute 15 the old
  Cancel & Refund can reach a held Worker card order's booking, give its money back as store credit and set the order
  `partially_refunded`. Reconcile also selects Worker card and reader orders that are neither `pending` nor `paid`,
  have no PaymentIntent on them and no `order.paid` or `order.undo` row (T2 sets `paid` with its PaymentIntent and
  writes `order.paid`; the undo deletes the order and writes `order.undo`), made in the last 30 days and over the
  15-minute window old. It lists the customer's intents by `metadata.order_id` as for a held order and records what it
  finds (`reason: 'changed_elsewhere'`, `finding`: taken with the amount, nothing taken, still open, unclear, other
  mode), once per finding. It never cancels, refunds, finalises or undoes them. Taken and nothing taken are final: the
  order isn't read again. The stuck list shows them with plain words for a person. The selection reads the last 30
  days of orders through `idx_orders_created` and each candidate's audit rows through `audit_log_entity_idx`.
- A held reader order found paid by listing goes through the reader's finalise (`finaliseReaderOrderFound`), so its
  card is saved, or R6's warning given (L4).
- The refused-key watch covers the whole Stripe client (L6); an item that had already acted keeps its row.
- The late refund's rows are the system's, even on a staff member's run, with `runBy` naming who ran it (L7).
- FakeStripe saves nothing against an idempotency key for a 401 or 403 (Stripe saves a result only once an
  endpoint has started), so the late refund is sent again with the same key once the key works.

**The schedule** (`server/scheduled.ts`, `custom-worker.ts`, `wrangler.jsonc`): every 5 minutes, inside the Worker,
the database from the Hyperdrive binding and Stripe from the Worker's secret. 50 items and 120 s a run; a staff run
(`POST /api/v1/staff/orders/reconcile`) 10 items and no new item after 15 s, every Stripe call answered by 20 s (W13;
`MANUAL_LIMITS`). One item's worst case
(W12a, correcting W12's 70 s) is about 86 s: a held reader order whose tap lands while reconcile cancels it, with
save-card, makes six Stripe calls (the list, read, cancel, read again, then the two card reads) at 10 s each, plus T2
and its row at 13 s each. Each extra page of a Stripe list adds 10 s (ten pages, the cap, about 176 s). So a scheduled
run ends by about 206 s, or about 296 s with ten-page lists, inside the 5 minutes to the next run (overlap would be
safe) and far inside the 15-minute limit. The arithmetic is in `orders/reconcile.ts` (`SCHEDULED_LIMITS`). The stuck
list is `GET /api/v1/staff/orders/stuck`. Their schemas are in `contracts/reconcile.ts` (W14b; exported to the staff app).

**The Orders page (W14b).** The staff app's Resolve now runs two calls: `reconcileOrders` (this run, for what the
Worker made) and the old `sweepPendingReaderPayments`, which now skips every Worker order and flow (one actor per
item). Its stuck list is the Worker's list for Worker items merged with the old function's own query for old ones.
Reconcile's put-back retries come last in a run, and a row Stripe refused for good (`refused`) is listed but never
retried (W13c review L4); a staff run's reader flows keep to the run's deadline (W12-6). **The manual close**
(`orders/close-stuck.ts`, `POST /api/v1/staff/orders/stuck/close`, Issue refunds and a reason, no Stripe call):
- `held_order`: a pending Worker order reconcile left as `changed_since` or `compensation_unfinished` (with its mark,
  and W14c: only when the latest held `order.compensate` row says `definite`, every step left a definite Stripe
  refusal; otherwise `still_checking`, since reconcile finishes it itself, also after a person did the steps in Stripe).
  In one transaction, order locked first: if old code changed nothing, the one undo (a compensation's end, by hand);
  otherwise what old code hasn't changed goes back as the undo gives it (stock, store credit, a gift card used, the
  event places while the event booking is still pending, anything it was buying) and the order goes; the booking's
  places, pass session and add-ons never (its add-on lines stay with the booking, `order_id` cleared). Refused if
  something it was buying is in use.
- `changed_elsewhere` and `subscription_left`: recorded as sorted (`order.close`; a `cancelled` subscription row),
  which the stuck list and reconcile then leave out. Nothing moves.
- `late_refund` (W14c): a late payment's refund Stripe refused (`failed`), once refunded by hand: its refund row
  written again `confirmed` with `byHand`, which the stuck list then leaves out. Refused while the refund is on its way.
Refused, with nothing changed, unless reconcile has left it for a person (for a changed-elsewhere order: a final
finding or the other mode), or once it is settled meanwhile. Racing reconcile, each locks the order first.

## Memberships: the subscription, its compensation, and reconcile (W13)

`orders/membership.ts` holds the membership's Stripe steps; `place-order.ts` (the saved card) and `reader-order.ts`
(the reader's finalise) run them; `finalise-order.ts` (T2) writes the membership; `reconcile.ts` settles what is left.

- **T1** writes the membership's line (and, on a buy-new booking, its row, active with no subscription, and its first
  credit period, so the booking draws its credit; Q3: a pass bought beside it too). Its pending record carries what
  the subscription needs (`membership`: plan, frequency, price, first payment, first invoice, coupon, Stripe price) and
  the exhausted membership it replaces (Q8). `confirmed.firstInvoice` is checked like `toCollect` on the card.
- **The saved card**: the Stripe price checked (exists, active, recurring gbp of the interval, exactly the plan's price),
  the card made the invoice default, the coupon (`order-<orderId>`, key `<orderId>:coupon`) when credit or a promo pays
  part of the first payment, the subscription (`<orderId>:subscription`, `metadata.order_id`), the rest of the basket
  charged (`<orderId>:charge`, Q21), the old subscription cancelled last (Q8), then T2.
- **The reader**: the price checked before the intent; at finalise the card must be reusable, the price again, a coupon
  covering the whole price (the tap took the first payment), the subscription, Q8, then T2 (which saves the card).
- **One rule per kind of failure** (W11 review L3): before anything is taken, the undo; definite after a subscription or a
  payment exists, `compensateOrder` (the `compensation` mark first, then the subscription cancelled and checked, each
  payment refunded under `:refund-subscription`, `:refund-charge` or `:refund-reader`, each answer checked, then the undo
  with `order.compensate`); unclear, held (PAYMENT_UNCONFIRMED); a database fault in T2, held. T2 and the undo refuse a
  marked order (only the finished compensation undoes it).
- **Cancels are DELETEs**: no key (Stripe ignores keys on DELETE); a failed cancel is read back, and only `canceled` counts.
- **Reconcile** lists the customer's subscriptions (`status: 'all'`) and payments by `metadata.order_id`: everything
  planned succeeded, the old cancel then T2; part done, compensate and undo; a marked order, finish the compensation;
  nothing found (in the record's mode), the undo. It never starts a charge or a subscription.
- **Deadline**: every Stripe call of a membership press (the saved card's order, the reader's finalise, and cancel's
  finalise-instead) is answered by 25 s from its start (the charge's first send and the coupon's delete too); a
  compensation starts only with time left, and a mark that returns too late ends there, held, with no row; anything
  not done in time is held for reconcile.
- **W13a, the screen's reader finalise against reconcile (review B1)**: before it asks Stripe for the subscription,
  the finalise writes its start (`membership.subscription_started_at` and `_by`) in a guarded UPDATE that refuses a
  marked order. A compensation that found no subscription (reconcile's "a tap but no subscription", or the screen's own
  before its start) marks the order only when no other press's start is younger than 2 minutes, in one statement on the
  locked row, and once marked lists Stripe again and cancels any subscription it finds. If the screen still makes one
  for an order T2 then finds gone or marked, it cancels it at once and writes `order.subscription_left`; one it can't
  confirm cancelled stays on the stuck list's warnings until put back. W92o3: the row names the Stripe customer, who can't
  close their account meanwhile.
- **W13a, the rest of the review**: the first invoice is checked by what it was for (its `total`; Stripe's minimum
  charge and the customer's balance can change what it took, which is what a compensation refunds) (S1); on the saved
  card, Q8 and T2 wait for the charge to succeed (S2); T2's definite checks are read before Q8's cancel (card, reader,
  reconcile), and a compensation after a confirmed Q8 cancel says the old membership was cancelled too (L1); the late
  refund of a payment the compensation already refunded under the same key counts as done (B1's side effect).
- **W13b**: the saved card's press puts back a subscription it made for an order T2 finds gone or marked, as the
  reader's finalise does (`order.subscription_left`); reconcile adds a saved-card membership's charge that succeeded
  during its own cancel attempt to what a later refusal refunds.
- **W13c (the W13a review)**: one press at a time may start a reader membership's subscription: the start's write also
  refuses while another press's start is younger than 2 minutes, and that press answers `subscription_starting` with
  nothing sent and nothing compensated (B1); a press whose start replaced an expired one lists Stripe again in its own
  compensation (decision "W13c call"). The check before Q8 runs in a transaction; T2 records a subscription its press
  made as `left` in its own transaction when it finds the order gone or marked, and the put-back runs (and writes) only
  with time left to send, so nothing is written after T2 once the window has closed (S1). Reconcile retries each open
  `left` put-back on an order no longer pending: cancelled (checked), its first invoice refunded under its key, then a
  `cancelled` row that closes the stuck list's warning (L3).
- **W13d (the W13c review)**: T2 also records the press's subscription as `left`, and the press puts it back, when the
  order was paid with another payment, or it is otherwise not pending (S-1).
  Reconcile's saved-card path passes the subscription it found as made here, so an order undone by another actor
  between its list and T2 leaves a row the next run puts back (S-2). The retry takes only rows whose order no longer
  exists, never a paid one (L3).

## The switch and the screen (W14a)

`ORDER_SWITCH` (a Worker secret) lists the kinds of order the Worker takes: `no_stripe`, `saved_card`, `reader`,
`membership`, `reader_flows`, `booking_changes`, comma or space separated. Empty or unset means every kind is off. `order-switch.ts`
decides a basket's kind from what was sent: any membership is `membership`; otherwise the reader is `reader`, the
saved card `saved_card`, and anything else (cash, gift card or store credit alone, nothing owed) `no_stripe`.
`reader_flows` and `booking_changes` are step D's (below). `POST /api/v1/staff/orders` answers
`ORDER_PATH_OFF` (501) for a kind that is off, before the order is touched; the answer is stored against the
request's key like any other, so a retry with the same key gets it again. The quote, finalise, cancel and
reconcile ignore the switch.

W16: the staff app's old order code is gone, so the switch is an emergency off switch. `createOrder` is a thin
call to this route; on `ORDER_PATH_OFF` it places nothing and tells staff the kind is switched off.
`finaliseReaderOrder` and `cancelReaderOrder` are thin calls too, with no `old_reader_order` fallback (no order the
old checkout started was left, checked live on 11 Nov). No failure falls back. T1 failing in the database (a lock timeout, a deadlock after its retry, a failed write) is a definite answer:
`order_not_saved` with plain words, so the screen's next press gets a new key. Stored answers lose their client
secret after the pending window (`pruneClientSecrets`, run by the schedule). The route stores its answer in a
transaction (8 s statement limit), counted at 8.1 s in the timing convention.

## Booking changes: foundations (step D, W17)

Step D moves the booking changes (Move, Add Guest, Settle, Remove Guest, the refunds, the cancels, the two setters)
here one slice at a time (staff app `briefs/D-plan.md`). W17 laid the ground; nothing is switched and no route exists yet.

- `bookings/load-booking.ts`: the booking, its seats (seat 1 first), its session and type, what is open on it (any
  pending flow, card or reader, old or new, and an order still being paid: the old NO_READER_PAYMENT_OPEN), and its
  refund figures. `lockAndLoadBooking` locks first, in LOCK_ORDER.
- `bookings/locks.ts`: `lockForBooking`, one statement: the booking, its customer, the sessions (id order), credit
  periods, the pass, memberships, the gift card. LOCK_ORDER now has `booking` straight after `order`; a flow's C2 and
  undo lock the flow's row, then the booking.
- `bookings/money-left.ts`: getBookingRefundFigures, the order card portion and an order's status after refunds, as the
  old code worked them out, except W05l later 1 (permanent with Q36): a gift card part with no order is gift card money.
- `bookings/flow.ts`: a booking change on the saved card is a flow with `method: 'card'` (`pending_reader_payments`,
  written by C1 with no PaymentIntent). `settleCardFlow` charges under `<pendingId>:charge` with `metadata.pending_id`,
  then W12's C2 (`finaliseFlowInTransaction`, which now writes `payment_method 'card'` and the PaymentIntent onto the
  row) or, on a definite refusal, W12's undo. Unclear: held (Q35's words), never undone. Safe to run again at any point.
  The reader routes refuse a card flow (`not_a_reader_flow`). Reconcile and the stuck list learn card flows at W19.
- `bookings/booking-switch.ts`: `booking_changes` for any change that moves money, plus `reader_flows` and `reader`
  for the reader (W18: taking `reader` out stops New Order's reader now, and the booking changes on the reader as
  W19 / W20 / W24 move them to the Worker; until then the live Settle, Move and Add Guest on the reader are the old
  Retool code, which reads no switch) and `saved_card` for a card charge; off answers BOOKING_PATH_OFF (501) before anything. Only starting a change is gated: finishing
  or undoing a held one never is. A change that moves no money (special requests, status) needs no kind.
- `bookings/failure-messages.ts`: every word staff see from a booking change, word for word from the four dialogs'
  maps and the old functions, plus W17's (the switch, Q35, Q37, a held card flow).
- `contracts/bookings.ts`: the routes' inputs (old param names, loose; `confirmed`/`figures` for Q18) and the figures.
- Tests: the replay's step D side (`testing/replay/booking-side.ts`, `booking-replay.test.ts`) with setup through the
  frozen copy of the old functions (`testing/legacy-booking/`), and the W17 golden gaps (`w17-*` scenarios).

## Special requests and status (step D, W18)

The first two booking changes on the Worker; the staff app's `setBookingSpecialRequests` and `setBookingStatus` are
thin calls to them. `bookings/edits.ts`, each one transaction: `lockAndLoadBooking` (the booking and its customer),
the rule, the audit row, then the write. A refusal is an ApiError whose `details` (`bookingRefusalDetails`) carry the
old reason and the words staff see; it writes nothing.

- `POST /api/v1/staff/bookings/:bookingId/special-requests` (`booking.special_requests`): trimmed, cut to 500
  characters, null when empty; `booking_cancelled` on a cancelled booking. The audit row keeps lengths, not the text.
- `POST /api/v1/staff/bookings/:bookingId/status` (`booking.status`, `{ from, to }`), N3: only `pending`,
  `confirmed`, `completed`, `no-show` (`invalid_status`); never from `payment_needed` (`booking_payment_needed`) or
  `cancelled` (`booking_cancelled`), and never while a payment is still being taken on the booking (W18 review S1:
  a held Move, Settle or Add Guest flow, or an order still being paid; `card_payment_open` with the card words when
  every open flow is a saved-card one, else `reader_payment_open`), since the undo needs the status the payment left.
  Special requests stay allowed then. A no-show made active again on a day the customer has another booking gets the
  one-a-day trigger's own words (`duplicate_day_booking`); one whose time another booking now overlaps,
  `time_conflict`.
- Neither moves money, so neither checks the switch.

## Settle and the flow pipeline (step D, W19)

`bookings/settle.ts`, `POST /api/v1/staff/bookings/:bookingId/settle`; the staff app's `settleLapsedBooking` is a thin
call to it. Gated first by the switch (`booking_changes`; the card also `saved_card`; the reader `reader_flows` and
`reader`). The amount is seat 1's stored price, never recalculated.

- **C1, one transaction, no Stripe** (with T1's once-only deadlock retry): `lockAndLoadBooking` (the booking, its
  customer, the gift card), the old checks in their order, Q18's confirmed figures (`figures.amountDue`,
  `figures.toCollect`; the cash tick's `confirmedCashAmount` when no `toCollect` is sent; over half a penny refused
  with the new figure and Q11's words), the store credit and the gift card claimed (New Order's words for a voided,
  expired, missing or used-up card), the booking confirmed with seat 1 paid and its credit released, `booking.settle`.
  **W37a (W37 review S1):** with card money still to come the membership credit is NOT released at C1. Its period and
  `membership_credit` stay on the booking (the period still counts it used, so nobody can spend it while the payment
  is pending), the record says `release_credit_on_finalise`, and C2 clears them. The undo has nothing to take back.
  No card money: the gift card's row (the booking, no order), commit, settled. Q36: no order for cash, gift card or
  store credit. A database fault rolls all of it back: `settle_not_saved`, nothing kept.
- **Card money:** the flow's record (`pending_reader_payments`, `method` card or reader, `request_id`, `livemode`,
  `stripe_customer_id`, every part) is C1's last write. The saved card: `settleCardFlow` charges once under
  `<pendingId>:charge` (metadata `pending_id`), then W12's C2 (the card part's order and booking line, as today) or, on
  a definite refusal, the undo; no clear answer is held (Q35's words), never undone here; a C2 fault after the card
  paid is held (never refunded) with its PaymentIntent written onto the row on its own. W17 review S1: nothing is
  sent for a record older than 60 minutes. The reader, pending-first (W12-7): the intent under
  `<pendingId>:reader-intent` with `metadata.pending_id`, written onto the record with its Stripe customer and mode;
  the screen collects, then W12's flow routes finish or cancel it.
- **Reconcile** (`reconcileCardFlow`) never sends a card flow's charge: it lists the customer's payments and matches
  `metadata.pending_id`. One succeeded: C2. None, or only declined or cancelled ones, past the window: the undo.
  Anything else (`payment_processing`, unclear): left held. A charge landing on an undone card flow is refunded by the
  late-refund step. The stuck list shows card flows as the Worker's with their own waiting words; the old sweep, the old
  stuck list and `OLD_DUE_SQL` count a card or reader flow with a `request_id` as the Worker's.
- **W17 review S2:** step C's undo locks the order's booking straight after the order (LOCK_ORDER), so it and a
  booking change's C1 queue rather than deadlock.

## Add Guest and add-ons (step D, W20)

`bookings/add-guest.ts`, `POST /api/v1/staff/bookings/:bookingId/guests`; the staff app's `addBookingGuest` is a thin
call to it (a guest, add-ons, or both). Settle's shared pieces (a part's amount, the held-payment refusal, the store
credit and gift card claims, C1's transaction) are in `bookings/money-in.ts`, used by both.

- **The prices**, in the old order: add-ons as New Order (member, else sale, else base; a sent price only with Manage
  pricing, and then a different one needs a reason); the guest's seat: private, the tier for the new headcount less
  price paid less money owed plus the booking line's promo share plus part refunds, never below £0 (Q25, Q27); public,
  the band's seat price, always paid. With no payment and money due the answer is those figures (`priceImpact`) and
  nothing is added (the dialog's first call); a quote is never gated by the switch, an add with nothing to pay is
  (`booking_changes`), a payment before anything is read.
- **C1, one transaction, no Stripe:** the booking, its customer, its session, the add-on credits' memberships and the
  gift card locked in LOCK_ORDER; the checks; Q18's figures (`amountDue` the guest plus the paid add-ons, `toCollect`);
  the place (+1, public), the add-on credits, the store credit, the gift card (New Order's guarded claim, stamping
  `redeemed_at` when used up: O1) claimed before any Stripe call (bug 9); the guest, the booking, the add-on lines. No
  card money: its own paid order (as today, Q36) with the seat on its booking line, the add-on lines, the gift card's row
  and the store credit's link on it; `booking.guest_add`. Card money: the flow record, then the saved card
  (`settleCardFlow`) or the reader, pending-first, as Settle. The party size is part of the locked booking, so two
  guests at once queue and the second is priced at the new headcount.
- **W05c Noticed 5:** C2 (`finaliseFlowInTransaction`) writes an Add Guest's seat on the booking line and the paid
  add-ons on their own lines of the same order, so the booking line is the card money less the add-ons, never below £0.
  The refund figures' seat money is unchanged.

## The refund pipeline: Part refund, Refund the rest, It already arrived (step D, W21)

`bookings/refunds.ts`; `POST /api/v1/staff/bookings/:bookingId/refunds` (Part refund), `/refunds/owed` (Refund the rest),
`/refunds/owed-arrived` (It already arrived), all Issue refunds; `GET /api/v1/staff/bookings/:bookingId/refund-figures`
(the figures, any active staff member). The staff app's `refundBooking` amount paths and `getBookingRefundFigures` are
thin calls; Cancel & Refund keeps its old body until W23.

- **R1, one transaction, no Stripe:** the booking (and its customer) locked; a payment still being taken, or a Worker
  refund claim still open on the booking, refuses; the figures (`money-left.ts`) and the amount, to half a penny (Q18,
  the old words with the new figures); the claim (`price_paid` lowered, a part refund also in `part_refunded_amount`,
  Refund the rest lowers `refund_owed_amount`); the plan (card parts: the booking's lines newest first, each order's
  card portion used once, each line's seat money, one part per order; the rest to store credit; or, Q26, cash handed
  over, capped at `cashLeft`); the claim's row `booking.refund_claimed` (`worker: true`, the plan, the key's mode). No
  card part: the store credit (or the cash) and the finished row in the same transaction.
- **The card parts:** after R1 commits, each sent once under `<claimId>:refund:<orderId>` with `metadata.claim_id`.
  The first refused (nothing went): R1 undone (`put_back`, or owed again for Refund the rest) and the old words. A
  later one refused (W26a; Wayne, 14 Nov): it and the rest owed on the booking, live or cancelled, never store credit,
  with Stripe's reason in the warning and on the finished row (`refused`); a person checks Stripe, then uses It
  already arrived or Refund the rest. A later one with no time left to send (W21a, review L6): it and the rest owed
  on the booking, live or cancelled (W26b), for Refund the rest to send to the card (Stripe never refused them; store
  credit only on a cancelled booking). No clear answer: held (`held` in the answer,
  Q35's words); no press sends it again. Then **R2**, one transaction: each part on its lines' `card_refunded_amount`,
  the store credit, the orders' status, `booking.part_refund` / `booking.refund_owed` (the old rows' fields) and
  `booking.refund_finished`. R2 failing after money went: held too, with words saying what went.
- **Refund the rest after the old screens' unclear refund:** owed money old Move, Remove Guest or Cancel & Refund put on
  the booking after a card refund with no clear answer (`booking.card_refund_unsure`, until W22 to W24) is looked for in
  Stripe by its old `refund_key` first, every page of each PaymentIntent's refunds (the old 24-hour look-up's job).
  W21a (review L1, L2): the look runs before R1; R1 checks, under the booking's lock, that the notes are still the ones
  looked for, and that each old refund that went is exactly one planned part on its PaymentIntent. Otherwise nothing is
  sent or claimed (`refund_check_failed`; for an old refund that went, words naming it and saying to check Stripe, then
  use It already arrived). A part it matched is stored in the claim (`matched`: the order and the old refund's id): the
  press never sends it, and the press's R2, reconcile and the `held_claim` close all record it as gone, never owed.
  Stripe not answering the look: nothing sent or claimed, `refund_check_failed`.
- **Reconcile** (`orders/reconcile.ts`, `reconcileClaim`): a Worker claim with no finished row, past the window. It lists
  the refunds on each planned PaymentIntent and matches `metadata.claim_id` (never sends): found (succeeded or pending),
  or a part the claim matched to an old refund (W21a), is recorded; not found ends as money owed (Refund the rest), or store credit if the booking has been cancelled since
  (it has no button left). Left for a person: the other Stripe mode, two refunds for a part, a refund of another
  amount. Its rows are `order.reconcile` against `refund_claim` / the claim's id.
- **The stuck list** shows held claims (`claims`); the manual close has `held_claim` (the card money not recorded goes on
  the booking as owed, for It already arrived or Refund the rest) and `held_flow` (W19 review later 1: W12's undo for a
  card or reader flow reconcile left for a person, the payment found named for a person to refund).

## Remove Guest and Remove add-on (step D, W22)

`bookings/remove-guest.ts` and `bookings/remove-addon.ts`, through the W21 pipeline (`refunds.ts`: claim kinds
`remove_guest` and `remove_addon`). `POST /api/v1/staff/bookings/guests/:guestId/remove/quote` and `.../remove`;
`POST /api/v1/staff/bookings/addon-lines/:lineId/remove/quote` and `.../remove`. The quotes are reads (any active staff
member, never gated). The removals take the amount staff confirmed (Q18, half a penny either way), are idempotent, and
are gated by `booking_changes` only when money goes back. The staff app's `removeBookingGuest` and `removeBookingAddon`
are thin calls.

- **Remove Guest R1, one transaction:** the booking, its customer and session locked; the guest read again under the
  lock (a second tab finds it gone: W02 finding 11); a payment still being taken (W18a's words) or a Worker refund
  claim still open refuses; Issue refunds only when money goes back; the confirmed amount; then the guest deleted, a
  public place released, the party size and price paid lowered, the refund planned (W21's `planRefund`: the booking's
  lines newest first) and the claim written with the guest (its row too, when there are card parts, for the undo).
  Private guests (no seat price, and Q38), credit and pre-band seats refund £0: no claim, `booking.guest_remove` only.
- **Remove add-on R1:** the line claimed (`removed_at`); inside 24 real hours nothing back (`none`, the old note);
  a credit add-on's credits back while its membership is active (`credit_returned`), else the old note; a paid add-on
  refunded: card first on the order that paid for it (`planAddonRefund`, capped at that order's card portion), the rest
  to store credit linked to that order. Its card part's lines are add-on lines.
- **The press and R2 are W21's:** each card part once under `<claimId>:refund:<orderId>`. R2 records a guest's card
  part on the booking lines and stamps the guest's line once nothing is owed (the old `stampRemovedGuestLine`); it
  stamps the add-on line with what went back and how. The first card part refused: the undo puts the guest back
  (their row, place, party size, money) or the add-on back on the booking, with the old words. Unclear: held; the guest
  or add-on stays removed; reconcile records what went and puts what never went on the booking as owed (store credit
  on a cancelled booking). `booking.guest_remove` / `booking.addon_remove` are the actions' own rows.
- **W22a: Remove Guest follows the 24-hour rule** (Wayne's decision, 13 Nov), with the add-on's check on the same
  wall-clock start (`load-booking.ts`'s `sessionStartWallClock`): inside 24 real hours of the session the quote is £0
  (`insideTwentyFourHours: true`), the guest is removed with the place released and nothing back (no claim, no Issue
  refunds, the line not stamped, the seat's money left on the booking for Part refund), and `booking.guest_remove`
  carries `reason: 'inside_24_hours'`.

## Cancel & Refund, Cancel & return credit and Cancel (payment needed) (step D, W23)

`bookings/cancel.ts`, through the W21 pipeline (`refunds.ts`: claim kinds `cancel` and `cancel_credit`).
`POST /api/v1/staff/bookings/:bookingId/cancel-and-refund/quote` and `.../cancel-and-refund` (Issue refunds);
`POST /api/v1/staff/bookings/:bookingId/cancel-credit/quote` and `.../cancel-credit` (any active staff member; Issue
refunds only when ticked paid add-ons are refunded). The quotes take the ticked add-on lines and are reads: never
refused for an open payment or refund, they say what a press would be refused with now (`blocked`, the old words). The
presses take `confirmed: { refund, addonsRefund }` (Q18, half a penny each; missing counts as £0), are idempotent, and
are gated by `booking_changes` only when money goes back (W26a, audit S3: Cancel & return credit counts the club's
refund of paid guests, `confirmed.refund`, with the add-ons', so the emergency stop stops it too). The staff app's
`refundBooking` (no amount) and `cancelCreditBooking` are thin calls.

- **One card part per order per claim (item 1).** `planRefund` takes a cancel's ticked paid add-on lines after the
  booking lines: each against the order that paid for it, sharing that order's card portion (used once), each capped at
  its own amount; the rest to store credit. An order's seat and add-on money are one part, one refund, one key (order
  £45 on the card, seat £40 and towel £5: one £45 refund). A part's add-on lines carry `addon: true`; R2 records the
  booking lines' share on them and stamps the add-on lines with theirs. With no add-on lines the plan is W21's.
- **Cancel & Refund R1, one transaction:** the booking, customer, session and the ticked credit add-ons' memberships
  locked; the ticked lines read again under the lock; a payment still being taken, a Worker refund claim open, a
  booking already cancelled or the 24-hour rule refuse (old words); the confirmed figures; then the booking cancelled
  with nothing owed (it gives what is owed too; `price_paid` stays, as on every cancelled booking), its places released
  (a private booking's whole session, a public one's party), the ticked lines claimed with their credits back while the
  membership is active, the refund planned (price paid and the ticked paid add-ons) and the claim written with what R1
  changed (`cancel`: status, cancelled time, owed, places, add-on lines and their stamps as they were). To the card, an
  old screen's unclear card refund is looked for first (W21a's look-up): one that went must be exactly one planned part,
  or nothing is sent. With no money at all there is no claim; R1 writes `booking.cancel`.
- **Cancel & return credit R1 (N4: one transaction):** the old checks in the old order (not a credit booking, not
  cancellable, a payment open, a refund open, money paid: "Remove paid guests first, then cancel." when seat 1 is
  credit-covered and guests are paid, the 24-hour rule except on a payment-needed booking); the cancel, its places, a
  pass's session back while the pass is unexpired, whether the credit can be used again (its period still current, or
  the pass unexpired), the ticked lines' credits, and paid lines refunded when staff chose card or store credit (£0
  inside 24 hours, the old note). The booking's lines are stamped only when all its seat money had gone back already
  (the old `stampLinesIfSeatMoneyAllBack`), after the add-ons.
- **The press and R2 are W21's.** R2 gives a cancel's store credit as the old functions did: the seat's (note "Booking
  refund", linked to the booking's own order), then the add-ons' per paying order ("Add-on refund: 1× Towel."), each
  row a millisecond after the one before (one transaction, one `now()`); stamps the add-on lines; stamps Cancel &
  Refund's booking lines (the old last statement); works out the orders' status after both. The first card part
  refused: R1 undone exactly (`undoCancel`) with the old words (Cancel & return credit: new words, the cancel put back:
  N4). A later part refused (W26a): owed on the cancelled booking, never store credit. Unclear: held, the booking
  stays cancelled; reconcile records what went, and what Stripe never got ("not found") ends owed on the cancelled
  booking too (W26b; Wayne, 14 Nov), never store credit.
- **A held claim closed by hand on a cancelled booking (any kind):** its money stays owed on the booking, never store
  credit: reconcile left it because Stripe shows something it can't settle, so the card money may have gone. The close's
  words say to check Stripe and give what didn't arrive as store credit on the customer's page.
- **The club's cancel (W23a, Wayne 13 Nov).** Block Session and Block Day send `clubCancelled: true` with the quote and
  the press of both cancels. The 24-hour rule doesn't apply: Cancel & Refund gives the whole booking back (card or store
  credit), Cancel & return credit gives the credit, a pass session and add-on credits back and refunds ticked paid
  add-ons, at any time before the session starts; once it has started the club's cancel is refused
  (`session_already_started`). Money back still needs Issue refunds, and (W26a; Wayne, 14 Nov; audit S6) so does any
  club cancel inside 24 hours of the session, since the flag comes from the screen (`no_refund_permission`; a
  payment-needed booking, which the rule never covered, is as before; outside 24 hours nothing changes). The claim's `cancel` record and the cancel's own
  audit row carry `clubCancelled: true` (only then). A cancel from the booking page keeps the 24-hour rule.

## Move (step D, W24)

`bookings/move.ts`, through W19's flow pipeline for a dearer move and W21's refund pipeline (claim kind `move`) for a
cheaper one. `POST /api/v1/staff/bookings/:bookingId/move/quote` (a read: the old `priceImpact`, `blocked` with the words
a press would be refused with now, and for a cheaper move `cardRefundAvailable` and `refundParts` for Q37) and `.../move`
(`confirmed: true` with `figures: { amountDue, toCollect }`: Q18, `amountDue` signed, negative a refund, half a penny
either way, a missing figure counting as £0; idempotent; without `confirmed`, the quote). Any active staff member; Issue
refunds for a move that gives money back. Gated before anything is read: a payment as Settle and Add Guest, money back
by `booking_changes`. The staff app's `moveBooking` is a thin call.

- **The price, as the old function worked it out:** public moves seat by seat at the new band (`quote_booking`), paid
  seats settling their difference, a dearer move stopping at the new paid seats less what was paid toward them and the
  part refunds (Q28 and the W05 review's cap); private moves at the new band's tier less those two; a refund never more
  than is left; a legacy booking (no seat prices) keeps its price (N9 left); public to private and promo bookings refused.
- **Q34 (Wayne, 12 Nov):** a membership credit stays only while the new band is credit-eligible for the level and the
  booking's membership covers the new date (active, `cancel_effective_date` not before it); a pass seat only while the
  pass covers the new session (`pass_covers_session`) and its `expiry_date` isn't before it. Otherwise the seat is paid
  its full new price, the booking's credit cleared, and a pass session given back (while the pass is unexpired today).
  **W37a (W37 review S1):** with card money still to come (saved card or reader) a released membership credit stays on
  the booking until C2 (`release_credit_on_finalise`), as the pass session is given back at C2, so the flow's undo
  never takes a credit back. A cheaper Move's put back after a refused first card part (`undoMoveClaim`) takes the
  credit back only while its period still has one free (`takeCreditBack`, under the period's lock: unlimited, or used
  below allocated); otherwise `PutBackBlocked`: the move stands and the card money is owed, as for places and passes.
  Used is never above allocated (`bookings/credit-held-postgres.test.ts`, real Postgres).
- **N1:** the one-booking-a-day check runs before any money moves (quote and press) with New Order's words; should
  another booking race past it, the trigger's refusal gets the same words (`duplicate_day_booking`), never the raw text.
- **One transaction (C1, or R1):** the booking, its customer, both sessions (id order: two moves the other way round
  queue rather than deadlock), the session pass and the gift card locked; the old checks in the old order, with a payment
  still being taken and a refund still being checked first; the new session's places claimed; the old session's given
  back, unless card money is still to come, when the old seat is held until C2 (as the reader always did); store credit
  and gift card (dearer); the booking and seats moved; a released pass session given back (on a flow, at C2).
- **Dearer on the card or reader:** the flow record last (the old move snapshot plus the Worker's marks), then W19's
  saved card (`<pendingId>:charge`) or reader intent (`<pendingId>:reader-intent`); W12's C2 writes the card's order and
  gives back the old places and the pass session; a definite refusal undoes it; no clear answer holds it (Q35). Cash,
  gift card and store credit write no order (Q36: today's way); the gift card's row names the booking.
- **Cheaper:** the refund planned and claimed (`move`: what R1 changed, for the undo). To store credit, R2 runs inside
  R1 (note "Refund of the price difference after a booking move."). To the card, each part once under
  `<claimId>:refund:<orderId>`, then R2. The first part refused: the move put back exactly (`undoMoveClaim`: the booking,
  its seats, both sessions' places, the pass session); a later part refused (W26a): owed on the booking; unclear: held (the booking
  stays moved), reconcile records what went, and what Stripe never got ends as owed (Refund the rest).
- **Its own row:** `booking.move` (old and new session, the signed amount, the parts, method, refund method and where it
  went, the flow record, the credit or pass released): C1's for every move but a cheaper one, whose row R2 writes once
  the money's fate is known (an undone move leaves none).
- **A booking awaiting payment can't be moved (W24a, W24 review S1):** refused on the quote and the press before
  anything is priced (`booking_not_movable`, "Take the payment first, then move the booking."). Its first seat is
  unpaid, so a dearer move charged that seat and Settle then charged it again (£40 for a £20 seat).

## The old payment code out, and step D's "for later" fixes (step D, W25)

Read this first where an earlier section names something W25 removed: those sections are history, this one is now.

**What went.** The staff app's old flow code (the old sweep, the stuck list's own queries, the flow wrappers' old
bodies, `chargeSavedCard`, `createTerminalPaymentIntent`) and the three legacy routes only it called
(`/api/payments/charge-saved-card`, `/api/terminal/create-payment-intent`, `/api/terminal/payment-intent`: moved, byte
for byte, into `testing/legacy-order/routes/`, where the frozen copies still call them for the golden set-ups). Here:
- **No "old" items.** `old_reader_flow`, `old_reader_order`, `old_code`, `OLD_DUE_SQL`, the run's `oldLeftAlone` and the
  stuck list's `madeBy` are gone. A pending order or flow with no mark of the Worker's (none can be made any more) is
  refused by the reader routes as `not_a_reader_order` / `not_a_reader_flow`, left alone by reconcile, and listed for a
  person as `unexpected_state` (W68; `not_started_here` until then: "tell a manager"), never "press Resolve now": Resolve now is this reconcile and nothing
  else.
- **The look-up of old `booking.card_refund_unsure` notes** (W21a, W23) is gone with its `matched` parts: nothing writes
  those notes and live has none.

**Part B.**
- **Money still owed on a cancelled booking** (W23 review later 1): what is owed there lives in `refund_owed_amount`
  alone (`price_paid` stays, as on every cancelled booking). Refund the rest (store credit only, exactly what is owed;
  the card is refused, `cancelled_store_credit_only`) and It already arrived run on it; a part refund is still refused.
- **The undo after a refused first card part** (W22 later 2, W23 later 2, W24 review L1): it takes a session's places
  back only while the session has room, and a pass session only while the pass has one (`PutBackBlocked`). Otherwise
  nothing of the undo is kept: the change stands, and (W25a, W25 review S1) the press finishes the claim there and then
  as a close by hand does: every card part owed on the booking, kept owed on a cancelled booking too (never store
  credit unseen: Stripe's refusal may mean the customer has the money already). The press still answers held
  (`refund_refused_not_put_back`); its words carry Stripe's reason and point to It already arrived / Refund the rest.
  The finished row says `by.how: 'undo_blocked'` with the reason. Reconcile never sees the claim (only if that finish
  itself fails does the claim stay open for it).
- **Every Stripe refusal is held for a person, never store credit unseen (W26a; Wayne, 14 Nov; audit S2, table 34 and
  35):** a refused card part is marked on the claim first (`booking.refund_refused`: the claim, the part, Stripe's
  reason; its own transaction, tried twice). An undo that fails for any other reason (a database fault) ends as a
  blocked one does (`by.how: 'undo_failed'`, its own words). A later part refused ends owed (above). Reconcile reads
  the mark, and also takes a failed or cancelled refund naming the claim in Stripe as a refusal (`findCardPart`:
  `refused`, where the press got no clear answer): a claim the press couldn't finish ends with what never went owed
  on the booking, live or cancelled (`refused` on the finished row).
- **Money owed on a cancelled booking is always left for staff (W26b; Wayne, 14 Nov; W26a's unsure 1):** R2
  (`finishClaimInTransaction`) never gives card money that didn't go as store credit, whatever the booking's status and
  however the claim ends: the press (a later part with no time left to send), reconcile's "not found", a refusal, a
  close by hand. It is owed on the booking (`refund_owed_amount`; a cancelled booking's `price_paid` stays), for
  Refund the rest (store credit only on a cancelled booking) or It already arrived. Only the plan's own store credit
  (what the cards can't take) is given. This closes what W26a left: Stripe refusing with an error (no refund object)
  while the database can write nothing at all, the mark included, which reconcile reads as "not found" and used to
  give as store credit on a cancelled booking. The not-sent warning on a cancel says Refund the rest goes to store
  credit there (`laterCardRefundNotSentMessage(amount, cancelled)`).
- **The club's Cancel & return credit with paid guests** (W23a): from Block Session / Block Day it refunds the guests'
  money (the booking's price paid) through the same claim, to the method chosen, with `confirmed.refund`; Issue refunds.
  From the booking page it is still "Remove paid guests first".
- **The manual close** (W21 review L4, L5): reconcile looks at every card part before leaving a claim for a person and
  keeps what it found on its left row (`parts`); `held_claim` records the parts that went and puts only the others
  owed, naming each. A `held_flow` closed while its saved-card payment was still processing has that payment watched
  (`reader_payment.payment_watched`): each run reads it (and cancels it when Stripe allows); if it lands it is recorded
  as `reader_payment.charge_without_record`, which the automatic refund gives back.
- **Smaller:** an Add Guest flow's undo clears `guests_over_18_confirmed_at` when its own tick set it
  (`over_18_confirmed_here`); a Move press with both a payment method and a refund method is refused
  (`payment_and_refund`); a held move's undo that meets the customer's other booking says so plainly (`undo_blocked`,
  `FlowUndoBlocked`); Q18 confirms a cheaper move's amount, not its card / store credit split (the rule is card first,
  the rest to store credit, and the answer says what went where: left as it is, for the spec).

## The step D audit fixes (W26a)

- **Stripe refusals** (S2, table 34 and 35): see "Every Stripe refusal is held for a person" above.
- **The switch on Cancel & return credit** (S3) and **the club's cancel inside 24 hours needs Issue refunds** (S6):
  in the Cancel section above.
- **Add Guest and Settle refuse a booking with an open Worker refund claim** (A1): `refund_open` with W21's words, in
  Add Guest's checks (the first call and the press, under the booking's lock in C1) and Settle's C1, as Move and the
  removals: an undo after a refused refund puts places and prices back as R1 found them.
- **The paid line** (S5, Q37): the figures route also sends `paidWords` ("Paid £15.00 by card and £5.00 by gift card /
  store credit."), `paidLineWords` over the figures' parts: the money on the booking now, so money already refunded
  or still owed isn't in it. The booking detail shows it.
- **Screens** (S1, S4): a customer's Booking History row opens the booking by id; the calendar's cards list cancelled
  bookings under the Cancelled filter; Part refund, Refund the rest / It already arrived, Add Guest and Take Payment
  reload the booking on close after no answer or a throw (source tests in `server/staff-app-helpers.test.ts`).

## Step E foundations: the shared refund core, claims on orders and event bookings, money owed on an order (W27)

Step E (staff app `briefs/E-plan.md`) moves order refunds and event cancellations onto step D's refund pipeline, one
slice at a time (W28 to W35). W27 laid the ground. **Nothing is switched, no route exists yet and no booking behaviour
changed:** step D's suite, replay and planted bugs pass as before.

- `refunds/pipeline.ts`: the parts of the pipeline that don't care what is refunded, lifted out of
  `bookings/refunds.ts` with every statement and its timing the same: a claim's read and write on `audit_log`, the
  open-claim look, the due list, one card part's key (`<claimId>:refund:<orderId>`), request and send, the refusal
  mark and its read, the Stripe look-up (never a send) and the held answer. A claim is on a **subject**
  (`BOOKING_CLAIMS`, `ORDER_CLAIMS`, `EVENT_BOOKING_CLAIMS`): one set of three actions each (`<subject>.refund_claimed`,
  `…refund_finished`, `…refund_refused`; lead call L2). `bookings/refunds.ts` keeps everything about a booking (the
  R1s, R2, the undo, money owed on a booking) under the same exported names, and calls the core for a booking.
- `refunds/claims.ts`: an order's and an event booking's claim, with the same details and keys as a booking's. Two
  rules are kept where the claim is written: **one card part at most**, on the claim's own order (an event booking is
  always paid by one order), and **an open claim holds its subject** (`refund_open`). An order and its event booking
  share one card payment and one "money owed", so an open claim on either holds both, and so does an open booking
  claim with a card part on that order's payment. **What makes the look hold (W27a):** both writers take the order's
  row lock themselves (FOR UPDATE; the event booking's on its `details.orderId`) before they look, so order and event
  booking claims queue even if a caller forgot `lockForRefund`. A booking's claim is seen **only once it is
  committed, and one way** (lead's call (a), 14 Nov): step D's booking refunds never lock the order row and never look
  for an order's claim, and step D's lock order is unchanged. Money still can't go twice: the two claims are never for
  the same line, each card part has its own key, and Stripe never refunds more than the payment took; the worst case
  is a card part refused for going over what is left, which ends as the refusal's words or as money owed.
  `refunds/claim-writers.test.ts` (a text search) keeps every other app file from passing `ORDER_CLAIMS` or
  `EVENT_BOOKING_CLAIMS` to `writeClaimRow`, which would skip the writers' rules.
- `refunds/locks.ts` (`lockForRefund`): one statement, in LOCK_ORDER: the order (FOR UPDATE, as T2, the undo and the
  close by hand take it), its customer, then the session passes, memberships and product variants the refunded lines
  sold, the event, **the event booking (after its event: LOCK_ORDER's new `event_booking`)**, the gift cards. The
  caller reads the ids, locks, then reads again under the lock.
- `orders/money-owed.ts`: `orders.refund_owed_amount` (migration 023; Wayne's Q39): raise, lower (never below £0; any
  amount up to what is owed), read. An event booking's money owed is its order's (`moneyOwedOnEventBooking`): the
  failed card refund was on that order's payment and Refund the rest goes back to it, so one figure serves both.
  (W86c2, migration 038: its own now, `event_bookings.refund_owed_amount`, settled from the order with the order's.)
- `refunds/refund-switch.ts`: `ORDER_SWITCH` gains `order_refunds` and `event_cancels` (lead call L3), both off unless
  the secret names them; off answers `REFUND_PATH_OFF` (501) before anything is read. A cancel with no refund needs
  no kind. The value live runs today turns neither on.
- `refunds/failure-messages.ts` and `events/failure-messages.ts`: every reason `refundOrder`, the event cancellations
  and their dialogs answer with, and its words, word for word (held to the frozen old code by the tests beside them).
  Not moved: the warnings for half-finished states and the "settle on the next press" words, which have no state left
  to describe once a refund is one claim.
- `contracts/refunds.ts`, `contracts/events.ts`: the routes' inputs and outputs (E-plan 4.8), loose where the old
  function answered for itself, with `confirmed` for Q18. `REFUND_PATH_OFF` joins the error codes.
- `supabase/migrations/023_orders_refund_owed_and_cash_refunds.sql`: **written, not applied.** The saved test schema
  already has it (testing/README.md).

## Order refunds on the Worker (W28)

`refundOrder` is the Worker's now: `POST /api/v1/staff/orders/:orderId/refunds`, with
`GET …/refund-figures`, `POST …/refunds/owed` (Refund the rest) and `POST …/refunds/owed-arrived` (It already
arrived). The rule is `orders/refund-lines.ts`, on W27's pieces. Gated by `order_refunds` (the figures and It already
arrived, which move no money, are not). W29 adds the membership line and the payment date change charge (below); W28
and W29 are released together.

- **R1 (one transaction, no Stripe):** `lockForRefund` (the order, its customer, the passes, variants and gift cards
  the lines need), `refund_open` while any claim holds the order, the old checks in the old order with the old words,
  E2 (only an order that is `paid` or `partially_refunded`), E5 (a pass is used when a booking that names it holds its
  seat: not cancelled, or cancelled with the session not returned; W28a: or while a Move off its seat still waits for
  its payment, when no booking names the pass and its session hasn't come back; never the pass type's sessions today), the amount
  staff confirmed (Q18; **no `confirmed`, nothing moves**), the plan, the lines' reversals (gift card voided, pass
  emptied, stock back with its `stock_adjustments` row), the lines stamped, the claim. With no card part R1 also gives
  the store credit (or records the cash) and finishes.
- **The plan:** card capped at the order's card money left (`loadOrderCardPortion`), the rest to store credit; or
  cash (Wayne's Q42) capped at the cash paid on the order less cash already handed back (`orderCashLeft`), the rest to
  store credit; or all store credit. One card part at most, keyed `<claimId>:refund:<orderId>`.
- **The card part:** sent once after R1 commits. Went: R2 (the card money on its lines, the store credit, the order's
  status, `order.refund`, `order.refund_finished`). Refused: marked (`order.refund_refused`), then R1 undone in one
  transaction (run once more after a deadlock, W29a: it writes a refunded membership's credit bookings after locking
  the customer) and the old words answered; never store credit instead. If the undo can't run (a restocked item sold
  since: `OrderPutBackBlocked`) or fails, the refund stands and the card money is **owed on the order**
  (`orders.refund_owed_amount`) with Stripe's reason. No clear answer: held; reconcile lists the payment's refunds by
  `metadata.claim_id` and runs R2 (found) or leaves the money owed (not found). Never sent again by anyone.
- **Money owed on an order (Q39):** Refund the rest gives exactly what is owed (card as a new claim, store credit, or
  cash within the cap, never split). It already arrived takes any amount up to what is owed (the W26 audit's row 31;
  a booking's does too now), with a reason, and moves no money.
- **Reconcile, the stuck list, the manual close** take order claims (`ORDER_CLAIMS_DUE_SQL`, `reconcileOrderClaim`,
  `closeHeldOrderClaim`): the same rules as a booking's claim, with the money left on the order.
- **Words (W27 review L4):** an order held by a *booking's* card part answers "A refund on this order's card payment
  is still being checked…".
- **The claim writers** (`refunds/claims.ts`) now throw for an order with no row, and allow cash beside store credit
  (Q42), never beside a card part.
- `orders/lock-statements.test.ts` reads `lockForOrder`'s and `lockForBooking`'s statements as W27's test reads
  `lockForRefund`'s: each lateral must name the one before it.

## The membership line and the payment date change charge (W29)

In `orders/refund-lines.ts`, with the subscription's cancel in `orders/refund-subscription.ts`. Wayne's Q40 and Q41
(14 Nov); bugs E3, E4, E10.

- **The line (R1):** the membership is marked cancelled with no add-on credits and no end date, as the old function
  wrote it. `membership_instance_not_found` keeps its words. The undo puts the row back exactly as it was (its status,
  credits and end date are on the claim's line).
- **Q41, a used membership still refunds, and says so:** the figures carry `membership.creditSessionsTaken` and
  `membership.futureCreditBookings` on the line, for the dialog to show before the press. R1 flags the future credit
  bookings as payment needed **in the same transaction**, through the database's own
  `flag_uncovered_credit_bookings` (covered through yesterday: a refund in full covers nothing from now on). The old
  code left that to Stripe's webhook, and a membership with no subscription was never flagged. The claim keeps the
  flagged ids; the undo confirms those that are still as R1 left them.
- **Q40, each line goes back to the card payment that took it:** a saved-card membership order with a remainder
  charge has two card payments. `loadOrderCardPortion` now answers `membershipPayment` for it (the first invoice's
  PaymentIntent from `orders.reader_payment`, what it took, what has gone back) and no longer counts the membership
  line's card money against the remainder. A Card refund of the membership line is a refund of that payment, made on
  its own (`membership_refund_alone` when chosen with other lines: a claim has one card part). The other lines go
  back to the order's own payment as before. An order placed by the old createOrder (before 11 Nov 2026) never
  recorded the membership's payment: Card is refused for its membership line (`membership_payment_not_recorded`),
  never taken from the other payment (E3). Every other membership order has one card payment (the first invoice's,
  which the order names, or the reader's tap) and refunds as any line. A reader order is known by its record
  (`orders.reader_payment`), not only by `payment_method`: one part-paid by gift card is written `split`, and its whole
  tap is still its card money (W29a, W29 review S1). Refund the rest follows the same rule (`owedPayment`).
- **The subscription is cancelled last (E10):** only once the claim has finished with its refund standing. R2 records
  each refunded membership's subscription as left in the same transaction as the money
  (`order.subscription_left`, `found: 'refund'`); the press (or reconcile after its own R2) then cancels it, checked,
  and writes the `cancelled` row. A cancel refused or unclear stays left: the answer carries a warning, the stuck list
  shows it (Mark sorted closes it by hand), and every reconcile run cancels again (`retryRefundCancel`), which is
  harmless twice. **No refund is ever sent by that retry.** A card refund Stripe refuses is undone and never cancels
  anything; a claim held for reconcile cancels nothing until reconcile's R2. W13's put-back retry
  (`retryLeftSubscription`, which also refunds a first invoice) never takes a `found: 'refund'` row.
- **The payment date change charge** is a membership line that sold no membership (its order has a row in
  `membership_payment_date_changes`): a plain line, with no cancel and no membership change; the new date stays.

## Event places on the Worker (W30)

In `events/cancel-places.ts`, with the booking as the attendee list shows it in `events/attendee-list.ts`. Routes:
`POST /api/v1/staff/event-bookings/:id/cancel/quote` (a read, never gated) and `POST …/cancel`. They replace the staff
app's `getEventCancellationQuote` and `cancelEventPlaces` (and `shared/eventCancellation.ts` for a place cancel). The
whole-event cancel is W31; W30 and W31 are released together. Wayne's Q39, Q42 and Q43 (14 Nov); bugs E8, E9, E12, E13.

- **Who may:** any money back (card, store credit, cash) needs Issue refunds, checked in the route; No refund is open
  to every active staff member, as before. Someone with no staff record, or inactive, is refused by `defineRoute`
  whatever they choose (E12: the old function cancelled the place for them, with nobody's name on it).
- **The switch:** `event_cancels` gates a cancel with money back only (`eventCancelPathOff`). No refund needs no kind.
- **R1 (one transaction, no Stripe):** `lockForRefund` (the booking's order, its customer, the event, the event
  booking; with no order line, the event then the booking); `refund_open` while any claim holds the order, **for
  every cancel on the booking, No refund too, and for the quote** (an open claim's undo puts its places back); the
  database's own `event_cancellation_quote` under the lock, with the old refusals and words; the reason rule; the
  refund staff confirmed (Q18: `confirmed.refund`, half a penny, £0 for No refund; without it nothing is cancelled:
  E9); the plan; the places stamped with what they were worth (each must still be not cancelled and not checked in,
  in the same statement: `changed_by_someone_else` otherwise), the booking's places lowered (cancelled at none), the
  event's places released; the claim (`event_booking.refund_claimed`), **only when money goes back**. With no card
  part R1 also gives the store credit (or records the cash) and finishes.
- **Q43:** the database function answers `before_cutoff: false` for an event with no cut-off. The rule reads that as
  "the cut-off is the event's start": before it, refund freely; after it, a reason is needed and the refund is
  recorded as after the cut-off. The database function is unchanged.
- **The plan:** Card is capped at the order's card money left (`loadOrderCardPortion`: the order's own payment, also
  for an event bought with a membership on a saved card), the rest to store credit; no card payment, all store
  credit, as before. Cash (Q42) is capped at the cash paid on the order less cash already handed back
  (`orderCashLeft`), the rest to store credit, with who handed it over on the claim; `no_cash_left` with none.
- **A card part (E13: nothing is sent before the cancel and its claim are saved):** sent once under
  `<claimId>:refund:<orderId>`, then R2 (`finishEventClaimInTransaction`): what was given back on the places (shared
  by unit price, the remainder on the last), the card money on the event line, the store credit, the order's status,
  `event_booking.cancel_places` and `event_booking.refund_finished`. Refused: marked, then R1 undone (the places
  booked again), with the old words; never store credit instead. **If the released places have been sold** (the event
  has no room) or the undo fails, the cancel stands and the card money is owed on the order with Stripe's reason.
  No clear answer: held, the places stay cancelled; reconcile settles it and never sends a refund.
- **The event line** is stamped refunded once the booking is fully cancelled and a refund was made on any of its
  places (`card` when card money went back on it or is owed for it, `cash` when cash was handed back, else `credit`).
- **Money owed (Q39)** is the order's (`orders.refund_owed_amount`): the attendee list shows it on the booking and
  opens the order's own Refund the rest and It already arrived. Refund the rest's card money for an event booking is
  recorded on its event line, not the order's oldest line (W28 review L2, `owedCardLines`), also when another line of
  the order has already been refunded to the card: the stamped lines' own shortfalls come first, and what is left
  over goes on the event line with owed money (W30a, W30 review S2). The words after a refused card refund that
  can't be put back say the card refund didn't go back and name the plan's store credit, which R2 gives all the same
  (W30a, review S1; the order refund's words too). A place's own figures
  record what its cancel gave; they aren't changed by what is done about owed money later on the order.
- **Reconcile, the stuck list, the manual close** take event booking claims (`reconcileEventClaim`,
  `EVENT_CLAIMS_SQL`, `closeHeldEventClaim`): found, R2; not found or refused, owed on the order; the stuck list shows
  them with the event booking and its event, so the `refund_open` words that send staff to the Orders page are true.
- **Check-in stays the staff app's until step G** and takes none of these locks. R1's guard refuses a place checked in
  at the same moment, and the staff app's check-in refuses a cancelled place (its own guard in the same statement).
- **`wholeEvent`** is W31's (next section): honoured only once the event is cancelled in the database.

## The whole event on the Worker (W31)

`events/cancel-event.ts`, with `wholeEvent` on the place cancel (`events/cancel-places.ts`). Replaces the staff app's
`cancelEvent` and `getEventCancellationOverview`. Lead call L5; bugs E6 and E7; Wayne's Q42 for a whole event; W30
review L1 and L2. Released with W30.

| Route | Does | Gate |
|---|---|---|
| `POST events/:id/cancel` | The event off sale and cancelled, who and why. Answers the bookings still to cancel | Issue refunds, then `event_cancels` |
| `GET events/:id/cancel/overview` | The dialog's list: each booking still to cancel, its figure, any problem, any money owed | any active staff; not switched |
| `POST event-bookings/:id/cancel` with `wholeEvent` | One booking of a cancelled event, cancelled in full | Issue refunds and `event_cancels`, whatever is sent |

- **The event's cancel is one transaction under the event's row lock** (`FOR NO KEY UPDATE`, the lock New Order
  takes before it claims places: `orders/locks.ts`). Refused if the event has ended (unless it is already cancelled:
  that is the retry), or if any booking is `pending` (a payment in progress). It moves no money. An order either
  commits first, and is seen (a pending one refuses the cancel; a confirmed one is listed), or waits and is refused
  `event_cancelled` (bug E7; `cancel-event-postgres.test.ts`, both ways round).
- **It is safe to run again** and takes no idempotency key: on an event already cancelled it keeps the first reason
  and person, writes no second `event.cancel` row, and answers the bookings as they now stand.
- **The screen then presses each booking** (bug E6: the old function did them all in one Retool call): the place
  cancel with `wholeEvent: true`, the one choice of Card or Store credit, the overview's `value` as
  `confirmed.refund` (Q18), its own key and its own claim. Retry is the same again for the bookings still confirmed.
- **`wholeEvent` is honoured only when the event is cancelled in the database**, read under the event's lock in R1;
  on a live event it is refused (`event_not_cancelled`), so no screen can use it to skip the cut-off. With it: every
  place the booking has left (`attendeeIds` are not read), no cut-off rule and no `refund_after_cutoff`, Card or
  Store credit only (Q42: a cash booking goes to store credit; staff who want cash cancel that booking from the
  attendee list first), and the event's own reason when none is sent.
- **The undo and a cancelled event (W30 review L1).** R1 records on the claim whether the event was already
  cancelled (`cancel.eventCancelled`). After a refused card refund, the undo never puts places back, or the booking
  back to confirmed, on an event cancelled *since* R1: the cancel stands and the card money is owed on the order
  (`EventPlacesPutBackBlocked`, `why: 'event_cancelled'`), as when the places were resold. A cancel made when the
  event was already cancelled (the whole-event run's own press) is put back as before, so the booking is still to
  cancel, the overview lists it and Retry presses it again.
- **Audit:** `event.cancel` on the event, once; each booking's claim and `event_booking.cancel_places` row carry
  `wholeEvent: true`.

## The refund watch and the compensation fixes (W32)

`server/rules/refunds/refund-watch.ts` (the record) and `refund-watch-settle.ts` (reconcile's side). Lead call L7
(15 Nov): the watch runs in reconcile, not from a webhook, and ends after 30 days. W13 review L2, W21 review L3 and the
W26 audit's row 11; W13a review L1 (R6, R7); W25 review L3 (audit row 30); W31 review S2.

- **What is kept.** Every finished claim (`booking.` / `order.` / `event_booking.refund_finished`) keeps each card
  refund's id and status (`refunds`), from the press (Stripe's answer), reconcile or a close by hand (Stripe's list).
  A refund that wasn't `succeeded` when it was recorded gets one `refund.watch` row (`watching`, entity
  `refund_watch`, the Stripe refund's id) in the same transaction as the finished row. The part's PaymentIntent is the
  claim's own: a membership's first invoice (W29), the order's for an event booking (W30).
- **What reconcile does**, each run, last of all, for every watch with no end: lists the refunds on the payment and
  finds this one by its id. **It never sends a refund.**
  - `succeeded`: the watch ends. Nothing else changes.
  - `failed` or `canceled`: in one transaction under the subject's own locks, the card money is taken off the lines R2
    recorded it on and put back as owed where R2 puts a part that never went: on the booking (with `price_paid` on a
    live one; `refund_owed_amount` alone on a cancel's claim or a cancelled booking), or on the order (Q39; an event
    booking's is the order that paid for it, and its places keep only what the plan's store credit and cash gave).
    Never store credit by the system. A `<subject>.refund_failed_later` row is written on the subject.
  - still going after `WATCH_DAYS` (30): the watch ends `expired`, for a person. Nothing is changed.
  - Stripe didn't answer, or the key is the other mode's: read again next run.
  - Twice, or two runs at once: the end rows are written under an advisory lock on the refund's id (after the
    subject's row locks), so the money goes back once.
- **Compensation refunds (step C).** `refundOnce` answers the refund's status, and `compensateOrder`,
  `putBackSubscription` and `retryLeftSubscription` have a pending one watched (`on: 'compensation'`), once however
  often the same refund is seen. A watch that can't be written holds the compensation (or leaves the put-back's row
  `left`), so the next run records it. A failure can't be owed anywhere (the order was undone, or isn't a refunded
  order), so it ends as a line for a person. W12's late refunds keep their own watch (`order.reconcile` refund rows).
- **The stuck list** has one more field, `watched`: watches that ended `failed` or `expired`, each with words that say
  what to do, until a person marks it sorted (the manual close's `refund_watch`, Issue refunds, nothing moves). The
  other fields are unchanged, so the staff app published before W32 reads the list as before.
- **A compensation puts the customer's Stripe balance back (R6, R7).** `MadeSubscription.balanceApplied` is what the
  first invoice did to the balance (`ending_balance - starting_balance`); `putBalanceBack` reverses it with a customer
  balance transaction under `<orderId>:balance`. The customer's balance transactions are listed first and one naming
  the key in its metadata counts as done, because Stripe forgets a key after a day. With no change to the balance no
  Stripe call is made.
- **A watched payment's automatic refund is keyed by its PaymentIntent** (`<paymentIntentId>:refund-watched`), so two
  payments watched on one flow never share a key (audit row 30).
- **Words (W31 review S2):** the booking sentence after a refused, not-put-back card refund names the add-ons' store
  credit with the seat's.

## Every card refund is watched (W32a)

Lead calls 1 and 2 on W32's report and the W32 review's S1 to S5, L2 and L4 (15 Nov). Released with W32, the staff app
first. No migration.

- **Every card refund Stripe accepts is watched for `WATCH_DAYS` (50), whatever its first status.** Stripe can answer a
  refund `succeeded` and fail it afterwards (its "refund fails" test card, 4000 0000 0000 5126), and can fail a pending
  one on day 45. `succeeded` no longer ends a watch before its days are up. A claim's refund, a compensation's and (S3)
  a late payment's automatic refund all get the row; only one already `failed` or `canceled` has nothing to watch.
- **Which watches a run reads** is decided by `WATCHES_DUE_SQL`: one still going every run; one that reads `succeeded`
  once it hasn't been read for `WATCH_READ_HOURS` (24); one past its days at once. The one read longest ago comes first
  and the list stops at the run's item limit, so a run's budget is never spent on the same few. Staff's run (Resolve
  now) passes 0 hours: it reads the oldest-read ones whatever their last read, inside its 10 items.
- **"Last read"** is the newest `refund.watch` row with state `checked` (the status seen, and why the watch goes on),
  written by every read that ends nothing. It is found on `audit_log_entity_idx (entity_type, entity_id)`.
- **At the end of its days** a watch that reads `succeeded` ends quietly (`succeeded`); any other ends `expired`, with
  a line. Past its days with Stripe not readable, a watch that last read `succeeded` is read again next run (no
  answer) or ended quietly (the other Stripe mode); one still going ends `expired`.
- **Counting (S2).** A read that ends nothing for a person is not an item of the run, and is in neither `refunds` nor
  `left`. `refundsWaiting` is how many watched refunds are still on their way at Stripe; Resolve now says "N refunds
  waiting on Stripe". Only a failure or a watch that ran out is left for a person. A refund still pending no longer
  counts as left either.
- **W12's late refunds (S3).** `settleLateRefund` writes the watch (`watchLateRefund`: `on: 'compensation'`,
  `step: 'late-refund'`, `late`: the entity) in the transaction that records the refund's id, and
  `LATE_REFUNDS_DUE_SQL` and the stuck list's refunds leave a payment whose refund is watched to the watch. One refund
  is watched once (a compensation's refund the late path meets under the same key keeps its one watch) and listed once.
- **A late refund keeps its key (S4):** `refundKey` uses the key on the payment's `started` row and works one out only
  for a first send.
- **`charge_already_refunded` in a compensation (L2):** the refund the step made is found by `metadata.refund_key` in
  the payment's refunds and watched; none with the key means it was refunded by hand.
- **Not built (review L1, for H):** listing a payment's refunds by key before a compensation's send. It adds a Stripe
  call to every compensation refund, which changes the Stripe calls the order replay compares with its recordings.

## The website's cancels (W33)

Four customer routes, built before the website exists (E-plan 4.11, lead call L9; Wayne's Q44, 15 Nov), all under
`/api/v1/customer/`, the customer from their own sign-in:

| Route | What it is |
|---|---|
| `POST bookings/:bookingId/cancel/quote` | What cancelling their session booking gives, or why it can't be done now |
| `POST bookings/:bookingId/cancel` | The whole booking cancelled; everything paid to store credit; the credit back |
| `POST event-bookings/:eventBookingId/cancel/quote` | The same for places on their event booking |
| `POST event-bookings/:eventBookingId/cancel` | Chosen places, or the whole booking, to store credit |

They are step D's and E's own rules on a customer channel, not copies: `bookings/cancel.ts` (`cancelForCustomer`,
`quoteCancelForCustomer`) and `events/cancel-places.ts` (`cancelEventPlacesForCustomer`,
`quoteEventPlacesCancelForCustomer`) run the same R1 the staff routes run. What the channel changes:

- **Their own booking only.** Anyone else's is refused exactly as one that doesn't exist (`NOT_FOUND`), checked on
  the read with no lock and again under the lock.
- **Always store credit.** The method is fixed, so the plan never has a card part, no Stripe client is made, and R1
  finishes its own claim: one transaction, nothing held, nothing for reconcile. The session R1 throws if a card part
  is ever planned on this channel, the event R1 if a card or cash part is (a session's plan to store credit can hold
  no cash part).
- **Sessions:** the whole booking, with every add-on line still on it. Which cancel it is comes from the booking
  (`customerKindOf`): a credit, pass or payment-needed booking is Cancel & return credit, anything else Cancel &
  Refund. Paid guests on a credit booking go to store credit with the cancel (staff are told to remove them first,
  except on the club's own cancel). The 24-hour rule as from the booking page. Refused as well: a cancelled, finished
  or still-pending booking, and one with card refund money still owed on it (Q39: staff settle that; Cancel & Refund
  would give it as store credit).
- **W33a (the W33 review; Wayne, 15 Nov):**
  - A private booking is cancellable online like any other, 24 hours or more before: Cancel & Refund to store credit
    (the whole tier price and every paid add-on), and the whole session is freed.
  - A payment-needed booking is exempt from the 24-hour rule only when nothing comes back: with money on it (a paid
    guest, a paid add-on) it is refused inside 24 hours, and once the session has started a customer is refused
    whatever the booking (`customerTooLate`, the `within_24_hours` words).
  - A pass booking that holds money not recognised as its paid guests' (an older booking whose seats have no price or
    pay-by) would go through Cancel & Refund and lose its pass session: refused (`pass_session_not_returned`), and
    staff handle it. A membership credit booking in that state is left, since its credit comes back by itself.
- **Events:** before the cut-off only (Q43; staff can refund later with a reason, a customer can't give one), and
  never on a cancelled event (the club's whole-event cancel gives that money back).
- **No Issue refunds, no club cancel, no reason.** The amount confirmed is required (Q18).
- **The rows are the customer's.** `actor_type` is `customer` on the claim, its finish and the cancel's own row;
  `removed_by`, `cancelled_by` and the store credit row's `staff_id` are null; the claim's details and the cancel's
  row carry `channel: 'customer'`. `ClaimActor`, `staffIdOf` and `claimRowsActor` in `refunds/pipeline.ts` hold this.
  The staff claim statements are left word for word (`pipeline.test.ts` pins them); a customer's claim has its own.

`server/rules/customer/` holds what is the channel's alone: `cancels.ts` shapes the answers and turns every refusal
into the customer's words (`cancel-words.ts`: a reason with no words of its own gets the fallback, so no staff
sentence reaches the website), and `cancel-switch.ts` is the switch: all four routes answer `REFUND_PATH_OFF` (before any booking is read)
unless ORDER_SWITCH names `customer_cancels`, and a cancel that gives money back also needs the kind staff need for it
(`booking_changes`, `event_cancels`).

Migration 024 goes with this slice: `event_cancellation_quote` answers `before_cutoff` by Q43 itself (an event with
no cut-off uses its start; a null start counts as before), and `quotePlaces` reads it as it is. It must be applied
before this code is live. `testing/migration-024.test.ts` holds the file to the saved schema.

## Refund claims with no finish

The staff app claims a refund's money before it moves. Each claim writes `booking.refund_claimed` to
`audit_log` in its own statement, and `booking.refund_finished` once the money's fate is on the
booking. A claim with no finish is a function that died with money on its way: the booking shows the
refund, and the customer may not have had it. Nothing on the booking says so, so run this:

```sql
SELECT c.at, c.entity_id AS booking_id, c.details->>'kind' AS kind, c.details->>'amount' AS amount,
       c.details->>'method' AS method, c.details->>'pricePaidBefore' AS price_paid_before
FROM audit_log c
WHERE c.action = 'booking.refund_claimed'
  AND c.at < now() - interval '5 minutes'
  AND NOT EXISTS (
    SELECT 1 FROM audit_log f
    WHERE f.action = 'booking.refund_finished' AND f.details->>'claimId' = c.id::text
  )
ORDER BY c.at;
```

The five minutes leaves out claims still running. Check each one in Stripe and in the customer's
balance. W21: a Worker claim (`details->>'worker' = 'true'`) is reconcile's, and the stuck list shows it; this query is
for the old screens' claims (Move's) until W24.

## Card refunds held with no clear answer

Since W05j, a card refund from `refundOrder` or an event cancellation that gets no clear answer is
held: `card_refund_held` in `audit_log`, with the PaymentIntent, amount, Stripe key and lines. The next
press on that order or event booking sends it again with the same key before anything else, and marks
the row `settled` (`given` or `refused`). A held row nobody has pressed again on is money that may or
may not have gone:

```sql
SELECT h.at, h.entity_type, h.entity_id, h.details->>'amount' AS amount,
       h.details->>'paymentIntentId' AS payment_intent, h.details->>'key' AS stripe_key
FROM audit_log h
WHERE h.action = 'card_refund_held' AND h.details->>'settled' IS NULL
ORDER BY h.at;
```

Stripe keeps a key for at least 24 hours, and may forget it after that, when a resend could be a
second refund. So since W05k a held refund older than 23 hours is never sent again: the next press
looks for it on the payment by its key (the Worker writes the key on every refund's metadata,
`refund_key`, and `GET /api/v1/staff/payments/refunds` lists them). Found means it went; not found
means it never did, and counts as a refusal. Booking card refunds with no clear answer are kept the
same way (`booking.card_refund_unsure`), so Refund the rest a day later looks rather than resends.
(W34: this was the staff app's old refund code. It and that route are gone from the app; the route's frozen copy is in
`testing/legacy-order/routes/`, for the replay only. The Worker's refund pipeline looks by key itself.)

Store credit given on a refund carries `[ref <uuid>]` at the end of its note, so after a database
error the staff app can look for it (`shared/storeCreditRefund.ts`).

Each saved-card charge for Move, Add Guest and Settle writes `booking.card_charge_started` with its
key just before charging, so a press after a death can tell its own order from another action's.
Since W05k the flow's final statement writes `booking.card_charge_finished` (the key, the
PaymentIntent, and whose parts it counted), and a press that gave its parts back after a lost answer
writes `booking.card_charge_parts_returned`. Two presses on one booking share one key, so these
rows are what keep a losing press from refunding the winner's payment (`shared/bookingCardCharge.ts`
in the staff app).

Since W05l a press of Move, Add Guest or Settle with no card charge (cash, gift card, store credit,
credits, the reader, or nothing to pay) writes `booking.press_finished` in its final statement, with
a new id for that press and the ids the statement wrote. A press whose statement threw looks for it
first: found means the write landed and its answer was lost, so nothing is undone and the press
carries on; not found means nothing was written. If the look fails too, nothing is put back and staff
are told to check the booking (`shared/pressFinished.ts` in the staff app). The same statements also
write a gift card part to `gift_card_redemptions` (this booking, no order), as Add Guest's does; on
the reader that row is written at finalise.

## Card charges with nothing to show for them

A saved-card charge for Move, Add Guest or Settle whose order is there, with no finished row for its
payment and the order not refunded, is money taken with nothing added: a function that died after
the charge (and nobody pressed again), or after retiring the key and before refunding it. Nothing on
the booking says so, so run this:

**What this query does not show (W05 review 3, finding 2; fixed when Move, Add Guest and Settle move to the Worker at
step D):** it lists the card money only. A dead press's store credit, gift card, place and add-on credits are not
listed, and a press that died with no order (a declined card, or the Worker wrote none) is not listed at all. When a
row appears, check the customer's store credit, gift card balance and the session's places by hand as well.

```sql
SELECT s.at, s.entity_id AS booking_id, s.details->>'flow' AS flow, s.details->>'amount' AS amount,
       o.id AS order_id, o.stripe_payment_intent_id AS payment_intent
FROM audit_log s
JOIN bookings b ON b.id::text = s.entity_id
JOIN orders o ON o.customer_id = b.customer_id
             AND o.order_total = (s.details->>'amount')::numeric
             AND o.created_at >= s.at
             AND o.stripe_payment_intent_id IS NOT NULL
             AND o.payment_method IS NULL
             AND o.payment_status <> 'refunded'
WHERE s.action = 'booking.card_charge_started'
  AND s.at < now() - interval '5 minutes'
  AND (
    EXISTS (SELECT 1 FROM order_line_items oli WHERE oli.order_id = o.id AND oli.booking_id = b.id AND oli.item_type = 'booking')
    OR NOT EXISTS (SELECT 1 FROM order_line_items oli WHERE oli.order_id = o.id)
  )
  AND NOT EXISTS (
    SELECT 1 FROM audit_log f
    WHERE f.action = 'booking.card_charge_finished' AND f.entity_id = s.entity_id
      AND f.details->>'paymentIntentId' = o.stripe_payment_intent_id
  )
ORDER BY s.at;
```

The five minutes leaves out presses still running. For each, check the booking and the payment in
Stripe: either finish what the press was doing by hand, or refund the payment. The step C
reconciler replaces this.

## Replace card (W42, W42a, W42b)

`POST /api/v1/staff/customers/:customerId/saved-card` (F-plan 4.7; Q19; Wayne's Q45; W11 F4 / FB17; lead call L11),
behind its own switch kind `card_moves` (`memberships/membership-switch.ts`, `cardMovePathOff`). On:
`customers/saved-card.ts`, `replaceCustomerCard`. **Off (W68, H5; the W45 audit's row 50): refused**
(`MEMBERSHIP_PATH_OFF`, "This is switched off in the booking system. Tell a manager."), with nothing read or saved; an
order's T2 still finishes the order (its money is taken) but saves no card and leaves no step: `order.paid` says
`cardSaved: false`, a `customer.card_not_saved` row says `card_moves_off`, and staff see "The card couldn't be saved for
future charges.". Until W68, off saved the card the old way (W11's `saveCustomerCard`, gone).

- **The tap is read** as before (`stripe/saved-card.ts`, which now also answers the intent's Stripe customer), and a
  card that can't be charged later is refused in the old words.
- **K1**, one transaction under the customer's lock, then each of their memberships' locks in id order (LOCK_ORDER:
  customer, then membership): F4 / FB17 first (refused, `other_customer`, with nothing written, unless the intent's
  Stripe customer is this customer's); the card on the customer; `customer.card_saved` (with the card it replaced and
  the subscriptions to move); one card step (`memberships/left.ts`, kind `payment_method`) per live membership
  (`active` or `past_due`, with a subscription). An open card step on the same subscription is closed as `replaced`.
- **Then Stripe**, none of it money (`customers/card-steps.ts`, `sendCardSteps`): each subscription's
  `default_payment_method`, and only that field, under the step's key. Went: the step is done. Refused or unclear: the
  step stays left, is listed on the Orders page, is sent again by reconcile past the press's window, and is checked 20
  minutes after it closes (W40 to W40d's machinery, unchanged). A refusal reconcile itself gets is for a person. Then,
  last (W42a, W42 review L4), the Stripe customer's invoice default (once, recorded as `customer.invoice_default`; not
  listed and not sent again on its own, because every live subscription gets a card of its own and nothing else is
  charged from the default: see `saved-card.ts`'s header).
- **The card is never put back**, whatever Stripe says about a membership. A second replace is never refused for a
  step still being sent: the newest card wins. W42a (W42 review S2): the first press may still be at Stripe then, so
  the second's step is left with W40b's `stale_send` mark (`left.ts`, `leaveStepReplacing`'s `markStaleSends`); its
  press's ending leaves the wish again instead of closing it, it stays listed, and the first run past the window sends
  the newest card if the older one landed over it. A press also sends nothing for a step that has been replaced by
  the time it comes to send it. The check after closing is still the net under both.
- **One rule, the order's T2 included (W42a; W42 review S1; W42 report, Noticed 1).** With `card_moves` on, an order's
  T2 (`orders/finalise-order.ts`) that writes a membership, or saves a card on the reader, takes the customer's lock
  before it writes anything of theirs (LOCK_ORDER: order, then customer, then memberships) and, after its writes,
  leaves a card step for every live membership against the customer's saved card as it is then
  (`card-steps.ts`, `followSavedCard`). The caller sends them after the commit, as the press does (the saved card's
  press, the reader's finalise, reconcile). K1 holds the same lock, so a replace and an order take turns: either K1
  finds the new membership, or T2 reads the new card. A step whose subscription already shows the card is settled by
  one read. T2 asks the switch from the Worker's environment; the scheduled run passes its own
  (`ReconcileOptions.orderSwitch`), since its env is not copied into `process.env`.
- **W42b (W42a review S1): every T2 of a run hears the run's switch.** A run settles ORDER_SWITCH once when it starts
  (`reconcile.ts`, `runSwitch`: the scheduled run's own, or the request's environment for staff's Resolve now) and
  reaches T2 only through three helpers (`runT2`, `runReaderCancel`, `runReaderFinalise`), each given the switch by
  its type. The usual reader path (`reconcileReaderOrder`, through the reader's cancel) had been left without it.
- **W42b (W42a review S2): an older tap never takes the place of a newer card.** With `card_moves` on, T2 saves the
  card its tap left only when no `customer.card_saved` row for the customer is later than the tap (the charge's
  `created`, `ResolvedCard.tappedAt`), asked under the customer's lock. Otherwise the customer's card stays, a
  `customer.card_not_saved` row (`reason: newer_card_on_file`) says why, `order.paid` says `cardSaved: false`, and
  the rule moves every membership (a reader membership order's new one, made on the tapped card, included) to the
  customer's card as it is.
- **W42b (W42a review L3, L4; W42a report, Noticed 1).** The invoice default is not sent when the customer's saved
  card, read again just before, is no longer the action's card (recorded with outcome `replaced`). The open steps
  are read once per action, not once per membership. And a T2 that writes a membership takes the customer's lock
  first whatever the kind, so T2 and the payment date change (customer, then membership) lock in the same order.
- **The answer** is the customer's five fields plus `membershipsMoved` and `membershipsToMove`. The staff app's wrapper names them `moved` and `toMove`, and answers a refusal as data.
- **W40d Noticed 2** (the legacy cancel routes' guard counted `cancel_at` steps only): the guard was removed at W44.
- **Who writes a subscription's card:** a step, and `subscriptionRequest` when a subscription is made
  (`orders/membership.ts`). `customers/saved-card.test.ts` holds the list.
- **Parity:** `testing/replay/saved-card-replay.test.ts` runs each press with the kind off and on and allows only the
  named differences in `saved-card-differences.ts` (Q19, FB17). W42a: `order-replay.test.ts` runs the three W11
  scenarios that save a card on the reader again with the kind on (`W42A_CARD_MOVES_DIFFERENCES`).
- **Races on real Postgres:** `customers/card-steps-postgres.test.ts` (a membership order and a replace, both ways
  round, each held until Postgres reports the other waiting on the customer's row; and free-running rounds). W42b:
  with the kind off, a membership order's T2 shown waiting on a customer's row another transaction holds.

## The lapse sweep (W43)

F-plan 1.9 and 4.8; Wayne's Q48 (15 Nov); N8, bugs FB18 and FB19. `bookings/lapse-sweep.ts`, and the system channel
of `bookings/cancel.ts` (`lapseBooking`, `lapsePlanOf`).

- **What it replaces.** The database's hourly job (`run_membership_maintenance`) called
  `lapse_sweep_expired_bookings`: every payment-needed booking past its deadline with `price_paid = 0` set cancelled
  (`membership_lapsed`) and its places released. No audit row, nothing of what a cancel does, and a booking with
  money on it was never lapsed (it held its places for ever).
- **Where it runs.** On the Worker's five-minute schedule, before reconcile (`server/scheduled.ts`), behind its own
  switch kind `lapse_sweep`. The run hands it the switch from the handler's `env` (never `process.env`). **Off pauses
  lapsing (W68, H5): it reads nothing and cancels nothing, no other sweep runs, and every booking past its deadline keeps
  its places and goes with the first run once the kind is on again. Fix forward.** No route runs it.
- **One booking, one transaction.** Each due booking (oldest deadline first, capped at 50 a run; `more` says some
  wait for the next) goes through the cancel's R1 on the system channel: the booking's locks in LOCK_ORDER, checked
  again under them (still payment needed, the deadline passed, the same cancel the read saw), the cancel with the
  old sweep's reason (`membership_lapsed`), its places released, every add-on line still on it removed. No Stripe client is made.
- **Money on it (Q48).** 24 hours or more before the session: everything paid (paid guests, paid add-ons) to store
  credit, through the same claim as the customer's online cancel, finished in the same transaction; add-on credits
  back while the membership is active. Inside 24 hours, or once the session has started: cancelled with nothing
  back. That money is kept: the cancelled booking keeps its price paid, the paid add-on lines are removed with
  nothing back, and `booking.lapsed` records both. **No refund button gives it afterwards** (Part refund refuses
  every cancelled booking, Remove add-on a removed line): goodwill on a lapsed booking is Adjust store credit
  (Wayne, 18 Nov; W43a, the W43 review's S3). Never a card part: R1 throws if one is planned.
- **Card refund money owed on it (Q39; W43a, review S1).** Never turned into store credit by the system and never
  cleared by a lapse: `refund_owed_amount` stays as it is on the cancelled booking, for staff (Refund the rest, store
  credit only there, or It already arrived). 24 hours or more before, the rest still goes back: the price paid
  **less what is owed**, and every paid add-on (a £20 guest with £5 owed: £15 to store credit, £5 still owed, £20 in
  all once staff give the £5). Inside 24 hours nothing goes back and what is owed stays owed.
- **Whose rows.** The system's: `actor_type` system, no id; `removed_by` and the store credit row's staff are null.
  The claim, the cancel's record and its own row carry `channel: 'system'` and the lapse's record (`back`, `kept`,
  `paymentDueBy`); `booking.lapsed` is written with every lapse: `pricePaid`, `refundOwed` (left owed, part of the
  price paid), `addonsKept` (W43a, review S2: paid add-on lines removed with nothing back, price × quantity; never
  part of the price paid), `storeCreditRefunded`, `placesReleased`. Money a lapse kept: `back` false and
  `pricePaid - refundOwed + addonsKept > 0`. The system's claim is `refunds/pipeline.ts`'s third writer (`SystemActor`, `writeSystemClaimSql`),
  taken only by a booking's cancel.
- **What it leaves, for the next run.** A payment still being taken on the booking (`reader_payment_open`,
  `card_payment_open`: Settle), a refund still being checked (`refund_open`), a booking whose cancel, "does money
  come back" or add-on lines changed between the read and the lock (`booking_changed`; any other change, such as a
  guest removed, is not left: it lapses from what is under the lock, W43a review L1). One no longer due under its lock (settled, or cancelled by staff or another run) is `not_lapsed`. A fault on one booking is counted as `failed` and never stops the others; a
  fault in the sweep itself is logged and never stops reconcile.
- **The log.** `lapse_sweep.run` when the run found anything (the counts, and each booking not lapsed with why);
  `lapse_sweep.failed`.
- **Migrations 028 and 034.** 028 (applied 18 Nov) took the database's sweep out of the hourly job and kept the
  function; 034 (W68) drops it, which ends 028's Down: **never run it after 034** (the hourly job would call the dropped
  function and fail). **Runbook: `lapse_sweep` off pauses lapsing; fix forward.** There is no rollback to the database's sweep.
- **Parity:** `testing/replay/lapse-replay.test.ts` runs W36's four recordings of the database's sweep through the
  Worker's on the same seed: nothing paid and a deadline not passed match exactly (the sweep's audit rows apart,
  held to `lapseRowProblems`); FB18 and FB19 have one pinned, named difference each (`lapse-differences.ts`), and
  every pinned path must differ.
- **Races on real Postgres:** `bookings/lapse-sweep-postgres.test.ts` (against Settle, Remove Guest, a staff cancel
  and a second run, each held until Postgres reports both waiting on the booking; the cap).

## First in line 1: the webhook, the membership check, the lapse reason, line stamping (W46)

G-plan 2.1 and 5; lead call L8. Worker only, with no switch kind and no migration.

- **The webhook** (`app/api/stripe/webhook/dispatch.ts`, `idempotency.ts`).
  - `invoice.paid` reads the subscription, as the other two events do since W45a. Only one Stripe shows as `active`
    or `trialing` records the payment, and the next payment date is the period's end as Stripe has it, never the
    invoice's. A date change's £0 invoice handled after the first full payment failed is ignored
    (`subscription_not_paid_up`, with the status): the member stays past due.
  - Stripe answering that it has no such subscription (`resource_missing`) is ignored with the reason
    (`subscription_missing`), not an error. Any other failed read is still an error, so Stripe sends the event again.
  - L8: after each write to a live membership the subscription is read again, and what it then shows is written if
    it is something else (`writeAndConfirm`), up to two more writes; after that the event is an error. So every
    write is followed by a read that agrees with it. A read after the write that fails is an error too.
  - The folder's client is typed (`RpcClient`, `WebhookEventsClient`); the route names the real client as that.
- **The check after a step closes** (`memberships/left.ts`).
  - It also sets the membership's own last day against the one Stripe's subscription gives (the webhook's sum). A
    difference leaves the newest wish again as a refused step carrying both days (`row_differs`,
    `step_check_row_differs`): listed with its own words and Mark sorted, never sent, and the row is not changed.
  - A sorted wish's `checked` row is written with its `sorted` row.
  - A wish a run could not leave again (`step_not_left_again`) is on the stuck list until a run settles it.
- **Reconcile** (`orders/reconcile.ts`).
  - Steps and checks are taken by when they were last tried: a run that could not get to every one due writes one
    `reconcile.steps_tried` row, and the next runs take the others first. A run that gets to everything writes none.
  - On staff's run the steps go before the checks.
  - A membership with no Stripe subscription whose last day has passed is marked cancelled
    (`memberships/no-subscription.ts`): the day kept, its credit bookings after that day flagged as the database
    flags them when Stripe ends a subscription, one `membership.ended_without_subscription` row. Only `active` ones.
- **The lapse sweep** (`bookings/lapse-sweep.ts`) starts no booking after 30 seconds; the rest go with the next run.
- **The lapse reason** (`bookings/lapse-facts.ts`): the booking's refund-figures read carries `lapse` (when, the
  deadline, given back, kept and why, owed then, and the line of words), only for a booking that lapsed: any other
  booking's answer is exactly as it was.
- **Line stamping** (`bookings/refunds.ts`, `stampWhenOwedSettled`): when Refund the rest or It already arrived
  leaves nothing owed on a cancelled booking, its booking lines are stamped if all of their seat money is then back,
  Refund the rest also stamps the add-on lines whose refund was part of what was owed, and the orders' status is
  worked out again. Money a lapse kept is never stamped as refunded.

## A failed renewal flags the period it did not pay for (W46a, migration 030)

No Worker code: a migration file and its tests. 030 is written and **not applied** by W46a; the lead applies it.

- **What it mends.** The credit allocation gives every active member their new period at the start of its first day,
  before Stripe has taken the payment for it. The database's `membership_mark_payment_failed` and
  `membership_mark_cancelled_by_stripe` took "covered through" from the newest credit period's end, so a failed
  renewal flagged no credit booking, and Stripe ending the subscription wrote the unpaid month's end as the last day.
- **030** adds five lines to each function: when the membership's `next_renewal_date` is today or earlier (London),
  the member is covered through the day before it. Otherwise the old sum, untouched. It never flags less than before.
- **The tests put 030 in themselves** (`testing/migration-030.ts`: the two functions before and after, word for
  word, and `asOwner`), so they read the same before and after the saved schema is refreshed:
  `testing/migration-030.test.ts` (the file, on real Postgres) and `memberships/covered-through.test.ts` (the edges on
  the replay's clock: the allocation first, a retry that succeeds, Stripe ending the subscription, a payment date
  change, a yearly membership, the renewal day, the lapse sweep).
- **The credit period given for the unpaid month is left as it is.** A past-due or ended membership can't spend it
  (the credit read and the booking write both need `active`), and it becomes the paid period if a retry goes through.
- **Not mended** (held by a test): an `invoice.paid` handled late in the hour Stripe holds a renewal's invoice as a
  draft writes next month's date, and a failure after that still uses the old sum.

## The webhook records a payment only for the newest invoice; a live "no such subscription" is an error (W46b)

The W46 review's blocker (B1) and should-fix (S1), both in `app/api/stripe/webhook/dispatch.ts`. No migration, no
switch kind, no contract. This section corrects two lines above: W46's "Stripe answering that it has no such
subscription is ignored" (test mode only, now) and W46a's "Not mended" (mended here).

- **What Stripe shows at a renewal.** The period moves on at once. The new invoice is held as a draft for about an
  hour before the charge is tried, and in that hour the subscription reads `active` with the draft as its
  `latest_invoice`. W46's `invoice.paid` went by the status alone, so an older `invoice.paid` handled in that hour
  (one Stripe is sending again after a failed delivery: a date change's £0 invoice, say) wrote next month's date.
  030 goes by that date, so the renewal's failure an hour later flagged nothing.
- **B1.** `invoice.paid` records a payment only when the subscription's `latest_invoice` (an id; no expand) is the
  event's own invoice. Otherwise it is ignored with `not_latest_invoice` and nothing is written.
  - The same holds for the read after the write (L8), for both invoice events: `paymentWrite` takes the event's
    invoice id and asks for `membership_mark_paid` only while that invoice is the newest. A payment whose second read
    lands in the next renewal's draft hour writes nothing more, and a failure's second read records a payment only
    for the invoice that failed (a retry that goes through leaves it the newest).
  - An older invoice paid while a newer one exists (a hand change in Stripe) is ignored: the newer invoice's own
    events set the state.
  - `invoice.payment_failed` does not look at the newest invoice before its write: a subscription behind on its
    payment is marked past due whichever invoice the event is for.
- **S1.** "No such subscription" (`resource_missing`) is ignored only when the event's own `livemode` is `false`.
  For a live event it is an error: answered 500, left as `error`, sent again by Stripe for three days. A live event
  is signed for a subscription Stripe has, so that answer means the key in use is the wrong one (the test key still
  in place at go-live); ignored, each payment and failed payment in those hours was dropped for good. The same on the
  read after the write.
- **The fake Stripe** (`server/stripe/fake.ts`): `setSubscription(..., { latestInvoice })`, `latestInvoice(id)`, and
  `startRenewal(id, periodEnd?)`, the draft hour (active, the period moved on, a new draft the newest invoice).
  Expanding a later invoice is not modelled and throws.
- **Tests.** Every invoice event the tests make says which invoice it is for (`testing/webhook.ts`: `invoiceEvent`
  takes `id`; events are test mode, `asLive` gives the live one). The review's proofs A and B turned round, the £0
  invoice on time, a paid retry, a payment between the failure's read and its write, an older invoice, and the L8
  read in the draft hour: `memberships/latest-invoice.test.ts`, with 030 put in as W46a's tests do. The 404 tests run
  in both modes (`dispatch.test.ts`, `idempotency.test.ts`, `memberships/webhook-live-state.test.ts`).

## First in line 2: money still to refund, Resolve now, the banner, watched payments, It already arrived (W47)

G-plan 4.7 and section 2's rows placed in W47. No migration and no switch kind. The saved schema was refreshed for
migration 030 first (the lead's catalogue answer: ten lines in two functions, nothing else).

- **`GET /api/v1/staff/money-owed`** (`refunds/money-owed-list.ts`, `contracts/money-owed.ts`): every order and
  every booking with `refund_owed_amount` above £0, whatever its status, each once. An event booking has no money owed
  of its own (it is its order's), so it is shown beside its order. Each line has the customer, the amount, when it
  became owed (the first record that raised it since money was last taken off: a claim finished `owed`, or a refund
  that failed later; null when no record says) and where Refund the rest runs, in words. Below, for information, the
  money a lapse kept in the last 90 days, from `booking.lapsed` (`bookings/lapse-facts.ts`, `lapseFacts`, the same sum
  the booking detail shows), with a note that names Adjust store credit as the goodwill route (Wayne, 18 Nov). A
  read: nothing is written. Any active staff member.
- **The stuck list** (`orders/stuck-list.ts`) gains two optional fields, as `paymentDates` was added:
  - `watchedPayments` (`orders/payment-watch.ts`; W25 review L1, L2): a card payment still at the bank when its booking
    change was undone by hand. While it is watched it is a line with nothing to do, and reconcile's read of it is no
    item of the run: counted in `paymentsWatched`, never in `left` (it was "1 left for a person" on every Resolve
    now, with nothing listed). After `PAYMENT_WATCH_DAYS` (30) with Stripe still giving no clear answer, the watch
    ends `expired`, once: a line for a person, closed with the manual close's new kind `payment_watch` (Mark sorted;
    nothing moves).
  - `webhook` (W46 review L2): one line when Stripe's notices (`stripe_webhook_events`) have been in error, or never
    finished, for over an hour, or a live one was ignored because Stripe had no such subscription. Only notices
    received in the last 30 days (Stripe can't send an older one again, so it could never clear). The row of an
    ignored "no such subscription" now says which mode the event was (`detail.livemode`); none is written for a live
    event today (W46b makes that an error). `not_latest_invoice` rows are not counted. Words in
    `memberships/failure-messages.ts` (`WEBHOOK_NOTICE_WORDS`): what the notices are for, that it is a set-up fault
    and not a member's doing, and who to call. If the table can't be read, the line says so and the rest of the list
    still answers.
- **A payment date change's line** (`memberships/payment-date.ts`, `memberships/failure-messages.ts`): a payment
  that is neither paid nor "took nothing" is left as `payment_processing` (the bank is still working on it: wait) or
  `payment_needs_action` (waiting on the customer: it ends only when the payment is cancelled in Stripe), each with
  its own words. Neither has a Close: one is offered once Stripe says how the payment ended and the automatic check
  has left the change for a person. A change whose refund Stripe refused reads `refund_refused` (with its Close)
  from the press's own mark, before reconcile's first run; it said "waiting" for up to 5 minutes.
- **Refund the rest's figures** (`orders/refund-lines.ts`): the order's refund figures carry `owedCard` while money
  is owed: the payment Refund the rest would use (`order`, or `membership` on a saved-card membership order with two
  payments) and what it can take. It is `owedPayment`'s own answer, so the screen's split is the press's. An event
  line with money owed now counts as the order's own payment's (the W35 audit's row 19): it went to the membership's
  payment when the membership's line was short.
- **It already arrived can record the card money on the lines** (the W35 audit's row 6; Wayne, 19 Nov). Staff say
  where they saw the money (`arrivedOn` on both routes). `card` (the refund is in Stripe): what arrived is recorded
  where Refund the rest to the card would record it, with no money moving and nothing sent to Stripe. On an order:
  `owedPayment` and `owedCardLines`, capped at what the payment can still take. On a booking (`bookings/refunds.ts`,
  `stampArrivedCard`): on a cancelled booking, the removed add-on lines whose card refund is part of what is owed
  first, then the booking's lines as `planRefund` plans a card refund. The action's row then says so, how much was
  recorded and on which lines (`arrivedOn`, `card`, `lines`); what the cards can't account for is on no line.
  `other`, or no choice (a staff app from before W47): nothing on the lines and the row exactly as before W47. Money
  found on the customer's store credit balance is already in the store credit rows, and recorded as card money too it
  would be counted twice (the replay's `owed-arrived-*` scenarios are that case, and are unchanged).
  `SEAT_MONEY_SETTLED_SQL` no longer adds the whole of each `booking.refund_owed_arrived` row (W46): only the part a
  row says is on no line (`amount` less `card`), so nothing is counted twice. When It already arrived settles what
  was owed on a cancelled booking it stamps the add-on lines, as Refund the rest does.
- **The staff app** (W47): `getMoneyOwed` (thin), the "Money still to refund" section on the Orders page with Refund
  the rest on each line, a count on Overview, Resolve now always on the Orders page, the banner's count by kind, the
  line for Stripe's notices, watched payments, the lapse reason on the booking detail, the card or another-way choice
  in both It already arrived windows, and "The card refund didn't go through" decided from the press's own `held`. `getOrders` counts an order with money owed as needing action.

## The W47 review's fixes: the event line's owed money, watched payments, three sets of words (W47a)

The W47 review (19 Nov) found no blocker and two things to fix before release. No migration, no switch kind.

- **An event line counts as owed only while its booking's money is still owed** (review S1; `orders/refund-lines.ts`,
  `EVENT_LINE_OWED_SQL`, read by `owedPayment` and `owedCardLines`). Until W47a the flag was true for ever once the
  event booking had a claim that ended owed or a refund that failed later. W47 had made it choose the payment too, so
  on a saved-card membership order whose event place's owed money had long been given, a later owed membership refund
  went to store credit instead of the membership's own payment. Now the line counts only while one of these is later
  than the last time nothing was owed on the order (its newest Refund the rest, which takes all that is owed off
  first, or its newest It already arrived that left nothing owed):
  - a claim of its booking that ended owed, or a refund of its booking that failed later; or
  - a Refund the rest that put card money on the line and didn't stand (refused and put back, never found, or failed
    later): the same money is owed again, by the order's own row this time, and it is still the event line's.
  An It already arrived for part of what is owed clears nothing: the rest is still that line's. The money-owed list's
  `owedSince` (`refunds/money-owed-list.ts`) is a different question (since when, not whose) and is unchanged.
- **A watched payment's watch ends only when Stripe can't find the payment with the key in use** (review S2;
  `orders/reconcile.ts` `checkWatchedPayment`, `orders/payment-watch.ts`). `settleIntent`'s `unclear`
  (`orders/reader-order.ts`) now says which kind it is (`cause`): `not_found` (the other Stripe mode, or a record that
  never said its mode), `no_answer` (the read failed), or `moving` (Stripe read it and it hasn't ended). Only
  `not_found` past `PAYMENT_WATCH_DAYS` (30) ends the watch `expired`. A payment Stripe reads as `processing` or
  `requires_…` stays watched for as long as it takes, and is refunded automatically if it then goes through; a read
  with no answer ends nothing. W47 ended the watch on any unclear read, so a payment still `processing` at 30 days
  was never read again. The expired line now says the one thing it can mean, in its own words.
- **Mark sorted reads the payment first** (review S2, the second guard; `orders/close-stuck.ts` `closePaymentWatch`,
  the close route). One read, nothing sent. Refused while Stripe shows the payment hasn't ended
  (`payment_still_moving`, with its status), and when the read got no answer (`payment_not_read`). Allowed when Stripe
  shows it ended, or still can't find it. The close's row keeps what Stripe showed (`stripeStatus`). It is the one
  close that makes a Stripe client, and only for this kind.
- **Words.** It already arrived "on the card" that could record less than arrived says so (review L2): both answers
  carry `arrivedOnCard: { recorded, other }` and a `warning` in words (`refunds/failure-messages.ts`,
  `arrivedCardShortWords`), and both staff app windows show it. `payment_needs_action` reads "waiting for a step
  Stripe needs (usually the customer's bank approval)" (L7). The staff app's quiet banner line reads "No card payments
  or membership changes need attention." (L8). `stuck-list.ts`'s comment on the Stripe notices line now says a wrong
  API key leaves notices in error, and a wrong signing secret writes no row at all, so the line can't see it (L4).

## Mark sorted never sorts a payment Stripe can see (W47b)

W47a's report noticed two things with one root (its "Noticed" 1 and 2), and the lead called them for now (19 Nov):
money kept with nothing recorded is never "for later". No migration, no switch kind, no contract field.

- **Until W47b.** A watch that ran out (`expired`: Stripe couldn't find the payment with the key in use for 30 days)
  was never read again by the automatic check, even once the key was put right. Mark sorted then read the payment,
  refused while it was still moving, and sorted it when Stripe showed `succeeded` or `canceled`, without checking a
  payment that went through had been refunded. Example: the wrong key for 30 days, the key put right, the bank
  completes Mo's £5, staff press Mark sorted without refunding: sorted, £5 kept for a change that was undone.
- **Now** (`orders/close-stuck.ts` `closePaymentWatch`; `orders/payment-watch.ts`). When Mark sorted's one read finds
  the payment at all (`succeeded`, `canceled`, `processing`, a `requires_…` state), it is not sorted: a
  `reader_payment.payment_watched` row with `state: 'handed_back'` is written, naming the `expired` rows it ends
  (`ends`, by id), who pressed, why, and what Stripe showed (`stripeStatus`). From then on the watch is due again in
  `WATCHED_PAYMENTS_DUE_SQL` and reads as `watching` on the stuck list, and `checkWatchedPayment`
  (`orders/reconcile.ts`, unchanged code) reads it every run as before it ran out: gone through, recorded
  (`landed`, `charge_without_record`) and refunded by the automatic refund on the run after, once, under its own key
  (`<paymentIntentId>:refund-watched`); nothing taken, the watch ends; still at the bank, watched for as long as it
  takes; not found again, `expired` again (it is past its days) and a line for a person again.
- **The answer** is `closed: true` with `reason: 'handed_back'` and its own words (`CLOSE_WORDS.payment_handed_back`):
  the line for a person is gone, so the screen shows the words and reads the list again. No `order.close` row is
  written (nothing was closed). A second press is refused as for any watched payment (`payment_still_watched`).
- **Only "still not found" sorts it**, as before, with `stripeStatus: 'not_found'` on the close's row. A read with no
  answer is still refused (`payment_not_read`). `payment_still_moving` and its words are gone: nothing answers it.
- **Refunded by hand first.** The expired line tells staff to refund in Stripe by hand, so a handed-back payment may
  already be refunded. The automatic refund's send is then refused by Stripe (`charge_already_refunded`), which
  `settleLateRefund` has recorded as done since W12 (`confirmed`, `alreadyRefunded`): one refund in Stripe, nothing
  owed, nothing listed, no retry. Part refunded by hand: the automatic refund names no amount, so Stripe gives back
  what is left (as the fake models it; tested).
- **Why by id, not by time.** An `expired` row stops counting only when a hand-back names it. Rows written in one
  moment can't be ordered by `at`, two runs at once can each write an `expired` row (the hand-back names both), and
  an expiry after the hand-back must count again.
- The staff app's Mark sorted dialog for a watched payment says both things the press can do.

## "Try the payment again now": a past-due member's failed renewal, charged from the desk (W47r)

`memberships/retry-payment.ts` (Wayne, 18 Nov 2026; the W47 review's point 10, all five points). When a renewal
fails, the member's credit bookings in the unpaid month are flagged payment needed and lapse at 72 hours (migration
030, Q48). Replacing the card at the desk (W42) takes no payment, so they still lapse unless one of Stripe's own
retries lands in time. Example: Mo's £40 fails at 14:00 on the 10th; he replaces his card at 16:00; his 18:00 booking
on the 11th still lapses. This pays the subscription's open invoice there and then. No migration, no new table.

- **The routes.** `GET /api/v1/staff/memberships/:id/retry-payment/quote` (what the window shows; read only; any
  active staff member) and `POST /api/v1/staff/memberships/:id/retry-payment` (the press; body `confirmed:
  { invoiceId, amount, paymentMethodId }` (W47r-a: the card too); press key required; Issue refunds, checked by the rule). Both ask the kind
  **`payment_retries`** (`memberships/membership-switch.ts`): off, they answer MEMBERSHIP_PATH_OFF with the existing
  "switched off" words before anything is read. No other kind turns it on, and it turns nothing else on. Reconcile
  never asks.
- **Refusals before anything is sent** (each ends "Nothing was charged."; the words are `PAYMENT_RETRY_REFUSALS`):
  - the row: not `past_due`; its last day passed; no subscription; no saved card. Stripe is not read for these;
  - Stripe read now (review point 2), the subscription and then its newest invoice: can't be read or found; another
    customer's; `canceled` (Stripe leaves a cancelled subscription's invoices open, and paying one charges a member
    whose membership has ended); a cancel date already reached; neither behind (`past_due`, `unpaid`) nor paid up;
    the invoice not `open`, not in pounds, or with nothing left to pay;
  - the card (review point 1): the subscription's default card in Stripe is not the customer's saved card as the
    Worker has it, or ANY card step of the customer's is open: being sent, held past its window, or refused by
    Stripe and left for a person (`openSteps`). The words say to finish the card replace first;
  - taking turns (W40): a payment date change pending on the membership; a step open on its subscription; another
    retry open on the membership (review point 3);
  - what the window showed (Q18's rule): the invoice is no longer the subscription's newest, or the amount differs
    by more than half a penny (TOTAL_CHANGED, with the amount now). W47r-a (the W47r review's S3): or the customer's
    saved card under the lock is no longer the card the window named (`card_changed`). The quote carries the card's
    `paymentMethodId` for this. A press with no invoice, amount or card in `confirmed` is refused
    (`amount_not_confirmed`).
- **The record first, then one send.** P1 is one transaction under the customer's lock and then the membership's:
  the row and every database check again, then a `membership.payment_retried` row with `state: 'started'` naming the
  membership, the subscription, the invoice, the amount and the card. Then ONE `invoices.pay` with `payment_method`
  (the card on the record) and the key `<retryId>:pay`. Nothing else in the code sends for a record: not the press a
  second time (W41's charge allows itself one repeat; this does not), not reconcile. A repeat of the key after
  Stripe has dropped it (24 hours) would be a new attempt, so the one-send rule is the guard, not the key (review
  point 5). Stripe itself never takes an invoice's amount twice: a paid invoice refuses a pay.
- **The answer.**
  - **Paid** (Stripe answers the invoice `paid`; or it refuses the pay and the invoice then reads `paid`, because one
    of its own retries got there first; or the answer was lost and the invoice reads `paid`): the route runs the
    webhook's own `invoice.paid` steps for that invoice (`app/api/stripe/webhook/dispatch.ts`, `recordInvoicePaid`:
    the subscription read now, `membership_mark_paid` only when it is paid up and the invoice is its newest, read
    again after the write), on the Worker's own connection (`membershipRpc`; since W66a the webhook's `membershipFunctions`). The flagged bookings go back to
    confirmed at once; the event, when it arrives, changes nothing. The answer says what changed. A write that finds
    nothing to do (Stripe has started a newer invoice, say) still ends the record `paid`, and the words say why the
    membership was not changed.
  - **Already paid before the press** (Stripe shows the subscription paid up and its newest invoice paid, and the
    membership here hasn't caught up): nothing is sent and no record is opened; the same write is run, and one
    `paid` row says who pressed (`sent: false`). That row is a **lone `paid` row**: it has a `retryId` of its own
    and no `started` row before it, so a count of `started` rows against endings finds one ending more for each
    such press (the W47r review's L6).
  - **Declined** (Stripe answered no, and nothing of the invoice is still going): the record ends `declined`. Nothing
    is written to the membership; the words say Stripe's own retries carry on and the bookings keep their deadline.
  - **No clear answer** (a 500, a timeout, no time left to read; or the invoice's PaymentIntent is `processing`,
    `requires_action` or in any state that can still take money): HELD. PAYMENT_UNCONFIRMED, with the record's id. A
    new press is refused while it is open. After a timeout only "the invoice reads paid" is believed; "still open"
    is not "not taken" while the send may still land.
  - **Paid in Stripe and the write here failed:** held as `paid_not_recorded`; reconcile makes the write.
  - **Not sent** (no time left, or Stripe turned the key away before the endpoint ran): the record ends `not_sent`.
- **Reconcile** (`orders/reconcile.ts` `reconcilePaymentRetry`, `settlePaymentRetry`), for a record still open (see
  W47r-a below for when a run takes it up): it reads the invoice with its payments, then each payment's
  PaymentIntent, and nothing else.
  Paid: the same write, and the record ends `paid` (`finalised`). Not paid with every payment ended and nothing taken
  (`requires_payment_method`, `canceled`, or no payment): the record ends `not_taken` (`undone`), and the payment can
  be tried again. A payment still at the bank or waiting on the customer: left (`payment_processing`,
  `payment_needs_action`) for as long as it takes. Stripe not readable: left (`unclear`); "no such invoice" is
  `other_mode` when the key isn't of the record's own mode, else `invoice_missing`. It never sends, cancels or refunds.
- **The stuck list** (`orders/stuck-list.ts`): `paymentRetries`, a field of its own and optional in the contract, with
  what each is waiting on (`PAYMENT_RETRY_STUCK_WORDS`). **There is no manual close and no time limit** (review point
  3; W47a S2's lesson): only what Stripe shows ends a retry. The one exception is W47r-a's `paid_after_end`, below.
- **W47r-a (the W47r review's S1 to S4; before the kind goes on).**
  - **S1: money taken after the subscription ended is held for a person, never closed as paid.** Stripe can end a
    subscription in the second between the press reading it and the one send (its own dunning, or a manager), and a
    cancelled subscription's open invoice can still be paid. Example: Mo's press reads `past_due`; Stripe cancels;
    £40 is taken on the Visa ending 4444; the paid write rightly marks nothing. Until W47r-a the record ended `paid`
    and nothing was listed. Now, whenever the invoice reads paid and the write finds the subscription `canceled` or
    `incomplete_expired`, the row here cancelled (`ignored_cancelled`) or no membership with the subscription
    (`found: false`) (`paidAfterEnd`), the record stays **open**, with a `held` row whose reason is
    `paid_after_end`: at the press (PAYMENT_UNCONFIRMED, "£40.00 was taken on the card ending 4444 after this
    membership's subscription had ended. Refund it in Stripe (tell a manager), then press Mark refunded on the Orders
    page.") and in reconcile (left `paid_after_end`; the run writes the `held` row once if the press didn't). The
    stuck list shows it at once with those words and one close, **Mark refunded** (close kind
    `retry_paid_after_end`, Issue refunds, `markRetryRefunded`): it reads the invoice's payments and their refunds in
    Stripe first (reads only), refuses unless every payment that went through is refunded in full by refunds that
    have `succeeded` (one still `pending` is not money back yet), and then ends the record `refunded`, with an
    `order.close` row against `payment_retry`. Nothing in the Worker sends a refund for it. A write that left the
    membership alone for any other reason (a newer invoice, Stripe still showing `past_due`) is not money to give
    back, and ends the record `paid` as before.
  - **S2: a paid retry is recorded fast, and its booking doesn't lapse in the gap.** (a) A run takes an open record
    as soon as it has a `held` row (the press writes that last, so it has finished); the 15-minute window is only for
    a record with no `held` row. The stuck list shows the same records the run reads. Inside the window a run records
    a payment it finds paid, and **never ends a record as not taken** (left `waiting`): a send that got no clear
    answer may still land, and "nothing taken" a minute later proves nothing. (b) The lapse sweep leaves (`left`,
    `payment_retry_held`) a credit booking whose membership has an open record younger than an hour
    (`memberships/retry-record.ts`, `PAYMENT_RETRY_HOLDS_LAPSE_MINUTES`: the hour the banner's line for Stripe's
    notices uses), checked in the lapse's own transaction under the booking's locks (`bookings/cancel.ts`). Older
    than that the booking lapses as before: a retry waiting on the customer for ever must not keep unpaid bookings
    for ever. Example: Mo pays at 13:55, the write's read gets a 500, his booking's deadline is 14:00; the 14:00 run's
    sweep leaves the booking and its reconcile records the payment, so the booking is confirmed.
  - **S4 and L1: words.** "Authentication needed" no longer offers paying online (there is nowhere to); Stripe's
    plain "Your card was declined" is not said twice; a subscription still `past_due` straight after its invoice is
    paid says Stripe's notice will bring the membership up to date; the held `payment_needs_action` line says that
    when Stripe has ended the subscription a manager voids the invoice, and the run then ends it as not taken.
- **W47r-b (W47r-a "Noticed" 1, 2 and 5; the lead's call, 19 Nov): an invoice paid after its subscription ended is
  always listed for a refund.** This part is not behind the kind: the webhook's half is live as soon as the Worker is.
  - **The gap.** Stripe leaves a cancelled subscription's open invoice payable. Its own retry can land, or the
    customer can approve the payment with their bank, after the subscription has ended. `invoice.paid` then finds the
    subscription ended and (W46) rightly marks nothing, and until W47r-b nothing was listed: the money was kept. The
    retry's "already paid before the press" path had the same gap. Example: Mo's subscription is cancelled at
    16:00:00; his bank approval goes through at 16:00:05 and £40 is taken.
  - **The rule, in the one place both paths share** (`app/api/stripe/webhook/dispatch.ts`, `recordInvoicePaid`): the
    subscription reads `canceled` or `incomplete_expired`; the invoice is then read (one more read, on this path
    only) and must be `paid` with money taken (`amount_paid` above nothing); and it was paid **at or after** the
    moment the subscription ended: `status_transitions.paid_at` >= the subscription's `ended_at` (`canceled_at` only
    when Stripe gives no `ended_at`: for a scheduled cancel `canceled_at` is the day it was asked for, not the end).
    Stripe's times are whole seconds, so the same second counts as after; a time Stripe didn't give counts as after
    too (it can't be shown the payment came first).
  - **Not listed: paid before the end.** That money was owed. Stripe's retry pays at 16:00:00 and a manager cancels at
    16:00:01; or a member's last paid month, whose `invoice.paid` Stripe sends again after the membership has ended.
  - **The line** (`memberships/paid-after-end.ts`, `listPaidAfterEnd`): one audit row
    (`membership.invoice_paid_after_end`, entity `membership_invoice`, the invoice's id), written in one transaction
    under the membership's lock and only while (a) the invoice has no row yet (the same notice again, another notice
    for the invoice, or a press after the notice writes nothing more; a line marked refunded is never listed again)
    and (b) no retry's record holds the invoice: one still open (W47r-a's own `paid_after_end` hold lists it) or one
    ended `refunded`. So an invoice has one line, whoever finds it first. The webhook has only Supabase's client, which
    can't hold a transaction, so its route (`route.ts`) gives the handler a listing on the Worker's own connection,
    opened only when there is a line to write. A read or a write that fails throws: the notice is an error and Stripe
    sends it again. What was found is on the notice's row (`detail.paid_after_end`: `listed`, `already_listed`,
    `retry_holds`, `paid_before_end`, `nothing_taken`, `no_membership`, `invoice_missing`).
  - **The stuck list** shows it with the retries (`paymentRetries`, reason `paid_after_end`, no card named:
    "£40.00 was taken by Stripe after this membership's subscription had ended. Refund it in Stripe (tell a manager),
    then press Mark refunded.") and the same close, **Mark refunded** (`retry_paid_after_end`; `orderId` is the
    line's own id; `markInvoiceRefunded`): the same read of the refunds in Stripe, the same refusals and words, then
    its `refunded` row and an `order.close` row against the invoice. Nothing sends a refund. A run reads nothing for
    it.
  - **No membership here has the subscription:** nothing is written (there is nobody to list it against); the
    notice's row says `no_membership`.
  - **The press's words** for "already paid before the press" with the subscription ended go by what the write found:
    listed ("…then press Mark refunded on the Orders page"), paid before the end ("…it paid for time the member had.
    Nothing needs refunding."), else W47r-a's.
  - **Words ("Noticed" 2 and 5).** A retry held because the membership's row had ended here while Stripe's
    subscription was still live (`ignored_cancelled`; its `held` row carries `cancelledHere`) says "…after this
    membership had ended here. Refund it in Stripe (tell a manager) and check the subscription is cancelled in
    Stripe, then press Mark refunded." `unpaid` straight after the pay is said as `past_due` is.
  - **The fake:** a subscription's `ended_at` and `canceled_at` (set when it ends; `setSubscription` takes
    `endedAt`, `canceledAt`), and an invoice's `status_transitions.paid_at` (`setInvoicePaidAt`).
- **W47r-c (W47r-b "Noticed" 1 and 2): the last two gaps.** The second is not behind the kind: the webhook's half is
  live as soon as the Worker is.
  - **1. A retry's own hold goes by the same time rule as the line** (`retry-payment.ts`, `paidAfterEnd`). Until
    W47r-c a retry's record was held for a refund whenever its invoice was paid and the subscription had ended,
    whenever the money was taken. Example: Mo's press takes £40 at 16:00:00; a manager cancels at 16:00:01; the
    press's write reads the subscription at 16:00:02. That £40 was owed, and it was held "Refund it in Stripe". Now
    the hold reads what the paid write already found (`detail.paid_after_end.why`): `paid_before_end` (taken before
    Stripe ended the subscription) ends the record `paid`, at the press (answered 200: "…it paid for time the member
    had. Nothing needs refunding.") and in reconcile (`finalised`). Taken at or after the end, in the same second, or
    with a time Stripe didn't give: held `paid_after_end` with Mark refunded, as before.
  - **A record once held stays held.** A record with its `paid_after_end` row is never ended `paid` by a later read
    (`settlePaymentRetry`): only Mark refunded ends it. Example: held because the row had ended here (Stripe's
    subscription still live); a manager then cancels the subscription in Stripe, as the line's words ask; Stripe now
    shows the payment "before the end", but it was still taken after the membership ended here.
  - **2. A renewal Stripe takes on a live subscription whose membership's row has ended here is listed** (Wayne's
    rule: a cancelled member is never charged with nothing listed). The paid write gets as far as the row and
    `membership_mark_paid` answers `ignored_cancelled`; until W47r-c the notice ended there. Now (`dispatch.ts`,
    `recordInvoicePaid`) the invoice is read (one more read, on this answer only) and, `paid` with money taken, is
    listed by the same line (`listPaidAfterEnd`: `membership.invoice_paid_after_end`, once for an invoice, under the
    membership's lock, never beside a retry's own hold), with `cancelledHere` and the row's `lastDay` on the audit
    row. Example: Mo's row is ended here with its last day on 9 January and the cancel never reaches Stripe; on 10
    January Stripe takes £40. Listed: "£40.00 was taken by Stripe after this membership had ended here. Refund it in
    Stripe (tell a manager) and check the subscription is cancelled in Stripe, then press Mark refunded." The close
    is the same Mark refunded.
  - **Not listed: paid before the row's last day.** Stripe shows no end for a live subscription, so the time is the
    row's own: `cancel_effective_date`, read under the lock, against London's date of the invoice's `paid_at`. Paid
    before that day was for a month the member had (a late or re-sent notice): `paid_before_last_day`, nothing
    written. Paid on the last day itself or after it, a row with no last day (a refunded membership's row has none),
    or no `paid_at`: listed (it can't be shown the payment came first). A retry's record whose write answers
    `paid_before_last_day` ends `paid`, by the same rule as 1.
  - **The press's words** for a row ended here go by what the write found (`PAYMENT_RETRY_WORDS.notUpdated
    .ignored_cancelled`): listed ("…then press Mark refunded on the Orders page"), paid before the last day ("…it
    paid for time the member had. Nothing needs refunding. Tell a manager to check the subscription is cancelled in
    Stripe."), else W47r-a's.
  - What was found is on the notice's row (`detail.paid_after_end`, with `cancelled_here: true`): `listed`,
    `already_listed`, `retry_holds`, `paid_before_last_day`, `nothing_taken`, `no_membership`, `invoice_missing`.
    The notice's outcome stays `processed` with `action: 'ignored_cancelled'`, as before.
- **W47r-d (W47r-c "Noticed" 1 to 3): a renewal Stripe takes after Cancel was pressed here is listed.** Not behind
  the kind either.
  - **1. Migration 031** (`supabase/migrations/031_a_payment_after_the_last_day_is_not_recorded.sql`; written, NOT
    applied: the lead applies it). Cancel pressed here writes the last day and leaves the status `active`; the row is
    marked cancelled only when Stripe ends the subscription. So when the cancel never reaches Stripe and Stripe
    renews, `membership_mark_paid` answered `reactivated`: marked paid, next payment a month on, nothing listed.
    With 031 it answers `ignored_cancelled` (with `last_day`) for a row whose `cancel_effective_date` is before
    today in London, and writes nothing; W47r-c's listing above then lists the payment. Example: Mo's last day is
    9 January; on 10 January Stripe takes £40: nothing written, one line. A payment on 8 January, or on the 9th
    itself, is recorded as before. **Without 031** the Worker does what it did (recorded, not listed): it works on
    live before and after. Order: this Worker first, then 031 (the migration's header says why).
  - **Every caller reads the answer.** `invoice.paid` (`recordInvoicePaid`): listed, as W47r-c. The read after a
    failed-payment notice's write (L8, `dispatchStripeEvent`): when the payment went through meanwhile and the paid
    write answers `ignored_cancelled`, it is listed there too (once for an invoice; the invoice's own notice then
    finds it listed). "Try the payment again now", at the press and in reconcile: held `paid_after_end` for a
    person (the press itself refuses a membership past its last day, so this is a last day that passes mid-press).
  - **2. A notice handled after the subscription was cancelled in Stripe** (`dispatch.ts`, `paidAfterEnd`,
    `beforeStripeEnd`). Stripe then shows the payment "before the end", which until W47r-d was never listed. Now the
    listing is still asked, reads the row's last day under the lock, and lists when the row has one and the
    payment was on or after it (London's date), with `pastLastDay` and `lastDay` on the audit row and words that
    name the day. Example: last day 9 January; £40 taken on 10 January at 14:00, the notice fails; a manager
    cancels in Stripe at 15:00; the notice at 15:05 lists it. No last day on the row, a payment before it, or no
    membership with the subscription: `paid_before_end`, nothing written, as before. A retry's record goes by the
    same answer (held, not ended `paid`).
  - **3. Mark as owed** (`close-stuck.ts`, kind `paid_after_end_owed`; `closeOwed` on the line beside `close`): the
    second close of a paid-after-end line, for a payment that was for a period the member had. Issue refunds and a
    reason (the route checks both); the reason goes on the line's `owed` row and on the `order.close` row. No
    Stripe client is made and nothing is sent. A listed invoice (`markInvoiceOwed`) or a retry's own record
    (`markRetryOwed`, closing state `owed`); either way the invoice is never listed again.
- **W47r-e (W47r-d "Noticed" 1 to 3): a cancel pressed here is never undone by Stripe, and a live subscription
  past its last day is listed.** Not behind the kind either.
  - **1. Stripe's update notice never clears a last day a cancel here still wants** (`dispatch.ts`,
    `customer.subscription.updated`; `memberships/cancel-kept.ts`). Stripe sends that notice at every renewal, about
    an hour before it takes the money. For a cancel that had not reached Stripe it showed a subscription with no
    end, the sync function cleared the last day, and the payment was then recorded as any member's (031 goes by the
    last day and found none). Now a notice for a subscription with NO end is written on the Worker's own
    connection, in one transaction under the membership's row lock: when the row has a last day, has not ended, and
    a cancel step wanting an end is still open (left, being sent, or refused and listed), nothing is written and
    the notice is answered `ignored`, reason `cancel_wanted_here`, with the step and the day kept on its row; the
    step settles it. Anything else calls `membership_sync_cancel_at_period_end` in that transaction, as the webhook
    always did: an Undo pressed here (its step wants no end), a cancel that finished (`done`), one put back
    (`undone`), one a person marked sorted, and a membership with no step. A notice that sets or moves an end is
    written through Supabase's client as before. Example: Mo's last day is 9 January and Stripe refused the cancel;
    on 10 January the update is handled first: last day kept; then the £40: listed once (with 031).
  - **2. 031 gains the same lines in `membership_mark_payment_failed`**: a failed payment for a row past its last
    day answers `ignored_cancelled` (with `last_day`) and writes nothing: not marked past due, no booking flagged.
    Still not applied; the Worker works before and after.
  - **3. A membership past its last day whose subscription is still live in Stripe is listed**
    (`memberships/still-live.ts`; `reconcile.ts`, with the step checks). Each run reads Stripe for at most 5
    memberships that have not ended here (status `active` or `past_due`), have a subscription, and whose last day
    ended at least 20 minutes ago in London; the ones read longest ago first (`reconcile.steps_tried`, `live`).
    Stripe shows it live: one `membership.still_live_in_stripe` row (`listed`), once for a membership and
    subscription, under the membership's lock and only while it is still past its last day; the stuck list shows it
    in `steps` as `what: 'still_live'`, state `refused`, with no close: "Mo Member's membership ended here on 9
    January, but Stripe's subscription is still live and will keep charging. Tell a manager: cancel it in Stripe."
    Not listed while Stripe's own end for it has already fallen due (Stripe is ending it). Stripe shows it ended:
    one `ended` row, which takes the line off and stops the reads; the membership's row is left alone. The line
    also goes as soon as the row is no longer past its last day (Stripe's notice marked it cancelled). Read only:
    nothing is sent and the membership is never changed here.
- **The fake** (`server/stripe/fake.ts`): renewal invoices as objects (`startRenewal` makes the draft, `renewalFails`
  finalises it with its payment declined), `invoices.retrieve` (with `payments` when asked) and `invoices.pay` (the
  card named, declines, already paid, `processing`, `requires_action`), and `stripeRetryPays` for one of Stripe's own
  retries. What it says of an already-paid invoice's refusal is a guess, marked as one; the rule reads the invoice
  after any refusal and doesn't go by the refusal's code.
- Tests: `memberships/retry-payment.test.ts` (the brief's case end to end through the card replace route, each
  refusal, each Stripe outcome, a Worker that dies at the send, reconcile each way, 31 days still held, the one-send
  rule, the staff app's wrappers through the real routes; W47r-a: paid after the subscription ended at the press and
  in reconcile, Mark refunded before and after the refund, the sweep and the hour, the card the window showed;
  W47r-b: paid before and after the end through the notice and through the press, the notice sent again, a retry's own
  hold never listed twice, Mark refunded on a listed invoice, an end-of-term cancel, the times Stripe gives, what
  can't be read or written; W47r-c: a press's money taken a second before and a second after the end, at the press
  and in reconcile, a record once held staying held, a renewal taken for a row ended here listed once and December's
  notice not, the last day by London's date, Mark refunded refused then allowed; W47r-d: the press and reconcile
  reading 031's answer, a retry held by the last day after a cancel in Stripe, Mark as owed on a held retry),
  `memberships/cancelled-here.test.ts` (W47r-d: Mo's last day 9 January and £40 taken on 10 January, before 031 and
  with it; 8 January recorded; the edges of the day; L8; the notice after a cancel in Stripe; Mark as owed refused
  without a reason or Issue refunds, then recorded), `testing/migration-031.test.ts` (031 on real Postgres: the
  diff of each function, twice, its Down, its header's SQL, ten memberships for a payment and ten for a failed one),
  `memberships/cancel-wins.test.ts` (W47r-e: the update handled first with a real Cancel Stripe refused, then the
  payment, before 031 and with it; a step still left; Undo then the update; a cancel that landed; sorted, put back,
  no step; the read after the write; a failed renewal past the last day; the still-live line listed once, cleared
  by Stripe's ending, never for an ended subscription, the 20 minutes, five a run by last read, the staff app's
  heading), `memberships/cancel-kept-postgres.test.ts` (the notice's write and Cancel at once on real Postgres,
  each way round), `memberships/retry-payment-postgres.test.ts` (two presses
  at once on real Postgres: one record, one send, one charge; W47r-b: two listings of one invoice at once write one
  line; W47r-c: the same for a row ended here), `server/staff-app-retry-payment.test.ts` (the staff
  app's wrappers, words and screens), `server/stripe/fake.test.ts` (what the fake holds Stripe to do).

## Step G foundations: the admin contracts and words, `plan_changes`, the three helpers (W48)

Dark: no route, nothing switched, no screen changed. What W49 to W57 build on (G-plan 4.1, 4.2, 4.6, 4.9).

- **`contracts/admin.ts`** (exported last from `contracts/index.ts`): a pair of contracts for each of the staff app's
  82 functions that were not a thin call when step G began (`ADMIN_CONTRACTS`, by function name: lead call L11, one
  staff app function per old function). Each answer is the old function's own, in its field names; each input is
  loose where the old function answered for itself (a word from a set is any text, a number may be empty), so the
  rule refuses in the old words. `adminRefusalDetailsSchema` is every step G refusal's `details` (the reason, the
  words, the action); `ADMIN_ACTIONS` the audit actions (G-plan 4.6's 39; 43 since W90d5, 45 since W104, counted by
  `admin/helpers.test.ts`). `replay/w48-contracts.test.ts` holds the
  file to every call the 271 step G scenarios make of the old functions.
- **Words**, moved word for word and unused yet: `staff/failure-messages.ts`, `catalog/failure-messages.ts` (with
  the legacy routes' own refusals and the plan price move's), and `admin-failure-messages.ts` in `promo/`,
  `pricing/`, `sessions/`, `bookings/`, `events/` and `orders/` (beside the words files those folders already have
  for steps B to F). 144 sentences and the reasons of the eleven result types that name any.
  `admin/words.test.ts` reads the old sentences from the frozen copy with the TypeScript parser and holds the files
  to them both ways. Not moved, on purpose: the plumbing between Retool and the legacy routes, and "saved but could
  not be read back".
- **`plan_changes`** (`catalog/plan-switch.ts`, lead call L3): step G's one switch kind, for the plan actions that
  touch Stripe (a plan made, a plan's price changed, a plan on or off sale). Off until the lead adds it to
  ORDER_SWITCH when W57 goes live; off, it answers MEMBERSHIP_PATH_OFF in every switch's words, with
  `kinds: ['plan_changes']`. Nothing asks it yet. Reconcile never will.
- **`LOCK_ORDER` gains `admin_row`, first of all** (`orders/locks.ts`): a row a step G action edits (a staff member, a
  catalogue item, a weekly slot, a band or its windows, a setting). An admin write locks its own row first and then
  only rows after it; no money transaction locks one, so nothing can be waiting on it while holding a later row. A
  row the list already names keeps its place: an admin action on a session takes `session` where an order and a
  booking change take it. `admin/locks.ts` (`lockAdminRows`) takes them: a statement a table, tables in LOCK_ORDER,
  ids in id order.

### The three helpers (`server/rules/admin/`)

| Helper | For | What it does |
|---|---|---|
| `adminWrite` (`write.ts`) | Level B: prices, tiers, bands and windows, member terms, postage, promo codes, pass and gift card type settings, event details, stock, variants, block and unblock, band override, start time, one-off session, weekly slots, staff | The press's key must be there; the permission from the signed-in staff member, in the old words, before anything is read; then one transaction: the locks, the row read in its own statement, the old checks and the change, and one audit row with who, the row before and after, and the key |
| `flagWrite` (`flag.ts`) | Level C: check-in, waivers, add-on prepared, line fulfilled | The call's key; the permission; then one transaction: one guarded statement (the guard is the rule) and, when it changed a row, one audit row. No row means the guard refused: the reason is read in the same transaction and thrown, so nothing is kept |
| `adminRead` (`read.ts`) | The 30 reads | An active staff member (the route's own check: GB14), the admin role for the staff list, in the old words; a statement that names its columns (one that reads `*` is thrown before it runs); each moment as ISO text. `ownStaffRow` is L10's one exception: a staff member's own row whether active or not |

- **The press key is the route's.** Every step G write is run by an idempotent route (`idempotent: true`), which
  answers a repeated key from the stored answer without running the rule again. The helpers take the key
  (`pressKey`) so the audit row can carry it, and refuse to run without one, so a route can't be built without it.
- **A refusal is a throw** (`adminRefusal`), inside the transaction or before it, so nothing of it is kept: no change
  and no audit row. Its `details` carry the old reason and words; each thin wrapper puts the old result shape back.
- **Level A (the plan actions, W57) does not use `adminWrite`**: it is step F's discipline (a record before any Stripe
  call, keys from the record, held or left, reconcile).
- Tests: `admin/helpers.test.ts` (PGlite, each helper through a route made as the app's are: the permission, the
  audit row, a repeated key, a refused write) and `admin/helpers-postgres.test.ts` (real Postgres: two presses queue
  on the row's lock, with a control that loses a press without it; the lock order; a check-in against a cancel).
  The examples in them (a band's price, a booking checked in, the staff list) are not routes of the app.

## Staff, Pricing and promo codes on the Worker (W49 + W54)

The first step G screens to move: the Staff page (G-plan 1.8), the Pricing page's four setters (1.7) and the Promo
Codes page (1.6). Fourteen of the staff app's functions are now thin calls. No Stripe, so no switch kind: each write
is one transaction with nothing to stop part way (lead call L3). Level B throughout (G-plan 4.2).

| Route (under `/api/v1/staff/`) | Staff app function | Rule |
|---|---|---|
| `GET staff/me` | `getCurrentStaff` | `staff/admin.ts` `getOwnStaffRow` |
| `GET staff` | `getStaff` | `listStaff` (admins) |
| `POST staff` | `createStaff` | `createStaff` (admins) |
| `POST staff/:staffId/role` | `setStaffRole` | `setStaffRole` (admins) |
| `POST staff/:staffId/permissions` | `setStaffPermission` (Issue refunds, active) and `setStaffCanManagePricing` | `setStaffPermission` (admins): one switch a press, named by its column |
| `POST pricing/bands/:bandId/price` | `setBandPrice` | `pricing/admin.ts` `setBandPrice` (Manage pricing) |
| `POST pricing/band-rules/:dayOfWeek` | `setBandRules` | `setBandRules` (Manage pricing) |
| `POST pricing/member-band-terms` | `setMembershipBandTerm` | `setMembershipBandTerm` (Manage pricing) |
| `POST postage/settings` | `setPostageSettings` | `setPostageSettings` (Manage pricing) |
| `GET promo-codes` | `getPromoCodes` | `promo/admin.ts` `listPromoCodes` (any active staff) |
| `GET promo-codes/:promoCodeId/redemptions` | `getPromoCodeRedemptions` | `listPromoCodeRedemptions` (any active staff) |
| `POST promo-codes` | `createPromoCode` | `createPromoCode` (Manage pricing) |
| `POST promo-codes/:promoCodeId` | `updatePromoCode` | `updatePromoCode` (Manage pricing) |

Every write goes through `adminWrite`: the permission in the old words, one transaction under the lock, an audit row
with the row before and after and the press's key (`staff.created`, `staff.role_set`, `staff.permission_set`,
`pricing.band_price_set`, `pricing.band_rules_set`, `pricing.member_term_set`, `postage.set`, `promo.created`,
`promo.updated`). A route's input is loose where the old function checked for itself (`contracts/admin.ts`, the
route schemas at its end), so each refusal is the rule's, in the old words.

**The sign-in email (GB16; W48 call 12).** `server/auth/staff.ts` `staffRowBySignInEmail` is the one way a sign-in
finds its staff row: `lower(email) = lower($1)`, the row spelt exactly as the sign-in first. The staff check
(`authenticateStaff`) and `GET staff/me` (`ownStaffRow`) both call it, so they can't disagree. The old functions
compared exactly. The staff app's remaining old functions (W50 to W57) still do, through `shared/staffAccess.ts`,
until each moves.

**`GET staff/me` and the `staff_sign_in` mode (lead call L10).** The route factory (`server/http/route.ts`) has one
more auth mode: the shared key and the signed-in email, with no staff row asked for. The handler gets the email and
nothing else, and such a route can't be idempotent (a write). `staff/me` is its only user: it answers the sign-in's
own row whether active or not (so the screen can say "inactive"), and null for a sign-in with no row. Every other
staff route still refuses both.

**The staff guard (GB16).** Every staff change locks every staff row, in id order, before it reads
(`admin/locks.ts`, `EVERY_ROW`). "Keep one active admin" and "keep one active Manage pricing holder" are about the
whole table, so a lock on the one row being changed would let two presses on two rows both pass; under the guard
they take turns, and each rule is a count read after the lock. The pricing rule is applied to the switch itself (the
old words) and to switching the last active holder off (the same words; the old functions let that through).

**A day's band windows (GB8; W48 review L1).** `setBandRules` is one transaction: the band guard (every
`session_bands` row: a day's windows may name any band, and the day's own rows are deleted and made again, so they
are nothing two saves can queue on), the bands checked, the day's windows deleted and inserted, the sessions that
will change band read and locked in id order (`lockAdminRows`), then re-banded by the database's own
`reassign_session_bands` from London's wall clock now, and the audit row. W134 (migration 060): a private session nobody
has booked is re-banded too; one with a booking that isn't cancelled keeps its band, as its price was agreed at it. The
answer and the audit row say how many of each (`rebandedSessions` is both). A reader sees the day's old windows until the commit, then the
new ones: never none, never half. A failure anywhere rolls all of it back. **Any step G write that changes many
sessions (or memberships) must lock those rows through `lockAdminRows` first**: a bare multi-row update takes its row
locks in the order its scan meets them and can deadlock with another press that locks in id order
(`pricing/admin-postgres.test.ts` shows both). Until W51 moves it, the staff app's old Block Day is such a bare
update: against a band-window save on the same day's sessions it can still be stopped by a deadlock (a failed press,
no money).

**The settings rows (W48 review S1).** `postage_settings` and `membership_settings` are in `ADMIN_LOCK_TABLES`
(`admin_row`) and are locked as `ids: SETTINGS_ROW`, by a statement that names the one row as `id = true`. Nothing is
cast and no boolean goes in as a parameter: the Worker's driver sends the text `'true'` in a boolean array as false
(which locked nothing, silently, on real Postgres) and a boolean array as a single boolean. Postage uses it; W57's
membership settings will.

**Promo codes (GB18).** An edit locks the code's row (`FOR NO KEY UPDATE`), which queues with the `FOR UPDATE` an
order using the code takes before it writes its redemption (`orders/locks.ts`). So "the text can't change once
used" is a count read while no order can be using the code. A code already there in another letter case is refused
before the write (create and edit), and by the table's own index on `upper(code)` behind it, which is answered as
the same refusal. A create has no row to lock: two creates of one code at once are settled by that index.

**New words** (`pricing/admin-failure-messages.ts`, `PRICING_ADMIN_NEW_WORDS`, kept apart from the old sentences):
"That band no longer exists. Reload the page and try again." (a band price or a member term for a band that isn't
there: the old functions answered `updated: false` with no words, or showed the database's foreign key error) and
"Membership level must be Core or All-Access." (the database's check error before).

**The fake Stripe (W48 review S2).** A subscription's price switch refuses an archived price (`price_inactive`), as
`subscriptions.create` does.

Tests: `staff/admin.test.ts`, `pricing/admin.test.ts`, `promo/admin.test.ts` (the real routes on the live schema:
every refusal, the audit rows, a repeated key, the lock statements in order); `staff/`, `pricing/` and `promo/`
`admin-postgres.test.ts` (real Postgres, each race held until the second press is reported blocked by the first,
each with a control); `testing/replay/admin-replay.test.ts` (the 49 golden scenarios through the staff app's thin
functions). The staff app's side: `server/staff-app-helpers.test.ts` (the fourteen ask only the Worker).

## An edit from a page loaded before someone else's change is refused (W54a)

**The step G rule (the lead's call, 20 Nov; W49 + W54 review S1).** An edit that writes a whole row, or a whole day's
rows, is refused when the row has changed since the screen read it. W55 to W57's catalogue edits follow it.

Why: such a press sends every field as its page loaded it. The lock makes two presses take turns, but the second
still writes its own page's values over the first's. The money case (the review's): WELCOME is 100% by mistake; B
corrects it to 10%; A, whose page still shows 100%, switches it off and on again, and the switch sends
`discountValue: 100`. The next £25 session booked with WELCOME is £0 instead of £22.50.

**How (`server/rules/admin/stamp.ts`, `admin/write.ts`).**

1. Each read answers a **stamp** beside what it shows, from the same statement as the rows it is for.
2. The press sends it back (`stamp` on the route's input).
3. `adminWrite` compares it under the locks the write already holds, after the row is read and before the change:
   a different stamp, or none, is refused `changed_since` (409), "This was changed by someone else since the page
   loaded. The page has been reloaded: check it and save again." Nothing is written and there is no audit row.
4. The answer carries the row's new stamp, so the screen can save again without reading again.

Every `adminWrite` must say which it is (`unchangedSince`, a required field, so a new write can't leave the
question out): `{ seen, now }` for a whole-row edit, or `WRITES_ONLY_WHAT_WAS_PRESSED` for a new row or one value set.

**What a stamp is.** `rowStampSql(alias)`: the row's `updated_at` to the microsecond in UTC, then `#` and the md5 of
the whole row as text. Both, because the moment alone misses a change made in the same instant (the test
database's clock ticks in milliseconds; the replay's is frozen) and a change that doesn't move `updated_at`
(`promo_codes` and `postage_settings` have no `update_updated_at_column` trigger: a correction made by hand in SQL
might not set it). A row put back exactly as it was has its old stamp again, which is right: it is what the screen
shows. A set of rows (`rowsStamp`): each row's id and stamp, in id order; `'none'` (`NO_ROW_STAMP`) for no rows,
and for a single row that isn't there yet.

| Edit | Stamp | Read that answers it | Lock it is compared under |
|---|---|---|---|
| `updatePromoCode` (the dialog's save **and the list's on/off switch**) | the code's row | `GET promo-codes`: `stamp` on each row | the code's row |
| `setPostageSettings` | the settings row | `GET postage/settings`: `stamp` | the settings row |
| `setMembershipBandTerm` | the term's row (`'none'` before its first save) | `GET pricing/config`: `stamp` on each `membershipTerms` row | the band's row |
| `setBandRules` | the day's windows, as one | `GET pricing/config`: `bandRulesStamps[day]` (0 = Sunday) | the band guard |

**Left as it is, on purpose: `setBandPrice`**, and every staff write (role, a switch, a new member) and
`createPromoCode`. Each writes only what was pressed (one value, or a new row), so a page loaded before someone
else's change has nothing of theirs to put back.

**Order of refusals.** The permission (before anything is read); then anything the rule checks before its
transaction (a window that isn't valid, a figure that isn't a number); then the row not being there; then
`changed_since`; then the rule's other checks under the lock (a promo code's text, its lock, its fields).

**An older staff app** (a press with no stamp) is refused the same way. Nothing in these screens was live, so the
Worker and the staff app that sends the stamp go out together.

**The `staff_sign_in` mode can only be a read (review F3).** Its config must say `method: 'GET'`; anything else is
thrown when the route is defined, and the route refuses a request that isn't a GET before the handler runs.

Tests: `admin/helpers.test.ts` (the rule in the helper, and the stamp itself); `pricing/admin.test.ts` and
`promo/admin.test.ts` (each of the four: a stale press refused with nothing written and no audit row, a fresh one
saved, the reviewer's two examples, a press with no stamp); `pricing/` and `promo/` `admin-postgres.test.ts` (two
presses at once from pages loaded before either: the second waits, then is refused; a control with the comparison
made before the lock lets it through); `http/route.test.ts` (F3); `testing/replay/admin-replay.test.ts` (the golden
files pressed as the screens press them); `server/staff-app-helpers.test.ts` (the staff app sends and keeps the stamp).

## Bookings admin and Overview on the Worker (W50)

G-plan 1.10, 1.12, 4.3 and 4.8; bugs GB14 and GB17; Wayne's Q49 (20 Nov); W48 review L2 and L5. `bookings/admin.ts`,
its words in `bookings/admin-failure-messages.ts` (`BOOKING_ADMIN_NEW_WORDS`: every one is new, because the old flag
functions refused nothing about the booking), the day fragments in `time/london-day-sql.ts`, the waiver methods in
`waivers/methods.ts`.

| Staff app function | Route | What |
|---|---|---|
| `getBookings` | `GET bookings` | The bookings whose session is on a London day from `startDate` to `endDate` (each optional), with a status; none of the three lists every booking |
| `getBookingById` | `GET bookings/:bookingId` | One booking's row, or null |
| `getBookingDetail` | `GET bookings/:bookingId/detail` | Guests, add-on lines, special requests, money still to give back, the open-payment words |
| `getAddonPrepChecklistForRange` | `GET bookings/addon-prep` | Add-ons still on bookings that aren't cancelled, for the days |
| `getWaiverGapsForRange` | `GET bookings/waiver-gaps` | Guests without a signed waiver on bookings that aren't cancelled, for the days |
| `getPaymentAttentionItems` | `GET overview/payment-attention` | Bookings at Payment needed and memberships whose payment is overdue |
| `setBookingCheckedIn` | `POST bookings/:bookingId/check-in` | Check In and its undo |
| `setGuestWaiverStatus` | `POST bookings/guests/:guestId/waiver` | Mark Signed and Revoke |
| `setAddonLinePrepared` | `POST bookings/addon-lines/:lineId/prepared` | The prepared tick, on and off |

**The reads.**

- **GB14:** an active staff member, through `adminRead`. The old six checked nobody.
- **Named columns:** every column the old `b.*` and `RETURNING *` gave is named, so the answers are the old ones
  field for field (the replay holds that), and a new column is a decision.
- **The channel (4.8).** Every read takes a `BookingReader`: `{ channel: 'staff', actor }` or `{ channel: 'customer',
  customerId }`. On the customer channel every statement carries `AND b.customer_id = $n` (`ownOnly`), so a customer
  is only ever shown their own bookings; a booking that isn't theirs reads as one that isn't there. No customer route
  exists (lead call L13). `guestsOfBookings` and `addonLinesOfBookings` take a LIST of bookings, so the website's
  account pages can later say "1 of 2 signed", list the add-ons and word what was paid (each guest's `unit_price` and
  `pay_by`: "£18.00 + 1 credit") for a page of bookings in two statements. Not built now.
- **The open-payment words** moved with the detail: the card words when every open flow on the booking is one the
  Worker started on a saved card, the reader words otherwise, including an order still being paid with no flow open.
  The "order still being paid" test is `load-booking.ts`'s own (`ORDER_BEING_PAID_SQL`), so the detail and every
  refusal ask the same question. The staff app's `shared/readerPaymentOpen.ts` and `shared/bookingPaymentOpenWords.ts`
  have no caller left.

**London days (W48 review L5).** A session's `start_time` holds London wall-clock digits labelled UTC (CLAUDE.md
"Session times"), so its London day is the date of those digits read as UTC. The old reads wrote `start_time::date`,
the date in the connection's time zone: the same day only while the connection is on UTC, which the Worker's and
Supabase's both are. So **no answer changes**: a session at 00:30 London in summer was, and is, on its own day. What
changes is that the day no longer depends on a setting: `time/london-day-sql.ts` compares the column against the
day's two ends as UTC moments (`withinLondonDaysSql`), which also lets an index on `start_time` be used. It is NOT
the stored moment turned into London time, which would add the summer hour twice and put a 23:30 session on the next
day. "Today" is the screen's (the staff app's `londonTodayIso`), sent as the range. `getAvailableSessions` (step B)
and the session reads use the same fragments since W51 (below).

**The three flags** (level C: `admin/flag.ts`, one guarded statement and an audit row in one transaction, under the
call's own key).

| | Cancelled booking | Payment needed booking | Also refused | Audit row |
|---|---|---|---|---|
| Check In | refused | **refused (Q49)**: "This booking needs payment first. Use Take Payment." | while a payment is still being taken on the booking (W50a, `payment_open`) | `booking.checked_in` |
| Undo check-in | refused | allowed | | `booking.check_in_undone` |
| Waiver signed / revoked | refused | allowed | a method that isn't `in_person` or `email_link` (the old words) | `booking.guest_waiver_set` |
| Add-on prepared / not | refused | allowed | a line already removed from its booking | `booking.addon_prepared_set` |

- A row that isn't there is `booking_not_found`, `guest_not_found` or `addon_line_not_found` (404): the staff app's
  functions answer null for exactly these, as the old ones answered a row that isn't there.
- **A repeat press keeps the flag and who set it** (G-plan 4.2): a second Check In keeps the first time; a waiver
  already signed keeps how and when; an add-on already prepared keeps who and when. (The old functions overwrote
  each.) It is not quite "changes nothing" (W50 review, "Claims" 1): a repeat Check In still moves the booking's
  `updated_at`, and every repeat press writes another audit row (`booking.checked_in`, `booking.guest_waiver_set` or
  `booking.addon_prepared_set`) carrying the unchanged value and who pressed.
- The check-in time is the database's clock (`now()`), as every other Worker write's. The staff app sends none.
- The audit row keeps who and the flag as set (`after`), never a guest's name, email or date of birth.
- **W54a's stale-page rule doesn't apply:** a flag writes only what was pressed.

**The booking is held first (W48 review L2).** Postgres re-checks only the row a statement updates after it has
waited for it. Check In's guard is on the row it updates, so it is safe by itself. A waiver's and a prepared tick's
guard reads the BOOKING's status, another table's row: without more, a tick pressed while a cancel is half way
would be judged on the status before the cancel and go through. So each first holds its booking `FOR SHARE` in a
statement of its own (`FlagWrite.holdFirst`): a cancel in progress is waited for, and the flag's own statement,
which starts after the wait, is decided on the committed status; a cancel that starts later waits for the flag.
`FOR SHARE` conflicts with the lock every booking change takes (`lockForBooking`) and not with another flag's, so
two flags on one booking don't queue. It is LOCK_ORDER's `booking`, the first lock the press takes and its only one
besides the row it updates. No booking action reads these flags today, so nothing went wrong before; the hold makes
it a rule rather than luck. (W50a: Check In's guard now also reads the booking's open payments, another table's
rows, so Check In holds its booking first as well, `FOR NO KEY UPDATE`: the W50a section below.)

**The waiver rule for the website (4.8; backend log 12 and 18): the rule only, no route.** `waivers/methods.ts` is
the one place the methods live: staff `in_person` and `email_link`; the customer channel `email_link`. The website's
`checkout` is added there when its checkout is built (`booking_guests_waiver_method_check` allows only the first two
today: the lead's migration first). `setGuestWaiver` takes a `WaiverPress` of either channel. On the customer
channel: only a guest on one of the customer's own bookings (told nothing about anyone else's), never a revoke,
refused once the booking is cancelled, and refused once the session has passed (its end, on London's wall clock).
Staff can still record a waiver after the session. The audit row's actor is then the customer.

**The cancel quotes read together (brief item 12).** `quoteCancel` (Cancel & return credit, Cancel (payment needed)
and Cancel & Refund's dialogs) made 13 reads one after another for a booking with a paid add-on. The six that need
only the booking's id now go together, then the three that need those answers but not each other's. The same reads
and the same answer; six waits where there were thirteen. Only the quote on the request's own client: inside a
change's transaction every read is still one after another (`loadBooking`'s `reads` defaults to `'in_turn'`).

Tests: `bookings/admin.test.ts` (each read's fields, ranges, the staff check and capitals, London days at 00:30 and
23:30 under three connection time zones, the customer channel; every refusal of each flag with its words, the audit
rows, the customer's waiver rule); `bookings/admin-postgres.test.ts` (a waiver, a tick and a check-in each against
a cancel, both ways round, with a control without the hold; Q49 under a race);
`testing/replay/booking-admin-replay.test.ts` (W48's 16 recordings: ten exact, six with named differences);
`bookings/cancel-quote-reads.test.ts` (the quote's reads); `server/staff-app-helpers.test.ts` (the nine thin
functions and the screens).

## W50's review fixes: Take Payment, Undo, Check In while a payment is open, the customer channel (W50a)

W50's review (Opus 5.5, no blocker) and Wayne's three answers of 20 Nov. No route, contract, migration or switch
kind is new; the same nine routes.

**Q49's words name the button.** "This booking needs payment first. Use Take Payment." (`paymentNeededCheckIn`).
"Settle" is the dialog's name; "Take Payment" is what the button on the booking window says. The replay's named
difference for the GB17 check-in recording is pinned to the new sentence. The line the booking window carried under
Check In ("Needs payment first: use Take Payment below.") is gone: it would say the same thing as the refusal.

**Undo check-in (review L5).** A screen change only: a small "Undo" beside the check-in time in the staff app's
`BookingDetailDialog`, not drawn on a cancelled booking. It calls `POST bookings/:bookingId/check-in` with
`checkedIn: false`, which already existed with its audit row (`booking.check_in_undone`).

**Check In is refused while a payment is still being taken on the booking (review L2).** Reason `payment_open`,
409, "A payment on this booking is still going through. Check in once it has completed." (`paymentOpenCheckIn`).

- **The test is the window's own.** `PAYMENT_OPEN_ON_BOOKING_SQL` in `bookings/admin.ts` is one condition: a pending
  `pending_reader_payments` row of a booking flow (Move, Settle, Add Guest; card reader or saved card, the Worker's
  or an old screen's), or an order still being paid for the booking (`ORDER_BEING_PAID_SQL`: a reader intent, or
  under 15 minutes old). The detail's `readerPaymentOpenMessage` and Check In's guard both use it, so Check In is
  refused exactly while the window shows its payment-open line.
- **Why:** a new order's booking is `confirmed` while its reader or saved-card payment is pending. A customer
  checked in on it would lose the check-in with the booking if the payment then failed and the order was undone.
- **Only Check In.** Undo, waivers and the prepared tick go through while a payment is open, as before.
- **Which words win.** Cancelled first, then payment open, then Payment needed. A Payment needed booking with a
  payment open is one whose Settle is in progress: "Use Take Payment" would be the wrong thing to say then.
- **The booking is held first here too.** An open payment is another table's row, and Postgres re-checks only the
  row a statement updates (the same reason as the waiver's hold above). Without more, a Check In pressed while a
  flow is opening would wait for the flow's lock on the booking and then go through on what it read before the
  wait. So Check In first takes its booking in a statement of its own (`HOLD_BOOKING_FOR_CHECK_IN_SQL`), and its
  own statement, which starts after the wait, sees the flow's committed record. A flow's C1 locks the booking
  (`lockForBooking`) and then writes its record in one transaction, so there is no moment a record exists that the
  hold didn't wait for. The other way round, a flow that starts while a Check In is open waits for it: checked in
  first, then the payment opens, which is fine.
- **`FOR NO KEY UPDATE`, not `FOR SHARE`.** The row held is the row Check In updates. Two presses that each held it
  `FOR SHARE` would each wait for the other when they came to update it, and Postgres would end one with a
  deadlock error. `FOR NO KEY UPDATE` is the lock the UPDATE takes anyway, so two presses queue at the hold. It is
  still LOCK_ORDER's `booking`, the press's first and only lock.
- **A window too small to matter:** an order that is paid or undone between the guard's statement and the refusal's
  read answers `booking_changed` ("…Reload the page and try again."), which is true.

**The customer channel (review L6; the rule only, no route).**

- **(a) Nobody else's booking is ever locked.** On the customer channel the waiver's hold is
  `HOLD_OWN_BOOKING_OF_GUEST_SQL`: the same statement with `AND b.customer_id = $2`. A customer pressing on someone
  else's guest locks nothing, waits for nothing and holds nothing up; the guard then refuses and they are told only
  "This guest isn't on one of your bookings…". Staff's hold is unchanged.
- **(b) Each flag says which channels it accepts** (`FlagWrite.channels`, required). `flagWrite` refuses any other
  before the key, the permission or any statement: 403, reason `channel_not_accepted`, "This can't be changed from
  here." (`FLAG_CHANNEL_NOT_ACCEPTED_MESSAGE`; nobody can see it today). Check In, its undo and the prepared tick
  say `['staff']`; a guest's waiver says `['staff', 'customer']`. This matters because `flagWrite` checks the
  permission only for staff: a flag that never said "customer" can no longer run for one.

Tests: `bookings/admin.test.ts` ("W50a: Check In while a payment is still being taken on the booking": each kind of
open payment with its words, exactly when the window shows its line; what isn't the booking's; undo, waivers and
prepared unchanged; which words win; the hold and the guard's statement; and the two customer-channel tests);
`bookings/admin-postgres.test.ts` (a flow opening as Check In is pressed, both ways round, with a control without
the hold that checks the booking in; two Check Ins at once; and a customer's press on someone else's guest against
a cancel, both ways round, with its control); `admin/helpers.test.ts` (the channel refusal, at the start);
`server/staff-app-helpers.test.ts` (the Undo on the screen, the words, the line gone).

## Sessions and the timetable on the Worker (W51)

G-plan 1.1's slot rows, 1.9, 4.3 and 4.5; bugs GB3 to GB7, GB14 and GB24; Wayne's Q50 (20 Nov); W49 + W54 review
W51-1; W48 review L1 and L6; W50 review L1, L3 and L4. `sessions/admin.ts`, its words in
`sessions/admin-failure-messages.ts` (`SESSION_ADMIN_NEW_WORDS` for the refusals that are new), the shared band guard
in `admin/locks.ts` (`holdBandGuardShared`), and migration 032 (`supabase/migrations/`, written by W51, applied by
the lead before the Worker push).

| Staff app function | Route | Who | What |
|---|---|---|---|
| `getSessionsForRange` | `GET sessions` | any active staff | The calendar: every session on a London day in the range, and `madeUpTo` |
| `getServiceTypesForSlot` | `GET sessions/for-slot` | any active staff | The service types with a weekly slot and a session at one exact time |
| `blockSession` | `POST sessions/:sessionId/block` | any active staff | Block Slot |
| `unblockSession` | `POST sessions/:sessionId/unblock` | any active staff | Unblock |
| `blockDay` | `GET sessions/days/:date/block/quote`, `POST sessions/days/:date/block` | any active staff | Block Day: what it would do, then the press |
| `unblockDay` | `GET sessions/days/:date/unblock/quote`, `POST sessions/days/:date/unblock` | any active staff | Unblock Day: the count, then the press |
| `setSessionBand` | `GET` and `POST sessions/:sessionId/band(/quote)`, `sessions/days/:date/band(/quote)` | Manage pricing | A band set by hand, for one session or a day |
| `resetSessionBand` | `POST sessions/:sessionId/band/reset` | Manage pricing | Back to automatic |
| `setSessionStartTime` | `POST sessions/:sessionId/start-time` | any active staff | One session's start moved once |
| `getOneOffSessionQuote` (W68) | `GET sessions/one-off/quote` | any active staff | The band and price a one-off session would get |
| `createOneOffSession` | `POST sessions` | any active staff | One session outside the weekly timetable, as the quote showed it |
| `addServiceTypeScheduleSlot` | `POST catalog/service-types/:serviceTypeId/schedule-slots` | **Manage pricing** (Q50 part 2) | A weekly slot added |
| `deleteServiceTypeScheduleSlot` | `POST catalog/schedule-slots/:slotId/remove` | **Manage pricing** (Q50 part 2) | A weekly slot removed |
| `setScheduleSlotLabel` (W147) | `GET catalog/schedule-slots/:slotId/label/quote`, `POST catalog/schedule-slots/:slotId/label` | **Manage pricing** | A weekly slot's label, and its sessions' still to come: what it would change, then the press |
| `setSessionLabel` (W147) | `POST sessions/:sessionId/label` | any active staff | One session's label |

`generateUpcomingSessions` is deleted, not moved (GB24): no screen called it, and the nightly job is the database's
own function.

**The reads.** An active staff member (GB14), named columns, the day by the stored digits
(`withinLondonDaysSql`); the slot read takes the weekday and the time of day from the same digits
(`AT TIME ZONE 'UTC'`), as `band_for_session_start` does. `getAvailableSessions` (step B) now uses
`withinLondonDaysSql` too (W50 review L4). The calendar read also answers `madeUpTo`: migration 032's one row, the
last date the nightly job has made sessions for (null on a database whose row was never written).

**The writes** (level B: `adminWrite`, one transaction, an audit row with the row before and after, a press key).

- **GB5 (and W50 review L1):** a block is refused while the session has ANY booking that isn't cancelled (pending,
  confirmed, Payment needed, and one already attended), read under the session's lock. A new order, a Move ONTO
  the session and Add Guest take the same lock (`FOR NO KEY UPDATE`) before they write a booking, so no new booking
  can land between the check and the block. (A booking put BACK by a Move's or a cancel's undo is W51a's: below.) The refusal's reason is `bookings_in_the_way`, and its `details.conflictingBookings` are the
  bookings as the Block dialogs list them (the staff app's function answers them in the old `conflict: true`
  shape). The session's place in `LOCK_ORDER` is as it was (`session`, after the booking and the customer).
- **GB6:** a start-time change is refused (`session_has_bookings`) while the session has any booking that isn't
  cancelled. The old function counted pending and confirmed only.
- **GB7:** a block never overwrites a block. A single block of a blocked session is refused (`already_blocked`);
  Block Day blocks the day's open sessions and leaves the ones blocked before with their own reason and who. Unblock
  opens only what is blocked (`not_blocked`). Unblock Day reopens the sessions a Block Day blocked and leaves the
  ones blocked on their own, and says how many (`blockedBefore`). **How it knows:** each block writes its audit row
  in its own transaction; a day's row is `entity_type` `session_day` and names the sessions it blocked
  (`details.sessionIds`). A blocked session's latest `session.blocked` row is the one that blocked it: a day's row
  means "blocked by Block Day"; its own row, or none (blocked before W51), means "blocked on its own".
- **Q18's rule for counts.** Block Day, Unblock Day and a band change each have a quote (a GET) and a press. The
  press sends the figures the quote showed (`seen`); if they are no longer right the press is refused
  `changed_since` with the new figures in `details.counts`, and nothing is written. A press with no `seen` is
  refused the same way.
- **W51-1 (the band guard, shared).** A one-off session, a start-time change and a reset each take
  `SELECT 1 FROM session_bands ORDER BY id FOR SHARE` first, before the session. A band-window save holds those
  rows `FOR NO KEY UPDATE`, so a session written during a save waits and gets the band the save's windows give,
  and a save that starts later waits for the write and re-bands it. The guard is `admin_row`, taken before
  `session`: the order a save takes them in. A band set by hand reads no windows and takes no guard. The nightly
  job takes the same guard in the database (migration 032).
- **W48 review L1.** Block Day, Unblock Day and a day's band change lock the day's sessions through
  `lockAdminRows` (id order) before their multi-row write, so none can deadlock with a save re-banding the same day.
- **W54a's stale-page rule applies to the one-off session (W68, Wayne's Q58):** the dialog shows the band and price the
  session would get and the press sends that quote's stamp; changed since, nothing is made. The rest write only what
  was pressed, never a row as a page read it. The figures a press confirms are held by Q18's rule.
- **Q50 part 1 (Wayne, 20 Nov): a timetable change reaches only the dates the nightly job makes from now on.** A
  slot added makes no session; a slot removed leaves its sessions bookable; a capacity or length change (W55's
  function) leaves sessions already made as they are. The staff app's Service Types page says so, with `madeUpTo`.

**Migration 032** (`032_sessions_made_up_to_and_the_band_guard.sql`).

- `sessions_made_up_to`: one row, the last date the nightly job has made. `generate_upcoming_sessions()` makes from
  the day after it to London's today + 98 and then moves it, so a one-off session far ahead no longer stops the job
  (GB3). With no row it starts from today and writes the row.
- The job takes the band guard shared before it writes (W51-1).
- `reassign_session_bands()`'s default "from" is London's wall clock now in the stored form (W50 review L3). The
  Worker passes the same moment itself (`pricing/admin.ts`, `REBAND_SQL`), and `SESSIONS_TO_REBAND_SQL` compares
  with it too, so a save at 10:30 on a summer wall no longer re-bands a session that started at 10:00.
- W51a added closed dates to the file before it was applied: the `closed_dates` table, the job leaving closed
  dates out and remembering them, and the date's lock (the W51a section below).
- The saved schema carries 032 (as W27 did for 023). The replay's recorded side runs the job as it was before 032,
  under its own name (`replay/harness.ts`, `ReplaySide.nightlyJob`), so W48's recordings of it still replay.

**Small items.** `replay/compare.ts`: the times staff set are shown for the prefixes in `STAFF_SET_TIME_PREFIXES`
(`w48-`, `w51-`: W48 review L6). `admin/flag.ts`'s header says what a repeat press still does (W50a's correction).

Tests: `sessions/admin.test.ts` (every route: the reads field for field and by the London day; each refusal in its
words; GB5 with a pending, a Payment needed and an attended booking; GB6; GB7's four cases; Q18's rule; Q50 parts 1
and 2; the order of the locks; the audit rows); `sessions/admin-postgres.test.ts` (W51-1 for a one-off, a
start-time change and a reset, with a control that keeps the old band; the three day presses against a save, each
way round; a block and a start-time change against a new booking, with a control that blocks over it);
`testing/migration-032.test.ts` (the file against the saved schema; its row; GB3 with a one-off a year out and its
control; the job's guard, with a control; its Down); `pricing/reband-london-now.test.ts` (L3, on a summer clock);
`sessions/sessions.test.ts` (L4, on four connection time zones); `replay/session-admin-replay.test.ts` (the 43
recordings: 22 exact, 21 with named differences; since W51a 21 and 22); `server/staff-app-helpers.test.ts` (the twelve thin functions,
Q50's words, the screens).

## W51's review fixes: a booking in the middle of a Move, closed dates (W51a)

Brief W51a (W51 review S1, L1 to L4, L6, L9, point 1; Wayne, 20 Nov 2026: "remember closed dates"). Released with
W51: the lead applies migration 032 (W51a changed the file; it was not applied), then the Worker, then the staff app.

**S1 (GB5, GB6): a booking can come BACK onto a session.** W51's checks read the bookings on a session under its
lock, which stops a NEW booking landing under a block. Two undos put an existing booking back:

- **A dearer Move on a saved card or the reader** (`bookings/move.ts`) moves the booking at once and waits for the
  payment. If the payment is cancelled, the flow's undo (`orders/reader-flow.ts`, `undoFlow`) puts the booking back
  on its old session without that session's lock. So Block Slot, Block Day and a start-time change are also
  refused (`move_in_flight`) while a pending Move flow names the session as its old session
  (`pending_reader_payments`: `status = 'pending'`, `flow = 'move'`, `snapshot->>'old_session_id'`), read under
  the session's lock. Move's C1 writes that row while it holds the old session's lock (`lockAndLoadBooking`,
  `ownSession`), so there is no gap: the block either sees the row or commits before C1 reads the session. The
  refusal's `conflictingBookings` list the booking with `movingOff: true`; the Block dialogs show it with no Move or
  cancel button. With bookings on the slot too, the reason stays `bookings_in_the_way` and the list has both.
- **A refund's undo** (`bookings/refunds.ts`: a cheaper Move, or a cancel, whose first card part Stripe refuses)
  holds the session's lock. `requireSessionAsItWas` now lets the booking back only onto a session that is still
  `open` and still at the booking's start time (a Move: `move.oldStartTime`; a cancel: the booking's own).
  Otherwise `PutBackBlocked`, which already ends as money still to refund (W25). The brief asked for the time
  check on a Move; the cancel has it too (the same hole: a start-time change while the booking was cancelled).

**Closed dates** (migration 032: `closed_dates`, one row a date: `closed_on`, `reason`, `closed_by`, `closed_at`;
the Worker reads, inserts and deletes).

- **Block Day** records its date as closed, with its reason and who, whatever the day holds: a date after "made
  up to" has no session to block and is closed ahead of them; a date with sessions is blocked as before and
  recorded too. A date already closed keeps its first reason and who. **Unblock Day** removes the closed date as
  well as reopening what a Block Day blocked; whether a closed date goes is one of its figures (`closedDates`, 1 or
  0), so a press that didn't see it is refused `changed_since`. Both rows in `audit_log` say so (`closedDate`,
  `closedDateRemoved`).
- **The nightly job** makes no session on a closed date, and remembers the closed dates it left out
  (`sessions_made_up_to.closed_days_skipped`), so the first run after one is reopened makes that day's sessions,
  and no other day already made is touched (Q50).
- **One lock for the date** (`admin/locks.ts`, `holdSessionDay`: a transaction advisory lock on
  `'session_day:YYYY-MM-DD'`). Block Day, Unblock Day, a one-off session and a start-time change take it for their
  date, after the band guard and before any session; the job takes it for every day it makes, before it reads the
  closed dates. So a date is never closed with the job's open sessions on it, whichever gets there first.
- **Where else the date is honoured:** a one-off session on a closed date is refused (`date_closed`), and so is a
  start-time change that would move a session onto one from another date (a session already on it may change its
  time). New Order and the website can't offer a session that doesn't exist, so nothing else needs it. A session
  unblocked on its own card on a closed date opens, and the date stays closed: the calendar shows both.
- **The calendar read** (`GET sessions`) answers `closedDates` for its range; the Block Day quote answers `closed`
  and `afterMadeUpTo`; the Unblock Day quote `closedDates` and `closedReason`.

**L1.** A block's audit row keeps `lockedAt`: the clock (`clock_timestamp()`, UTC, to the microsecond) read after
the block has the session's lock. Unblock Day's "latest block" orders by it, not by the row's own time (the
transaction's start, which a block that waited for the lock has earlier than the block it waited for).

**L4.** A band set by hand reads its band inside the transaction, `FOR SHARE`, before the sessions (it was checked
before the transaction, unlocked). `FOR SHARE`, not the review's `FOR KEY SHARE`: switching a band off updates
`active`, which takes `FOR NO KEY UPDATE`, and `KEY SHARE` lets that through.

**Words.** `SESSION_ADMIN_NEW_WORDS`: `moveInFlight`, `dayMoveInFlight`, `dateClosed`, `dateClosedForMove`. The
start-time refusal (`SESSION_ADMIN_DIALOG_WORDS`, with the dialog): "This slot has a booking, so its start time
can't be changed."

Tests: `sessions/admin.test.ts` (S1's three presses and each condition of the read; closed dates through Block Day,
Unblock Day, a one-off, a start-time change and the calendar read; L1's order with the rows' own times reversed, and
its control; L4's order of statements); `sessions/move-in-flight-postgres.test.ts` (a real reader Move against a
block, a Block Day and a start-time change, then its cancel; the control that lands on a blocked session; the race
with C1; the refund undo for a Move and a cancel, blocked and re-timed, each with its control);
`sessions/admin-postgres.test.ts` (L4 against a switch-off, with its control; Block Day against the job each way
round, with a control without the lock; a one-off against Block Day); `testing/migration-032.test.ts` (the file
against the saved schema; the closed dates table; the job leaving a closed date out and making a reopened one; the
date's lock; the header's checks, run); `replay/session-admin-replay.test.ts` (21 exact, 22 with named differences:
Block Day's own recording now records its dates); `server/staff-app-helpers.test.ts` (the functions and screens).

## Events on the Worker: the catalogue page and the attendee list (W52)

Brief W52 (G-plan 1.5, 4.1, 4.3; bugs GB11 and GB14; Wayne's Q51, 20 Nov 2026; W35 audit rows 15, 18, 23, 25, F1 and
F5; W48 review L2, L5 and L6; W48 report "For the Worker step" 5). No migration. Eight staff app functions are thin
calls: `getEvents`, `setEventActive`, `setEventDetails`, `getEventAttendees`, `getTodaysEvents`,
`setEventAttendeeCheckIn`, `setEventAttendeesCheckIn`, `setEventAttendeeWaiver`.

**The catalogue** (`catalog/events.ts`; level B; Manage pricing, in the old words).

- `GET catalog/events`: every event, named columns, each with its `stamp`. Any active staff member (GB14).
- `POST catalog/events/:eventId/active` and `.../details`: one transaction each under the EVENT's own row lock
  (`admin/locks.ts`, `events` → LOCK_ORDER's `event`), the lock a sale of its places, a place cancel and the whole
  event's cancel take. An audit row each (`event.active_set`, `event.details_set`) with the event before and after.
- The table's constraints stay the rules. A violation is answered in the old words (`constraint`,
  `event_incomplete`), never as a database error.
- **Q51 (GB11).** With a place booked (`places_booked > 0`, read under the lock), the refund cut-off IN FORCE can
  move later, never earlier: refused `cutoff_earlier`, with the earliest allowed in the words. The cut-off in force
  is the cut-off, or the event's start when none is set (Q43, as `event_cancellation_quote` reads it), so clearing
  the cut-off or bringing an uncut event's date forward is the same refusal. A price change is allowed and reaches
  new bookings only (a place keeps its own `unit_price`). A date change is allowed (the dialog reminds staff to tell
  the attendees). (Until W52a a date before the cut-off the places were sold under was refused by the table's own
  rule, and an uncut event's date brought forward by Q51: see W52a below.)
- **W54a's rule on the edit.** The dialog sends nine columns as the page loaded them, so the press carries their
  stamp and is refused `changed_since` when one has changed. The stamp is of those nine columns only
  (`admin/stamp.ts`, `fieldsStampSql`): a place sold or cancelled meanwhile moves `places_booked` and `updated_at`
  on the same row and must not refuse the edit (W54a "Noticed" 2). On and off sale writes one switch: no stamp.

**The attendee list and the day** (`events/attendance.ts`, `events/attendee-list.ts`; level C; any active staff).

- `GET events/:eventId/attendees`: the old answer, and on each booking `refund_open` (row 18): a refund of the
  booking's own money is still being checked (W52a: `refunds/claims.ts`, `eventBookingRefundOpenSql`; as first built
  it was any claim that held the order). With `refund_owed_amount` the screen says what a cancelled place's shortfall is now. Cancelled
  bookings were always in the answer; the SCREEN now keeps one with money owed in view (F1). W91b: each booking also
  says `order_number` ("PAD-10056"; null with no order), as does the booking a place cancel answers, so the owed bar's
  dialog names the whole order it speaks of.
- `GET events/today`: by the London day the event's stored digits show (`time/london-day-sql.ts`), with London's
  today from the database's clock (`LONDON_NOW_SQL`). `starts_at` is London wall-clock digits labelled UTC, as a
  session's times are; the old read already took the digits as UTC, so no answer changes. What is closed is the
  dependence on anything but the stored digits and London's clock (tested on three connection time zones).
- **The three flags hold the event first (row 15; W48 review L2).** Check-in, its undo and a waiver each lock their
  attendee's event `FOR SHARE` in a statement of their own before their guarded statement
  (`HOLD_EVENTS_OF_ATTENDEES_SQL`). Their guards read the event (cancelled, its date, its extra waiver's version)
  and the event booking, which are other tables' rows. A place cancel, the whole event's cancel, a sale and an edit
  all hold the same row `FOR NO KEY UPDATE`, so each takes turns with a flag. Shared, so two flags on one event
  never wait for each other. On the customer channel the hold names the customer (W50a's rule).
- **Check-in, one or many** (`POST events/attendees/check-in`): the old single statement, which decides each
  attendee for itself; each outcome is answered as data, in the old words (the one step G write whose refusals are
  not thrown, because one press may check some in and refuse others). `admin/flag.ts` has `flagWriteMany` for it:
  the channel, the key and the permission as `flagWrite`, the hold, and one audit row for EACH attendee checked in.
  The attendees' rows are locked in id order first (W48 review L1). An attendee already checked in keeps their time.
- **Undo** (`POST events/attendees/:attendeeId/check-in/undo`; action `event_attendee.check_in_undone`, new): the
  place isn't cancelled and its booking is confirmed (the old undo checked only the place). Allowed on a cancelled
  event and after the window closes: the whole-event cancel refuses a booking with a checked-in place until it is
  undone.
- **Waivers** (`POST events/attendees/:attendeeId/waiver`): the methods from `waivers/methods.ts`; the extra waiver
  is signed against the event's current version, and a signature on an older version is not "signed" (it reads
  `older_version`, counts as outstanding and refuses a check-in). A waiver already signed (the extra one at the
  current version) keeps how and when. **The customer channel** (the rule only, no route): the signed-in customer
  signs, by `email_link`, the waivers of an attendee on one of their own event bookings, until the event has ended
  (`cancel-event.ts`, `ENDED_SQL`); never revokes. Someone else's attendee is answered as one that isn't there
  (W52a).
- A flag writes only what was pressed, so W54a's rule doesn't apply to these three.

**W35a's F5 in words of its own.** No refund on an event the club has cancelled, without Issue refunds, is refused
"The club has cancelled this event, so cancelling a place on it with no refund needs the Issue refunds permission."
(`EVENT_WHOLE_CANCEL_NEW_WORDS.noRefundNeedsIssueRefunds`; still a plain `FORBIDDEN`). The place cancel dialog greys
the choice with the same sentence.

**Words.** `EVENT_ADMIN_NEW_WORDS` (`events/admin-failure-messages.ts`): `cutoffEarlier`, `cutoffCleared`,
`attendeeChanged`, and the customer channel's three (four until W52a). Reasons: `EVENT_ADMIN_NEW_REASONS`.

Tests: `events/admin.test.ts` (every route: each refusal and constraint in its words; Q51's cases; the stale page;
the window's three states; London days on three time zones; an older extra waiver version; F1's and row 18's data;
the customer channel; the audit rows); `events/attendance-postgres.test.ts` (check-in, undo and a waiver against
step E's place cancel, the whole event's cancel and an edit, each way round, each with a control);
`replay/event-admin-replay.test.ts` (the 25 recordings: 17 exact, 8 with named differences);
`server/staff-app-helpers.test.ts` (the eight thin functions and the screens: F1, rows 18, 23 and 25, F5, Q51's
dialog, the stale page).

### W52a: the review's fixes, and Wayne's Q-a and Q-b (21 Nov 2026)

Brief W52a (W52 review S1, S2 and "For later" 1, 3, 4 and 8). No migration, no new route, no contract change.

- **Q-a: an event brought forward to before its cut-off, and the cut-off follows** (`catalog/events.ts`,
  `cutoffToKeep`, decided under the event's lock as Q51 is). With a place booked, an edit whose new start is earlier
  than the cut-off in force saves, and the row's cut-off becomes the new start: never earlier than it, and only in
  that case. Example: places sold under a cut-off of 14 June 18:00 on an event on 15 June 18:00; the event is moved
  to 14 June 09:00; the cut-off is 14 June 09:00. The cut-off box left as it was, or set anywhere from the new start
  on, is written as the new start (the table allows none after the start); an empty box stays empty (the start is
  the cut-off: Q43). A box set EARLIER than the new start is refused `cutoff_earlier`, with the new start as the
  earliest. Everything else in Q51 stands: the cut-off box can't be moved earlier, and a later date never moves the
  cut-off (Q-b: the dialog reminds staff). With no place booked nothing follows: the table's own rule, as before.
  The audit row's `before` and `after` show the cut-off both sides.
- **S1: the earliest time in the words can be typed in.** The refusal names the earliest cut-off rounded UP to the
  next whole minute when the moment has seconds (`upToTheMinute`), because the dialog's box holds whole minutes: a
  cut-off of 18:00:30 reads "6:01 pm", and 18:01 is accepted. The rule compares the moments as they are.
- **S2: the words follow what changed.** The cut-off box set earlier than it may be: Q51's words (`cutoffEarlier`).
  The event left with no cut-off and no date: the cleared words (`cutoffCleared`). A date brought forward on its
  own is no longer refused (Q-a).
- **The customer's waiver: someone else's attendee is answered exactly as one that isn't there**
  (`events/attendance.ts`): `NOT_FOUND`, `attendee_not_found`, "This attendee no longer exists.", whatever state
  that attendee is in, as W33 answers someone else's booking. `not_their_attendee` and its words are gone.
- **`refund_open` on the attendee list is the booking's own** (`refunds/claims.ts`, `eventBookingRefundOpenSql`):
  an open claim on the event booking itself, or an open Refund the rest on its order (an order claim of kind
  `refund_owed`: the money owed on an order is one figure, and R1 has already taken it down, so without this a
  place would read "settled later" while its refund is still being checked). Not another event booking's claim on
  the same order, a refund of the order's other lines, or a session booking's card part on the order's payment.
  The look that refuses a second refund (`openClaimHolding`) is unchanged: any of those still holds the order.

Tests: `events/admin.test.ts` (Q-a's cases through the route and `cutoffToKeep` on its own; a cut-off and a start
with seconds; someone else's attendee compared whole with a missing one; two event bookings on one order);
`events/attendance-postgres.test.ts` (the customer's answer in the race); `server/staff-app-helpers.test.ts` (the
dialog's two lines).

## Orders and fulfilment on the Worker; the labels; card money on the line its payment took (W53)

Brief W53 (G-plan 1.11, 1.12, 4.3; bugs GB14 and GB22; lead call L9; Wayne's Q40; the W35 audit's rows 4 and 26; the
W26 audit's rows 7 and 10; the W47 review's L1, L3 and L5; the W47r review's L3). Migration 033 is written, not
applied (below).

### The Orders page (`server/rules/orders/admin.ts`)

| Staff app function | Route | Level |
|---|---|---|
| `getOrders` | `GET orders` | Read |
| `getOrderLineItems` (gone at W91b, with its route; its read `listOrderLines` stays for the detail read) | ~~`GET orders/:orderId/lines`~~ (404) | Read |
| `getOrderDetail` (W91a: the panel reads this one) | `GET orders/:orderId/detail` | Read |
| `setOrderLineItemFulfilled` | `POST orders/lines/:lineItemId/fulfilled` | C |
| `getPaymentAttentionItems` | `GET overview/payment-attention` (unchanged; its read moved here from `bookings/admin.ts`) | Read |

- **GB14:** both reads need an active staff member. Named columns: every column the old `o.*` gave is answered. The
  line read no longer answers the four working columns the old function spread into its answer beside its add-on
  sentence (no screen's type had them).
- **GB22:** an order whose booking line's booking is at Payment needed is Needs action (the old read called it
  Complete), as is an order with money owed (since W47). Needs action wins over Upcoming.
  `ORDER_NEEDS_ACTION_SQL` is the one condition the status and the views both use.
- **The date range** is the old one: the order's `created_at` against the day's two ends read as UTC, now whatever
  the connection's time zone.
- **How it was paid, in words (L9):** the list answers `payment_method_label` beside `payment_method`. One label
  for each method the database allows (`ORDER_PAYMENT_METHOD_LABELS`). With no method recorded: "Store credit" when
  store credit paid for it (redemptions less reversals above £0), "Nothing to pay" when it cost nothing, else null.
- **The names and the two sentences** (`orderLineName`, `addonRefundSummary`, `eventCancellationSummary`) are the
  staff app's, word for word.
- **The fulfilled tick** is a level C flag (`admin/flag.ts`): the line's order held FOR SHARE first (the guard reads
  the order, another table's row: W48 review L2), then one guarded statement and its audit row
  (`order_line.fulfilled_set`: who, the line, its order, the state as set, which way, the key). Refused, either way,
  on a line that isn't a product (`not_a_product_line`), one with no fulfilment state (`nothing_to_fulfil`), a
  refunded one (`line_refunded`) and one whose order's payment failed (`order_cancelled`). An order still being paid
  can be ticked. The words are `ORDER_ADMIN_NEW_WORDS`.

### L9: a store-credit-only order records `store_credit`

`bookings/add-guest.ts`, `ownOrderMethod`: Add Guest's own order (a guest, or add-ons alone, with no card money)
paid by store credit alone records `payment_method = 'store_credit'`, where it recorded none. Orders written before
W53 keep their empty method and read "Store credit" by the label above. (A gift card with store credit still
records `gift_card`, as before; Q9's table says `split`: not changed here. W58b: changed, see below.)

### W58b: a gift card with store credit records `split` (W53 "For later" 2)

`ownOrderMethod` words a gift card as New Order does (`recordedPaymentMethod`, orders/place-order.ts): with store
credit or cash beside it, `split`; alone, `gift_card`. Add Guest's own order paid by a gift card and store credit
recorded `gift_card` (the old function's word) until W58b. A named difference in the booking replay.

### Q40: card money on the line its payment took

- **An order whose one card payment was its membership's own** (`money-left.ts`, `cardTookMembership`; a saved-card
  membership order with no remainder charge: store credit and a gift card covered the rest of the basket first, and
  the subscription's first invoice took what was left of the membership). A refund's card part is recorded on the
  membership's line first (`orders/refund-lines.ts`, `refundR1`), where it went on the lines in line order. Example
  (the W28 QA): a T-shirt and a membership with £50 store credit and £40 on the invoice read £40 back to the card on
  the T-shirt. Amounts and totals are unchanged. Every other order keeps line order.
- **A live booking's owed add-on lines go first** (`bookings/refunds.ts`), as a cancelled booking's did since W47:
  It already arrived "on the card" (`stampArrivedCard`) and Refund the rest to the card (`planOwedRefund`: the
  claim's card part names the add-on line with `addon: true`, and R2 records it there). The review's example: a seat
  £20 and a towel £5 on one £25 card payment; the towel is removed and its refund never arrives. Before, the £5 was
  recorded on the seat's line, and a later Cancel & Refund sent £15 to the card and £5 to store credit; now it is
  on the towel's line and the cancel sends £20 to the card. When nothing is owed any more the line is stamped
  (`stampWhenOwedSettled`, which now runs on a live booking too), also after Refund the rest to store credit.
- **Two card payments, a part arriving (W47 review L3): the choice is named, not asked for.** It already arrived
  "on the card" on a booking with more than one card payment answers `arrivedRecordedOn`: which payments the money
  was recorded against, in words (`arrivedRecordedOnWords`). The same words are in the answer's `warning` (after
  the short-of-card words when both apply), which the dialog already shows under the result, so the staff app
  needed no change. The rule's order decides (the owed add-on lines first,
  then the booking's lines newest first). A wrong guess can't send money twice: Stripe doesn't cap a refund, it
  refuses the whole request when it asks a payment for more than it has left, so that later card refund is refused
  and shows as money still to refund (W53a, W53 review L2). Each payment is named by what it took on the card, its
  order's card portion, not the order's total (W53a, W53 review L1).

### The labels (brief item 4): each case, before and after

An order's `payment_status` and a booking line's stamp are labels: no refund sum reads them. Each case below is in
`bookings/w53-labels.test.ts` unless another file is named.

| Case | Before W53 | After |
|---|---|---|
| W05h 2: Remove Guest to store credit | The credit was linked to the booking's own order, which read `partially_refunded`; the guest's order `refunded` | Linked to the guest's order; the booking's own order stays `paid` |
| W05h 3: a guest whose seat got cheaper (a cheaper Move) | Their line held more than the seat's price, so it was never found: their order stayed `partially_refunded` with all its money back | The line is the one their Add Guest wrote (`guestLine`, from `booking.guest_add`): stamped, order `refunded` |
| W05h 4: a dearer Move's own charge line | The newest small line on the booking, so it could be stamped in the guest's place | Never picked: a guest's own line is known; the price guess (kept for a guest with no `booking.guest_add` row) leaves out other guests' lines and a Move's or Settle's charge line |
| W05h 5: a cash guest refunded from another order's card | Their line read `credit`, though no store credit was given | `card` when the removal sent card money back |
| W05h 6: a shortfall settled later | The guest's line stayed unstamped, and their order `partially_refunded`, for ever | Stamped when Refund the rest or It already arrived leaves nothing owed; a store credit Refund the rest for one such guest is linked to their order |
| W26 audit 10: a cash part refund | The order stayed `paid` | `partially_refunded` (`CASH_HANDED_BACK_ON_LINE_SQL`: a cash order's booking line whose booking has a cash refund claim) |
| W47 review L5: a lapse keeps the guest's £20 and refunds the towels' £20 on the same order | `refunded` | `partially_refunded`: a cancelled booking's unstamped line that still holds seat money is counted (`bookings/lapse-sweep.test.ts`) |
| W32 "Noticed" 4: money owed after a refund failed, was refused or never arrived | An order read `refunded` with money still to refund | Never `refunded` while money is owed on the order, or on a booking with a line on it (`ORDER_MONEY_OWED_SQL`); every order of the booking is worked out again when what is owed changes (`recordBookingOrdersPaymentStatus`), and reads `refunded` once it is settled |

Not changed: Remove Guest's card refund still goes to the booking's newest card payment first, whichever order the
guest's seat was paid on (the plan's order, as it always was); only the labels above changed.

The status rule in one place: `money-left.ts`, `orderPaymentStatusAfterRefunds`. Whenever what is owed on a booking
changes, or cash is handed back, every order with a line for the booking is worked out again
(`recordBookingOrdersPaymentStatus`: R2, It already arrived, and a watched refund that fails later in
`refunds/refund-watch-settle.ts`); It already arrived on an order works that order out again
(`orders/refund-lines.ts`). The booking replay's golden files hold the old labels: each of the 30 that differ is
named in `testing/replay/booking-label-differences.ts` (`testing/README.md`, "The labels in the booking replay").

### The W47r review's words (item 7)

- **L1 and L6 were already done in W47r-a** (the held `payment_needs_action` line says a manager voids the invoice in
  Stripe; the README's line on the lone `paid` row). Checked, nothing to add.
- **L3:** a held retry's line gives the press's own reason before any run has looked
  (`memberships/retry-payment.ts`, `paymentRetryListedReason`: `paid_not_recorded`, `payment_processing`,
  `payment_needs_action`), where it read `waiting` ("may or may not have been charged") for up to 5 minutes. And the
  staff app's Resolve now line says "1 membership payment tried again ended as not taken (nothing was charged)"
  for a retry that ended not taken, where it counted it under "cancelled" (`frontend/utils/stuckList.ts`).

### Migration 033 (written, not applied)

`supabase/migrations/033_money_columns_numeric_10_2.sql`: fourteen of the fifteen plain `numeric` columns become
`numeric(10,2)`, with eight new checks; `promo_codes.discount_value` is left (a percentage for a percentage code).
The file stops, changing nothing, on any row that isn't pounds and pence or would fail a new check. Its header has
the lead's pre-check and after-checks. The saved schema carries it (`testing/README.md`, "Migration 033").

Tests: `orders/admin.test.ts` (the four views with money owed and a Payment needed booking; the filters; the
labels; every line kind's name and both sentences; GB14; the customer channel; every refusal of the tick, on and
off, and its audit rows); `orders/admin-postgres.test.ts` (the tick against a line refund, each way round, with a
control); `bookings/w53-labels.test.ts` (Q40 on a live booking, the two-payment arrival, every label case);
`orders/membership-refund.test.ts` (Q40 on an order); `testing/migration-033.test.ts`;
`replay/order-admin-replay.test.ts` (the six recordings: two exact, four with named differences);
`server/staff-app-helpers.test.ts` (the three thin functions and the screens).

### W53a: the review's fixes (21 Nov 2026)

- **Remove Guest refunds the payment that took the guest's seat first (W53 review S1; Wayne's Q40).** `planRefund`
  takes an optional `firstOrderId` (beside `addonsFirst`): that order's booking lines take its card money first, then
  the other lines newest first as before, then store credit. `removeR1` passes the order of the line R2 stamps as the
  guest's (`removedGuestLine`: their own Add Guest line; else W53's price guess, which finds the own order of a guest
  the old Add Guest added, Wayne 21 Nov), else the booking's own order (one of the original party). Every other caller
  passes nothing and plans as before. Alex and Sam on Alex's card, Bea on her own: Sam removed, £20 back to Alex's
  payment (it went to Bea's, the newest); Bea removed, £20 back to hers. The quote is only an amount, so it is
  unchanged; the card total the cards can take is the same whichever payment goes first.
- **The named choice (W53 review L1, L2):** each payment is named by its card portion (`loadOrderCardPortion`), not
  its order's total, and the last sentence reads "…a later card refund to that payment may be refused by Stripe and
  will then show as money still to refund." Stripe refuses a whole refund that asks for more than a payment has
  left; it doesn't cap it.
- **L3:** `arrivedRecordedOnWords`'s comment now sits on it, and `arrivedCardShortWords`'s on that.
- **L5:** `recordOrderPaymentStatus` and `recordBookingOrdersPaymentStatus` write only to an order reading `paid`,
  `partially_refunded` or `refunded` (`RECOUNTABLE_ORDER_SQL`); a pending or failed order is left alone.

Tests: `bookings/w53-labels.test.ts` (the review's example, the older of two, a guest added the old way, a guest's own
payment short of the seat, the card portion in the words, a pending and a failed order left alone);
`replay/remove-guest-payment-first-differences.ts` names the three booking replay scenarios whose refund now goes to a
different payment (`testing/README.md`).

## Membership plans and settings on the Worker (W57): the only level A work in step G

`catalog/plans.ts` (the presses and reads), `catalog/plan-stripe.ts` (the Stripe side: the records, S1, D2, S2, the
moves, a plan's own Stripe steps, reconcile's turns and the stuck list's lines), `catalog/plan-failure-messages.ts`
(the new words). Routes under `/api/v1/staff/`: `GET`/`POST catalog/membership-plans`,
`POST catalog/membership-plans/:planId/details` (also updateCatalogItemPrice's plan branch, as a price-only press),
`POST catalog/membership-plans/:planId/active`, `GET`/`POST membership-settings`, `GET membership-settings/quote`.
The three plan writes are gated by `plan_changes` (`plan-switch.ts`) before anything is read; the reads and the
settings are not.

**A price change (G-plan 4.4; GB1, GB2; Wayne's Q53: members move, shown first).**
- **D1** (one transaction under the plan's lock): Manage pricing; the old checks and words (and W53 L7's pounds and
  pence); the plan found; its stamp, for a details press (W54a: the seven columns the dialog sends back,
  `fieldsStampSql`, so an on/off press or a Sanity thumbnail doesn't refuse an edit; W57a: a Sanity republish does,
  as the webhook rewrites `name`, which is safe); not still being set up in Stripe;
  the details written (`plan.details_set`, before and after). When a price changes (as the old function decided: a
  price typed that differs in pence, or a stored price above £0 with no Stripe price yet): refused while another
  change on the plan is open (its record not done or failed, or its moves still inside their press's window); refused
  without the member count the dialog showed, or when it has changed (live = active or past_due with a subscription,
  on the changing frequency; no frequency counts as monthly, as the legacy route had it); then the record
  (`plan.price_change`, `started`, with the old and new prices, the product, and the count).
- **S1**: for a plan never set up, the product first (key `<changeId>:product`); then each new price (keys
  `<changeId>:monthly`, `:yearly`; `metadata.change_id`, `plan_id`, `frequency`). Refused: the record `failed`, the
  plan's price unchanged, Stripe's reason in words (anything made is archived as a plan step). Unclear: `held`.
- **D2** (one transaction): the plan's price and its new id together (the plan never names an archived price); each
  live member on a changed price locked (plan, then membership: LOCK_ORDER) and given a `price` step
  (`memberships/left.ts`, with W57a's `interval`: `month` or `year` from the member's frequency) with a
  `membership.price_moved` row; a plan step to archive each old price; `done`.
- **The moves** (the press): each member's step sent (read first; the one item switched with
  `proration_behavior: 'none'`; a membership that has ended here closes with no Stripe call; W57a, the W57 review's
  S1: a subscription Stripe shows renewing at another interval than the step's is never sent, since Stripe would
  restart its period and charge at once: refused for good, listed with Mark sorted, in words; the 20-minute check
  does the same). Answers "N moved, M still to move."
- **S2** (W57a, the W57 review's S2: not in the press). Reconcile archives each old price (read first) only past its
  step's window and only while no pending order names it (`orders.reader_payment.membership.stripe_price_id`;
  `planStepDue`). A sale that read the old price before D2 (saved card: T1 to the subscription; reader: T1 to the
  finalise after the tap) makes its subscription on it, still active, and its T2 then leaves that member's own move.
  Waiting for an order, the archive step isn't listed. Before W57a the press archived it at once and a reader sale
  tapped in between was refused at finalise and its tap refunded. (`failPriceChange` and `failPlanCreate` archive
  only prices nothing names.)
- **Reconcile** (after F's steps): a change held, or past its window with no `done`: the product's prices listed by
  `metadata.change_id`; all found: D2 and the sends; none or only some: `failed` (it never makes a price). Left moves
  are F's steps (sent past the window, refused for good listed with Mark sorted, checked 20 minutes after closing).
- **An order's T2** (`orders/finalise-order.ts`): a membership order takes its plan's row FOR SHARE first (before the
  order's lock: admin_row before order), so T2 and D2 take turns; a subscription made on a price D2 has since replaced
  gets its own `price` step (`followPlanPrice`). So every live member is moved once or listed.

**A new plan (GB20).** The row off sale and its record (`plan.created`) in one transaction; the product (made on sale)
and prices under keys from the plan's id; the ids written and the plan put on sale in one transaction. Refused for
good: `failed`; the row stays off sale with no Stripe ids and is left off every list (the Worker has no right to
delete a plan row); anything made is archived or taken off sale as plan steps. Unclear: `held`; reconcile finds what
was made (products and prices listed by `metadata.plan_id`) and makes what wasn't, under the same keys, then finishes.

**On and off sale.** On: refused while being set up, with no product, or while an off step's press may still be
sending it; Stripe's product put on sale first (read first), then the row, with a product step recorded `done`.
Off: the row first, then a product step left and sent. Live members are never touched. Every product step that closes
is checked 20 minutes later against the row (`checkProduct`): a late send that undid it is put right by a new step.
The fake refuses a subscription on an off-sale product's active price (Stripe's documents don't say; the lead checks
it in test mode).

**Membership settings (GB19, level B).** `GET membership-settings/quote` counts who becomes or stops being a Herd
member (the same rule as `refresh_herd_flags()`: every membership with no override, ended ones included). The press
confirms that count under the settings row's lock, sets the period and runs the refresh in one transaction, with a
`membership_settings.set` row.

**The stuck list** gains `plans` (a change held, a plan half made, a plan step left past its window or refused: that
one with Mark sorted, close kind `plan_step`) and a membership step kind `price` (`what: 'plan_price'`).

Tests: `catalog/plans.test.ts` (reads, settings, details, every refusal, the price change end to end with the three
invariants, held both ways, refused, a crash at each step, a move refused or unclear, the switch, Manage pricing,
create, on/off, the T2 hook); `catalog/plans-postgres.test.ts` (7 races on real Postgres);
`replay/plan-admin-replay.test.ts` with `plan-differences.ts` (`testing/README.md`).

## Words and small fixes, Q54, Q55, item 0; tests and tidy-ups (W58 + W59)

- **Q54 (Wayne, 21 Nov), `bookings/move.ts`:** a Move of a credit booking whose own membership has ended (not active,
  or past its last day today) and doesn't cover the new date takes a credit from the customer's current membership
  (quote_booking's pick) when that covers the new date, the band is credit-eligible for its level, and its period
  covering today has one left. Only then is the seat charged. C1 locks that period (LOCK_ORDER, after the sessions)
  before it counts. The booking moves to the new period and membership; the undo paths put back the old ones. Only an
  ended membership: nobody can spend its credit meanwhile, so an undo never finds it gone. `booking.move` gains
  `creditMovedTo`; the quote's seat gains `creditFrom` (the plan's name).
- **Q55, `orders/price-basket.ts`, `place-order.ts`:** `payment.useStoreCredit` (New Order's ticked line and the
  website's checkout): ticked, as much of the balance as the amount due leaves after the gift card, whole pennies;
  unticked, none; with an amount too, refused. `confirmed.storeCredit` is checked first (`store_credit_changed`), and
  the order's write always takes the quote's `storeCreditApplied`.
- **Item 0, `catalog/plans.ts`:** a price change on an off-sale plan with members on the changing price is refused
  (`off_sale_with_members`): Stripe won't move a subscription onto an inactive product's price.
- **Audit rows.** `booking.settle`, `booking.guest_add` and `booking.move` rows are written by the press that started
  the change, including presses later undone (a declined card, a refused first refund part, a reader cancel): pair a
  row with the `reader_payment.cancel` or `booking.refund_finished` (`outcome: 'put_back'`) row of the same flow or
  claim to tell an undone press from one that stands. A finished claim's row carries `refused` (Stripe's reason)
  whenever Stripe refused a card part, the first one included (W26a review L4); a part never sent carries none.
- **The flow undo's store credit** names the staff member whose press undid it (`staff_id`), none for reconcile.
- **W59:** one half-penny helper (`orders/amounts.ts`); LIKE searches escape `%` and `_` (`admin/like.ts`); calendar
  days checked in the step G reads; the gift card list capped at 500, with `reactivate_refused`; customers' field
  lengths; the fake keeps `cancel_at_period_end`; the scheduled run's log names every outcome; `w05c` / `w05d` sweep one
  family at a time (`testing/replay/families.ts`); PGlite's own timer warning kept out of the logs
  (`testing/quiet-pglite-timer.ts`).

## The rest of W58 + W59's list (W58b)

- **A refused price move whose membership has ended (the lead's item 2), `memberships/left.ts`:** closes itself `done`,
  nothing sent and Stripe not asked (`ENDED_HERE_REFUSED_DETAIL`), as a left one does: reconcile closes each every run
  (`endedRefusedPriceMoves`, `closeEndedRefusedPriceMove`, under the membership's lock), and the 20-minute check closes
  one it finds as the newest wish (its own closing then has its check).
- **Off-sale words (item 3):** a refused price move on a plan off sale now reads `LEFT_STEP_WORDS.price.refusedOffSale`
  ("Put the plan back on sale first…"). `OPEN_STEPS_SQL` reads `plan_off_sale`; `OpenStep.planOffSale` only when true.
- **Undo words (the W45 audit's row 30):** a cleared cancel date's step has `LEFT_STEP_WORDS.undo` (left, refused, and
  `ended` when Stripe has ended the subscription: the `refused` row carries `ended: true`). An undo whose membership
  was refunded meanwhile is settled `checked` by its check (W40c review L5).
- **A refunded membership's subscription Stripe can't find (row 26):** its `refused` row carries `missing: true`, and
  the list says `MEMBERSHIP_REFUND_WORDS.cancelMissingListed`.
- **Payment date changes (rows 38, 42):** a move the check never sent (W41a B1)
  marks its `refunding` row `notSent`, the list words it so (`PAYMENT_DATE_NOT_SENT_STUCK_WORDS`), and the record says
  the check's own sentence (`PAYMENT_DATE_NEW_WORDS.recheckFailed`).
- **One failed refund counted once (the W35 audit's row 32), `orders/reconcile.ts`:** the late path that meets a
  compensation's watched refund answers `settled_elsewhere`; the watch's item is the one "left for a person".
- **A key stuck in progress (row 7), `server/http/idempotency.ts`:** a key still `in_progress` more than
  `KEY_STUCK_MINUTES` (5) after it was claimed answers CONFLICT with `reason: 'key_stuck'` and `KEY_STUCK_MESSAGE`
  (close and check), never "press again".
- **The cancel undo's add-on credits (row 8), `bookings/refunds.ts`:** taken back only while the membership still has
  them (`PutBackBlocked` otherwise): the blocked words, where migration 025's check made it fail.
- **Remove Guest's quote** carries `withheld` (what the 24-hour rule kept back) only when it kept something.
- **Events (W52 "For later" 3, W52a "Noticed" 1, 2):** a capacity or price past what the columns hold has plain words;
  the details answer carries `cutoffFollowed: true` when the cut-off followed an event brought forward (Q-a).
- **The money left on a booking (W50 "For later" 4), `bookings/money-left.ts`:** one statement
  (`BOOKING_MONEY_LEFT_SQL`) with the same subqueries and the same sums; the booking replay holds it to the four reads
  it replaced on every end state.
- **A watched payment's `expired` row (W47b "Noticed" 2):** written under the payment's lock, only while still due.
- **Named, left as they are (W53 review L4, L6):** the bookings list's "how it was paid" is the earliest booking line
  whose order recorded a method, as the old reads chose it, so a credit booking whose guest paid by store credit reads
  `store_credit` since W53 (as cash and gift card guests already did); Refund the rest as store credit with one
  removed guest waiting links the whole credit row to that guest's order (one row for one press; labels only).

## The webhooks off the service-role key; the money watches (W66 + W67, step H)

- **Stripe's webhook (H8, N1), `app/api/stripe/webhook/database.ts`:** the event's row (`claim`, `outcomeOf`,
  `recordOutcome`, `recordError`) and the four membership functions (`membershipFunctions`) on the Worker's own
  connection, opened once per event after the signature check. The same statements in the same order with the same
  answers as through Supabase's client: each its own statement, no Stripe read inside a transaction, the function
  locking the membership as before. An error leaves `detail` as it was. `testing/webhook.ts` is now this very store with
  a record of each function called. Tests: `dispatch.test.ts` and `idempotency.test.ts` on PGlite with the live schema;
  `route-postgres.test.ts` races the route against reconcile on one membership, both ways round.
- **Sanity's webhook (H7, Q57), `catalog/sanity-sync.ts`:** one transaction per document (`INSERT … ON CONFLICT` on the
  item's unique Sanity id); a new row arrives off sale, whatever its kind; no Stripe product made or renamed for anything
  but a membership plan, whose product is made under `<planId>:sanity-plan-product` after the row's transaction and
  renamed on every publish; a delete takes the item off sale with `catalog.active_set` (an event: `event.active_set`) by
  the system as `sanity`, and a plan through `takePlanOffSale` (the plan switch's own "off", extracted from
  `setPlanActive`), which keeps it on sale while a price change is open (`catalog.sanity_delete_refused`, answered 200).
- **The key guard, `server/no-service-role-key.test.ts`:** no code names `SUPABASE_SERVICE_ROLE_KEY`, and only
  `lib/supabase/client.ts`, `server.ts`, `middleware.ts` and `server/auth/customer.ts` load a Supabase package.
- **A compensation's refund past its key's life (W35 row 29), `orders/membership.ts` `refundOnce`:** inside
  REFUND_KEY_LIFE_HOURS (23) of the step's newest key, as before. Past it, the payment's refunds are read first: one the
  step made (`metadata.refund_key`) and Stripe accepted is the step's; only failed ones are a definite failure for a
  person, never sent again; none: a new key `<orderId>:<step>-<attempt>` recorded first (`order.refund_attempt`, under
  an advisory lock), then sent. Every attempt carries the step's own `refund_key`.
- **A late payment's `charge_already_refunded` (W35 row 30), `reconcile.ts` `settleAlreadyRefunded`:** the payment's
  refunds read; covered: confirmed, and the path's own refund watched; not covered: `failed`, listed with the figures.
- **H14:** the late path meeting a compensation's watched refund that failed reads that watch in the same run
  (`WATCH_OF_REFUND_SQL`), so its failure is listed at once.
- **L-new (L-H14), `memberships/frequency-check.ts`:** the scheduled run alone (`readIntervals`) reads each live
  membership's subscription once a day (MAX_FREQUENCY_READS_PER_RUN a run, `membership.frequency_read` notes what a run
  read) and lists a row whose `billing_frequency` isn't Stripe's interval once (`membership.frequency_mismatch`; the
  run's item `membership_frequency_mismatch`). Read only.
- **Item 0 (W65b's leftovers):** the five R1 scenarios rebuilt as lost route answers and renamed; thirteen scenarios
  that had become another's press and fault taken out with their recordings (briefs/W66-logs/item0-duplicates.md); G
  invariant 7: a payment date move charged once.

## The W66 review's fixes, Q61 and Q62 (W66a, step H)

- **Membership functions inside a transaction (F1), `app/api/stripe/webhook/database.ts`:** `membershipFunctions` runs
  each call in `db.transaction` (one statement), so Postgres ends it at the lock or statement limit (5 or 8 s) before
  the client's 10 s, and a call answered as failed never lands later. "Try the payment again now" uses it too
  (`membershipRpc` is gone).
- **A plan's Stripe product (F2), `catalog/sanity-sync.ts`:** made with the name and metadata only, then the name and
  picture sent as an update; a key refused for other parameters (`idempotency_error`) means it was made: found by
  `metadata.sanity_id`.
- **A Sanity delete of an item already off sale (F6)** writes nothing, a plan's too.
- **Sanity's signature (F7), `app/api/sanity/webhook/route.ts`:** refused when signed more than 5 minutes ago (`t=` in
  milliseconds, as Sanity sends it, or seconds), and compared with `crypto.timingSafeEqual`.
- **The frequency reads (S2, F3), `memberships/frequency-check.ts`:** the list of reads due looks back 48 hours, once;
  a list that can't be read is none this run; a membership Stripe gives no clear answer about is noted (`tried`) and
  waits behind the others.
- **Q61, `catalog/items.ts` `PRICED_SQL` and `catalog/plans.ts`:** on sale is refused (`price_not_set`, "Set its price
  first.") while the item has no price; off never is. A public service type is priced by its bands, so it needs none.
- **Q62:** a listed mismatch is a line on the stuck list's `steps` (`what: 'frequency_mismatch'`) with Mark sorted (close
  kind `frequency_mismatch`: a `sorted` row on the membership and an `order.close` row on `membership_frequency`). It
  goes by itself when the membership is no longer live with that subscription and frequency. Marked sorted and still
  wrong at a later day's read, it is listed again.
- **G invariant 7 (F4):** also at most one key per change row. **The key guard (F5):** no `npm:@supabase/` alias, and
  `process.env[…]` by a plain name only.

## Step H's leftovers (W68)

- **Words (H3).** The legacy catalogue routes' object of words is gone: its six sentences still answered are with the
  functions that answer them (`CATALOG_ADMIN_WORDS`), the other 20 are nowhere. The old screens' states are gone from
  the stuck list and the close (`old_rollback`, `rollback_started`, `not_started_here`; live had none), with every check
  of the old rollback's mark on an order (`orders.reader_payment.rollback`, which only the old code wrote). A pending
  order, flow or payment date change with no mark of the Worker's is still never acted on and still listed, as
  `unexpected_state` ("tell a manager"); a payment date change keeps its Close.
- **A switch kind off refuses or pauses (H5; lead call L-H3).** The two kinds whose "off" did the work another way:
  `card_moves` (a card save is refused, and W68a its setup intent before any tap; an order's T2 saves no card and says so,
  and W68a a finalise pressed again still says so, looked up from T2's rows) and `lapse_sweep` (lapsing pauses).
  Every gated route has a test of its own with its kind off, for each way its money can go (W68a).
  **Runbook: `lapse_sweep` off pauses lapsing; fix forward.**
- **The one-off session (H12; Wayne's Q58).** `GET sessions/one-off/quote` answers the band the day's windows give the
  time, and the price a person (public) or the size-group prices (private). The quote and the press share one function
  (`sessions/admin.ts`, `oneOffSession`), and the press runs it again under the band guard: the stamp it sends must be the
  one the session would be made with now, or it is refused `changed_since` and nothing is made. W68a: the quote also says
  when another session that day had its band set by hand (`othersSetByHand`), a note that is not in the stamp.
- **`service_types.price` (H10)** is read and written by nothing: the service types read no longer answers it, and
  `POST catalog/service-types/:id/price` is gone (W68a; no screen called it): a public type is priced by its bands, a
  private one by its tiers.
- **Migration 034** (`034_step_h_leftovers.sql`, applied by the lead once the W68 Worker is **live**: `GET /api/test`
  answers 404; with nobody pressing and not on a 5-minute mark: its first statement locks the three busy tables NOWAIT, so
  one in use fails it with nothing changed): an `audit_log (action, entity_type, entity_id)` index; the duplicate email index, `membership_credit_period_balances`, `service_types.price`,
  `parity_log` and its purge, `membership_period_for` and `lapse_sweep_expired_bookings` dropped; the nightly job names
  `AT TIME ZONE 'UTC'` for its session times (H11). Applied live 23 Nov; the saved schema was refreshed
  with it at W70a. A Worker revert to before W68 needs the column back first (the file's ROLLBACK). **Never run 028's
  Down after 034** (the hourly job would call the dropped function).
- **`/api/test`** is deleted (H6), and held by `testing/removed-code.test.ts`.

## Next.js and the runtime date (W69, step H)

- **`middleware.ts` keeps its name (Wayne, 23 Nov 2026).** Next 16 calls the file `proxy.ts`, and prints a deprecation
  warning on every build. A `proxy.ts` can only run on the Node runtime, and OpenNext 1.20.12 builds that for Cloudflare
  as "experimental in cloudflare, and not officially maintained by OpenNext maintainers"; Next's own upgrade guide says to
  keep `middleware` for the Edge runtime. **Rename it when OpenNext supports `proxy.ts` on Cloudflare** (its build then
  prints no such warning): `git mv`, the export `proxy`, the two file lists that name it (`refunds/claim-writers.test.ts`,
  `testing/removed-code.test.ts`), `web/CLAUDE.md`, and `lib/supabase/middleware.test.ts`, which holds that there is none.
- **What it does, held by `lib/supabase/middleware.test.ts`:** it runs on every path but Next's static files, the image
  route, the favicon and pictures, so on **every API route, the staff API too**. Without a Supabase cookie (the staff app
  never sends one) it makes no call and sets nothing. With one, it reads the user; an expired session is refreshed once,
  for the browser and for the page.
- **`compatibility_date` 2026-11-03** (was 2024-11-21), in `wrangler.jsonc`: the newest date our own `workerd` runs, so the
  built Worker was run at it locally, one action of each kind, against the old date. The flags in between, one by one, are
  in the staff app repo's `briefs/W69-report.md`. Not taken: 2026-11-17 (`new_module_registry`, `enable_request_signal`,
  `pipe_to_backward_propagation`, `cache_option_preserves_cache_control`) and later. Raise it only with a brief: the runtime
  changes under every route. `server/scheduled.test.ts` pins the date and the flags.
- **One old behaviour kept by its flag: `disable_nodejs_process_v2`.** postgres.js ends a request's connection by closing
  the socket while its read waits, and the read's rejection has no listener. It harms nothing and has always happened, but
  with the fuller `process` (default from 2025-09-15) Next's `unhandledRejection` listener hears it: an error line in the
  Worker's logs for each connection closed, one or more for every request that used the database. Drop the flag when postgres.js ends its sockets quietly.
- **`@react-email/ui` carries its own `next` (16.4.1), left as it is (lead call L-H13).** `npm ls next` lists it beside our
  16.4.5. It is a development dependency only (the email preview tool): nothing of `react-email` is in OpenNext's output or
  the Worker's bundle. `npm audit` names it; it goes when `@react-email/ui` next moves.

## The step H audit's fixes (W70a, step H)

- **A Sanity delete acts on the signed body's `_id` alone (the W70 audit's L1), `app/api/sanity/webhook/route.ts`:** the
  headers aren't signed, so one naming another document is refused (400), and so is a body naming none. A 400 is never sent
  again, and shows in Sanity's attempts log.
- **A plan deleted in Sanity that a price change kept on sale (L2), `catalog/sanity-sync.ts`:** its
  `catalog.sanity_delete_refused` row is a line on the stuck list's `plans` (`what: 'sanity_delete'`, the plan's newest
  refusal) with Mark sorted (close kind `sanity_delete`: a `sorted` row on the plan naming the refusal, and an `order.close`
  row on `sanity_delete`). It goes by itself once the plan is off sale, or has been taken off sale since
  (`plan.active_set`). Nothing here changes the plan.
- **Only `app/api/v1/` and the two webhooks (L4):** `server/api-allowlist.test.ts`.
- **The sweep's exceptions name what they let through (L5), `testing/replay/invariants.ts`:** each lists its exact breaches
  (the PaymentIntent with them), each let through once; `testing/sweep/exceptions.test.ts`.
- **Words (W68a noticed 1):** no sentence staff see names the old screens. A card-save's refusal before the tap comes back
  as data in the staff app (noticed 2).
- **The saved schema has 034 (S2).** A test's `audit_log ORDER BY at` breaks its ties by `ctid`, the order the rows were
  written (`testing/audit-order.test.ts`), and a test that means one row finds it by what it says.
- **ORDER_SWITCH in the tests (noticed 3), `testing/sweep/booking-presses.ts` `holdSwitch`:** presses that overlap end in
  any order and leave the switch as the test set it (`testing/sweep/switch-held.test.ts`).
- **Rule tests for rules only a recording, or nothing, held (S1):** a to i, and the decisions W64's table left out because
  the old code and the Worker agreed; the table is in the staff app repo's `briefs/W70a-report.md`.

## The step H QA run's fixes (W70b, step H)

- **Where a booking's money came from (QA1, QA4), `bookings/money-left.ts`:** a gift card and store credit count for what
  they paid of the booking's SEAT lines, order by order, as the card's does: an order's card first, then its gift card,
  then its store credit, each up to what is left of its seat lines; what they paid for an add-on or a product is not seat
  money. Money with no order (Move, Settle, a card or reader Add Guest) counts whole, less what that Add Guest's add-ons
  cost above its order's card money. The parts still add up to what is left, so Q26's cash is what was paid in cash.
  Example: seats £40 and an add-on £5 on one £45 order, all store credit, and a guest's £20 in cash: £40 and £20 (it read
  £45 and £15, and £5 of the cash could not be handed back). Nothing else reads the parts' gift card and store credit.
  What goes back as store credit: W70c, below. Rule tests: `bookings/w05-rules.test.ts`, "W70b".
- **A plan price change's D2 and a payment date change never deadlock (W70a noticed 1), `catalog/plan-stripe.ts`:** D2
  locks the plan, then the live members, and only then writes the plan's new price id (UNIQUE, so it takes the plan's row
  FOR UPDATE, which an order line naming the plan waits for); and it runs once more after a deadlock, as the undo does.
  `catalog/plans-postgres.test.ts`, both ways round.

## Q63 and W70b's leftovers (W70c, step H)

- **Q63 (Wayne, 23 Nov 2026): money given back as store credit comes off the store credit part first, then the gift
  card,** so the cash paid stays available to hand back as cash. `bookings/money-left.ts` (`given`): the store credit of
  the booking's finished Part refund, Remove Guest, cheaper Move and Refund the rest claims, less what was an add-on's.
  Not a cancel's, nor what came after one: a cancelled booking keeps its price paid, so its figures stay as they were.
  The card's part is as before; cash out never passes cash in (Q26, Q42, `cashLeftOn`). Examples: seats £40 in cash and a
  guest's £20 on store credit, the guest removed to store credit: £40 cash (it read £20 and £20). The QA booking with £20
  part refunded to store credit: £20 and £20 (it read £40 and no cash). A refund made by the old code, before W21, has no
  claim and is not counted. Rule tests: `bookings/w05-rules.test.ts`, "W70c (Q63)".
- **A payment date change's finish runs once more after a deadlock (W70b noticed 4),** `memberships/payment-date.ts`
  `finishPaymentDateChange`, as a plan price change's D2 does: never inside a caller's transaction; a second one is held
  for reconcile. `memberships/payment-date-postgres.test.ts`, with a real deadlock.

## Step H's last QA findings (W70d, step H)

- **Seat money that is owed comes off the store credit part first too (W70c noticed 1),** `bookings/money-left.ts`
  `loadBookingMoneyLeft`: while a card refund is owed (it never arrived, and has not yet been given by Refund the rest or
  found by It already arrived), what is owed for seats is taken off the store credit part, then the gift card's, exactly as
  Q63 takes what was given back as store credit. It is already out of `left`, so until W70d it came out of the cash part
  and the cash a Part refund could hand back read low until the money was settled. The add-ons' share of what is owed is
  not seat money and is left out: it is what the removed add-on lines whose card refund never arrived are still short of
  (`OWED_ADDON_LINES_SQL`, moved here from `refunds.ts`, which reads it as before). Example: seats £40 in cash, a guest's
  £20 on store credit, a guest's £20 on a card; the card guest removed to the card and the refund never arrives: £20 card
  and £40 cash, £40 of it to hand back (it read £20 card, £20 store credit, £20 cash, and £20 to hand back), and the same
  once Refund the rest has given the £20. A cancelled booking with money owed reads the same way (no Part refund there:
  only its words change). Cash out never passes cash in (Q26, Q42, `cashLeftOn`). Rule tests:
  `bookings/w05-rules.test.ts`, "W70d".
- **The staff app's two screen fixes (QA5, QA6)** are held in `server/staff-app-helpers.test.ts`, "W70d": the Bookings
  calendar takes the new bookings and its new read of the sessions together, so a session window never shows a new
  bookings list beside the session's old count; and Add Guest can't be pressed while the customer's credits and member
  prices are still being read.

## The cash cap's last low cases: Q26 amended (W70e)

Wayne, 24 Nov 2026 (`briefs/W03-decisions.md`, "W70e"; W70d noticed 1, 2 and 4).

- **Q26 amended,** `bookings/money-left.ts` `cashLeftOn` and `CASH_SQL`: the cash a booking refund may hand back is the
  lower of (a) what is left on the booking (`left`) and (b) the cash paid on the booking less the cash already handed
  back. It is no longer held to the cash part of what is left (`parts.cash`), which reads low whenever money that isn't
  cash has gone back or is owed and there is no store credit or gift card part to take it off. The parts are as they were
  and still add up to what is left, so `cashLeft` can be more than `parts.cash`. Never below nothing; never more cash out
  than cash in. Q42 (an order's cash, `orders/refund-lines.ts`) is unchanged.
  - Cash paid: the cash on the booking's own orders, as before (per order paid in cash or split with no Stripe payment,
    the smaller of its cash part and the seat money its lines hold), **and the cash a dearer Move took** (W70d noticed 4).
    A Move's cash has no order (Q36), but the Move's own row says it (`booking.move`: `method` 'cash' and `toCollect`),
    written in the Move's one transaction. A card or reader Move's row is not read. Settle's cash is still left out.
  - Cash handed back: the cash Part refunds, as before, **and money owed that It already arrived recorded as handed over
    in cash** (below).
  - **A booking's cash and its order's cash are one pot.** Each order's cash part is first less the cash that order has
    already handed back some other way (`elsewhere` in `CASH_SQL`): by its own refund (a product on the same cash
    order, Q42), by an event booking it paid for, or by another booking with a line on it. Until W70e the cash part of
    what is left did this by arithmetic (the gift card and store credit were counted against the seat first); without
    that bound the same cash could go out twice. Example: a £20 seat and £24 of soap on one order, £10 gift card and
    £34 cash. The soap refunded in cash first leaves £10 of cash for the seat (not £20); the seat's £20 handed back
    first leaves £14 of cash for the soap, the rest of it to store credit. £34 out either way. Rule tests:
    `orders/refund-lines.test.ts`, "W70e".
  - Example (W70d noticed 2): seats £40 in cash, a card guest's £20 removed to the card, the refund never arriving (£20
    owed), no store credit or gift card: £20 card and £20 cash are left, and all £40 can be handed back in cash (it read
    £20), while owed and after Refund the rest gives the £20 as store credit.
- **Where the cap is read.** Only Part refund hands cash back on a booking (`refunds.ts` `partR1`: the limit for `cash` is
  `cashLeft`), and the figures route shows it. Refund the rest, Cancel & Refund, Cancel & return credit, Remove Guest,
  Remove add-on, a cheaper Move and the club's cancel take `card` or `credit` only, so none of them reads it.
- **It already arrived asks card / cash / another way** (`contracts/bookings.ts` `owedArrivedInputSchema`; `refunds.ts`
  `owedArrived`). `cash`: the money owed was handed over the counter. Nothing is recorded on a line, as another way; the
  `booking.refund_owed_arrived` row says `arrivedOn: 'cash'`, and it counts as cash handed back. It records what
  happened, so it is never refused for being more than the cash paid: the cash left then reads nothing, and stays
  nothing until more cash than that has been paid. A row with no `arrivedOn` (another way, or written before W70e) and a
  card row are not cash. W70c's example (seats £40 cash, a guest's £20 store credit, a card guest's £20 owed) settled in
  cash: £20 to hand back (£40 paid less £20 handed back); another way: £40 (it read £20, W70d noticed 1); on the card:
  £40, unchanged. An order's It already arrived keeps its two choices.
- **The words** (`bookings/failure-messages.ts`): "Only £X of cash recorded on this booking can be handed back…" and "No
  cash recorded on this booking can be handed back…", where they said "on this booking's orders" (a Move's cash has no
  order).
- Rule tests: `bookings/w05-rules.test.ts`, "W70e"; the staff app's choice and words, `server/staff-app-helpers.test.ts`
  and `server/staff-app-orders-page.test.ts`, "W70e".

## Cash back follows one rule everywhere (W70f)

Wayne, 24 Nov 2026 (`briefs/W03-decisions.md`, "W70f"; W70e unsure 1, noticed 1 to 3). Released with W70e.

- **A Settle's cash is cash paid on the booking,** as a Move's (`bookings/money-left.ts` `CASH_SQL`, `settled`): the
  Settle's own row (`booking.settle`: `method` 'cash' and `toCollect`), written in the Settle's one transaction. Until
  W70f it could only go back as store credit. A Settle takes seat 1's stored price and nothing else (its input has no
  add-ons, and an add-on is never part of a seat's stored price), so all of `toCollect` is seat money paid in cash; with
  a store credit or gift card part, `toCollect` is what was left after them. A card or reader Settle's row names its own
  method and is not read. Example: a member's seat on a credit and a guest's £20 in cash; the membership lapses and the
  member's £20 is taken in cash: £40 can be handed back (it read £20).
- **An order's It already arrived asks card / cash / another way too** (`contracts/refunds.ts`
  `orderOwedArrivedInputSchema`; `orders/refund-lines.ts` `orderOwedArrived`). `cash`: nothing on a line, the
  `order.owed_arrived` row says `arrivedOn: 'cash'`, and it counts as cash handed back on that order (Q42:
  `CASH_LEFT_SQL`). As on a booking it records what happened, so it is never refused for being more than the cash paid:
  the cash left then reads nothing. A row with no `arrivedOn` (another way, or written before W70f) and a card row are
  not cash. Money owed on an order comes from a card refund that never arrived, so an order paid in cash has none today
  and the choice changes a figure only on an order that somehow has both (the rule tests set the money owed by hand).
- **One pot, whichever is pressed first.** The order's side (`CASH_LEFT_SQL`) counts a booking's money owed handed over
  in cash (`booking.refund_owed_arrived`, W70e) beside its cash Part refunds, for each booking the order has a line for.
  The booking's side (`CASH_SQL`, `elsewhere`) counts the order's `order.owed_arrived` cash rows beside the order's cash
  refunds. Example: a £20 seat and £24 of soap on one
  order, £10 gift card and £34 cash, and a card guest's £20 owed on the booking. The £20 handed over in cash first leaves
  £14 of cash on the order: the soap gets £14 in cash and £10 as store credit (until W70f all £24: £44 out for £34 in).
  The soap first leaves £10 of cash for the seat.
- **An order takes off a booking's cash only up to that booking's cash that came through the order** (W70e noticed 2;
  `CASH_LEFT_SQL`, `seat`): the seat money the booking's lines on the order hold, as `CASH_SQL` counts it, add-ons left
  out (where that is more than the order's cash, the cash left reads nothing either way). A Move's and a Settle's cash
  have no order, so a booking can hand back more cash than came
  through its order; until W70f all of it came off the order and the order's other lines read low. The booking's cash
  counts against its order first, so cash out never passes cash in. Example: seats £40 and a £12 soap on one £52 cash
  order, moved for £11 more in cash, all £51 handed back: the soap can still go back as £12 of cash (it read £1).
- **Words.** No refusal sentence changed: the booking's two say "cash recorded on this booking" (W70e), which a Settle's
  cash is; the order's and the event's say "cash paid on this order", which reads right with cash handed over for money
  owed counted as handed back.
- Rule tests: `bookings/w05-rules.test.ts`, "W70f" (the Settle; the one pot in both press orders; the Move's and the
  Settle's cash not taken off the order); `orders/refund-lines.test.ts`, "W70f item 2" (the order's route and row); the
  staff app's choice, words and hint, `server/staff-app-helpers.test.ts` and `server/staff-app-orders-page.test.ts`,
  "W70f".

## Product categories as rows, galleries of pictures and videos (W72a)

Wayne's WQ7, WQ15, WQ18 and WQ19 (item 3); the lead's design, 24 Nov 2026 (`briefs/W03-decisions.md`, "W72a"). Nothing
here touches a price, stock or a sale. The Studio's side and the site's reads are in `studio/` and `web/lib/sanity/`.

- **A product category is a document in Sanity with a row of its own** (`product_categories`, migration 035: the
  document's id, its title, its order). Its publish makes the row or brings it up to date
  (`catalog/sanity-sync.ts` `syncSanityCategory`), in one statement on the document's id, so two deliveries make one
  row. No Stripe call and no audit row: a category's row is a copy of Sanity's content, as an item's name is.
- **A product's row holds its category's id, never a word or a title** (`products.category`, still text; the route's
  `categoryIdOf`). The webhook's projection is empty, so the document carries the reference's `_ref` and nothing else.
  A value that isn't a reference (the word `apparel` on a document from before W72a, published before its content
  move) is not written: the row's category is left as it is. The field there and empty clears it; the field not there
  leaves it, as before. So a renamed category is one row's change, and every product in it reads the new name on the
  next read. Example: "Apparel" renamed "Clothing": one `product_categories` row changes; no product row is written.
- **No foreign key.** Sanity's deliveries come in any order, so a product can arrive before its category. Such a
  product, one with none, and one still holding an old word are all "No category" to the staff app.
- **A category deleted in Sanity** has its row deleted, under the row's lock, unless a product row still names it
  (on sale or off). Then nothing is written, the delivery answers 200 with `kept: 'category_in_use'` and the number
  of products, and the log says what to do. Sanity itself refuses to delete a category a published product points to
  (the reference is a strong one), so this is a delete that reached here out of order, or a product row behind its
  document.
- **The staff app's reads** (`catalog/items.ts`). `GET catalog/product-categories` (`listProductCategories`; any active
  staff member): every category in its order, then by title, those with no order last. `GET catalog/products`
  answers the same columns as before, now by the category's own place (its order, then its title), then name; a
  product whose category has no row comes after the others. The customer channel's products read is unchanged (it
  answers the id; the site reads a category's title from Sanity).
- **The picture is the first PICTURE of a gallery** (`app/api/sanity/webhook/route.ts`, `firstPicture`, `thumbnailOf`).
  A product's and an event's pictures are a `gallery` of the Studio's `media` block (a picture, or an MP4 with its
  poster); the gift card has a Physical and a Digital gallery. The row's `thumbnail_url` is the first item that is not
  a video and has a picture file: a video is skipped whatever else it carries (the Studio keeps the picture of an item
  someone switched from Image to Video), and its poster is never used. The gift card: the Physical gallery's first
  picture, else the Digital one's. A gallery with no picture (empty, videos only, missing, or not a list) gives no
  thumbnail and is never an error. The other four types (service type, add-on, membership plan, session pass) keep
  `images`, read as before. The old `images` of a product, an event or the gift card is no longer read.
- **Not changed:** an add-on's category (one of its three words); what a new item arrives as (off sale, Q57); what a
  delete of an item does; the signature check.
- Rule tests: `app/api/sanity/webhook/route.test.ts`, the two "W72a" groups (a video-first gallery, a gallery of
  videos only, an empty one, the gift card's two galleries; a renamed category, a category deleted while used, a word
  or a title never stored, the order of both reads, the staff app's own function through the real route);
  `testing/migration-035.test.ts`; the staff app's page, `server/staff-app-product-categories.test.ts`.

### Migration 035 (written, not applied)

`supabase/migrations/035_product_categories.sql`: the table, row level security on, the Worker's role's rights, and a
comment on `products.category`. No product row is written. The saved schema carries it already (as 032's was), so the
lead applies it BEFORE the W72a Worker is pushed: the products read, the categories read and the webhook all name the
table.

### W72b: a product or an add-on with no price yet is read (24 Nov 2026)

W72a's report, "Noticed" 1 (Wayne's yes). An item new from Sanity arrives off sale with no price (Q57), and has none
until staff set it. The contracts of `GET catalog/products` and `GET catalog/addons` said `base_price` was always
text (`contracts/admin.ts`, `adminGetProductsOutputSchema`, `adminGetAddonsOutputSchema`), so wherever an answer is
held to its contract (tests, `next dev`; never live) the two reads answered 500 with such a row in the table. Now
`base_price` is text or null, as the member and sale prices already were, and the staff app's `ProductRow` and
`AddonRow` say the same. No rule, statement or screen changed: the pages already showed a dash for an empty price,
and New Order's pickers fell back to £0.00 until one is set. Nothing unpriced can be put on sale (Q61) or sold, as
before. Rule test: `catalog/admin.test.ts`, "W72b"; the webhook's own tests read such products with no price given
(`app/api/sanity/webhook/route.test.ts`, the categories' order).

## The shop's reads (W74a)

Wayne's WQ37, WQ40 and WQ41; lead call L13's customer channel gets its first reader. Reads only (`shop/`): nothing here
writes, and no price is decided here.

- **What the site is told** (`shop/reads.ts`). `readShop()` for a page (its own connection, no HTTP): the products on
  sale, the categories with one, the gift card types on sale. Each is joined to its Sanity document by its Sanity id; a
  row with none is left out. Rows are built field by field: never a stock number, never a Stripe id.
- **Prices for display** (`shop/display-prices.ts`) are all `variantPriceFor`'s. A product's is the lowest across its
  sizes, with `from` when they differ; the member price only when the product has one (W74b, below: only when a member
  pays less). The price before the sale is the
  same rule with the sale price taken away, given only when it is more: a size at its own override isn't reduced by the
  product's sale. Example: base £30, sale £20: £20, was £30, 33% off. A product shows a reduction only when every size
  at the price shown is reduced. Money is the database's text ("28.00").
- **Sizes** (`shop/size-order.ts`, `inShopOrder`): XXS to XXXL, then numbers ascending, then anything else in the order
  created. `available` is stock above 0; a product is sold out when no size is (WQ40), one with no sizes included, and
  it stays listed. The staff app's own order is unchanged (New Order preselects a product's first variant); W74b,
  below, gives the staff app this order too.
- **The gift card** (WQ41): the lowest preset on sale, null when none is. Custom amounts don't count.
- **The customer channel** (`catalog/items.ts`) now carries each variant's price override, its variants in the order
  they were made, and its products by the category's own place (W72a's "Noticed" 4). The staff channel is unchanged.
- **`GET /api/v1/shop/availability?product=`**: one product's sizes now, no sign-in, `no-store`; 400 for anything but a
  well-formed Sanity id (before any read), 404 for an unknown or off-sale product in the same words. The only public
  route (`server/api-allowlist.test.ts` lists it). There is no rate limit on it: the app has none.
- Rule tests: `shop/size-order.test.ts`, `shop/shop.test.ts`.

## A member pays the lower price; sizes in shop order for staff (W74b)

Wayne's WQ46 and WQ47 (24 Nov 2026), from W74a's report ("For the lead" 1 and 5).

- **WQ46: a member pays the lower of the member price and what a non-member pays** (`orders/catalog-price.ts`,
  `variantPriceFor` and `addonPriceFor`), for products and add-ons. What a non-member pays is as it was: a size's own
  price (its override), else the sale price, else the base; an add-on's sale price, else its base. Before, a member
  was charged the member price whenever one was set, so with base £28, sale £21 and member £24 a member paid £24
  against a non-member's £21. Now £21. With one of the two missing it is the other; at the same price it is that price.
  Prices are compared as pence, never as text. A sale below the member price is not a member's for a size that sells
  at its own price (nobody pays the sale for that size): override £35, sale £9, member £20 is £20.
- **What can't be sold is unchanged** (`variantPriceGap`, `addonPriceGap`): no price at all, or a member price only
  for a non-member.
- **Every caller follows from the one rule.** The staff quote and the order (`orders/price-basket.ts`: the system
  price of a product line and of an add-on line, on its own or on a booking), Add Guest's add-ons
  (`bookings/add-guest.ts`), the shop's display prices (`shop/display-prices.ts`) and the booking panel's add-ons
  (`shop/booking.ts`, a visitor's price: unchanged). Nothing else works one of these prices out: no statement and no
  database function reads `member_price` but to hand the column to this rule.
- **A line is member-priced, for a promo code that skips member prices, only when the member price is the lower**
  (`addonMemberPriced`, `variantMemberPriced`; Wayne, 27 Nov 2026, on this brief's review): a member's line at the
  member price, with that below what a non-member pays, or with no price for a non-member at all. Before, any member's
  line at the member price counted, so with the member price the same as the sale (£24 and £24) a member was refused
  a 10% code a non-member got, and paid £24 against £21.60. Now the code comes off both. A member who pays the sale
  price because it is lower gets the code too. A seat and an event place already counted this way (only when the
  member's price is less).
- **The shop shows a member price only when a member pays less** (`shop/display-prices.ts`, `memberPrice`): what a
  member pays, given only when that is below the price beside it, or when there is no such price (only a member can
  buy it). So "Member from £X" is never a price that is no lower: £21 with a member price of £24 shows £21 alone. A
  product's is the lowest a member pays for any size, held to its From price the same way. The website needed no change.
- **The staff app's screens** fill a line's Price box themselves and send it; with Manage pricing a sent price that
  isn't the system price needs a reason. Their copy of the rule (`frontend/utils/catalogPrice.ts`, used by New Order's
  product and add-on lines and by Add Guest, with their "Member price applied" note) is held to this one by
  `orders/catalog-price.test.ts`, price by price.
- **WQ47: a product's sizes in shop order for staff too** (`catalog/items.ts`, `listProducts`): both channels read a
  product's variants in the order they were made and are given them by `inShopOrder` (S, M, L, XL; the staff read was
  by the size's text: L, M, S, XL). 2XL has XXL's place and 3XL has XXXL's (`shop/size-order.ts`). The staff app sorts
  nothing itself, and New Order starts a product's line on the read's first variant, so on the smallest size.
- Rule tests: `orders/catalog-price.test.ts` (the rule; the screens' copy), `orders/price-basket.test.ts` "WQ46"
  (the quote, a sent price, the promo code, the shop against the quote), `orders/place-order.test.ts` "WQ46",
  `bookings/add-guest.test.ts` "WQ46", `shop/shop.test.ts` "WQ46", `shop/size-order.test.ts` "WQ47",
  `catalog/admin.test.ts` "WQ47" (the read's order; the screens).

## Several bookings, events and gift cards in one basket: the shape and the quote (W86b)

WQ110-WQ116 and the W86a plan (staff app repo, `briefs/W86a-plan.md`), lead calls L1-L7. The quote prices lists; the
order still places one of each until W86c.

- **The shape (`contracts/orders.ts`, `orders/basket-lists.ts`).** Each kind comes as its old single field (`booking`,
  `event`, `giftCard`, `payment.giftCard`: what the published staff app sends) or as its list (`bookings`, `events`,
  `giftCards`, `payment.giftCards`), never both (`basket_shape_conflict`). `basketLists()` turns either into lists, and
  the rules read only lists. `replacesMembershipId` is the basket's (L3), read from a booking's
  `cancelExhaustedMembershipId` too (two different ones: `replaces_membership_conflict`). Caps (L1): 10 bookings, 10
  events, 10 gift cards bought, 10 used, 30 product lines, 20 add-ons on their own (`basket_too_large`). Both refusals
  come before anything is read, in the quote and the order alike. Every line may carry a `lineId` (64 characters),
  echoed on its quote and its problems.
- **The facts (`orders/load-basket.ts`)** are still ONE statement: the bookings and the events are `jsonb_to_recordset`
  of the basket's lines (with their place), so each session has its own `quote_booking`, private tier, `plan_seat_terms`,
  day check and start, and each event its own `quote_event` and block reason; presets, types, gift cards used, the
  memberships and passes named are read by id. For a booking on `auto` it also reads the customer's own membership
  (their newest active one with a level, the one quote_booking prices by) and their usable passes, soonest to expire
  first. `facts.sessions[i]` and `facts.events[j]` stand beside the basket's own lists, null where nothing was found.
- **`priceFromFacts` over lists (`orders/price-basket.ts`).** Every section runs over its list in basket order, so a
  basket of one of each is priced and refused exactly as before (no recording moved). Every line's problems are
  collected (the old checks stopped at the first bad product or add-on), each naming its line (`line: { kind, index,
  lineId }`; an add-on on a booking is its booking's, a gift card used is `gift_card_used`); the first is still the one
  the order refuses with, because the sections keep createOrder's order (every quantity before every line).
- **Session credits (W86a plan 2.1, WQ112; `seatCovers`).** Staff-named sources first, in basket order, each drawing on
  what the bookings before it left: two bookings on a period with one credit left refuse the second
  (`insufficient_membership_credit`), and the same for a pass's sessions and for a membership or pass bought in this
  order (as many bookings as it has sessions). On `auto` (the website's only value) the Worker chooses, earliest session
  first (its start, then basket order): the customer's own membership, then their own passes, soonest to expire first,
  then the membership bought here, then the pass bought here, else paid; only a public seat a credit can cover (a Core
  credit is never on Peak, which is paid at the member price). Each seat answers `creditFrom` (`{ kind, id }`, id null for
  one bought here), the totals `creditsUsed.sessions`. A paid seat on `auto` is at quote_booking's price, as a staff
  `paid` seat is (a membership bought here gives seat 1 its terms only when it covers it).
- **WQ113: a membership bought in this order gives the member price on products and add-ons** at once (the system price
  and the promo's member-price flag both follow); add-on credits stay Herd-only. **For a basket sent in list form only,
  until W86d** (Wayne, 29 Nov): the published New Order fills its price boxes at the non-member price and sends them, so
  beside a new membership a Manage pricing press would be refused for want of a reason, and anyone else's box would show
  a price it isn't charged. `sentAsLists()` decides it; the order passes it to `priceFromFacts` (`listForm`), since T1
  reads the lists turned back into single fields. W86d sends lists and counts the membership in its price boxes.
- **Across the lines:** one booking a day: the later of two on one London day in the basket is refused
  (`duplicate_day_booking`, WQ116); the same event twice is refused on the later line (`event_twice`, L2); stock of one
  variant across lines refuses each line that goes over, with `available` (what earlier lines leave); add-on credits are
  shared across every booking's add-ons.
- **The promo (L4):** the first booking and event keep their keys (`seat:<n>`, `booking`, `event:<n>`); later ones are
  `booking:<i>:seat:<n>`, `booking:<i>`, `event:<j>:<n>`. Lines are offered in basket order. Each booking and event in
  the quote carries its own discount. The lines' own keys: `booking`, `booking:<i>`, `event`, `event:<j>:line`,
  `gift_card`, `gift_card:<k>`.
- **Gift cards used (WQ115):** each is checked on its own line (the same card twice: `gift_card_used_twice`), their sum is
  `giftCardApplied` and `totals.giftCardsApplied` lists them in the order given; `useStoreCredit` fills what they leave.
  Looking a code up is the checkout brief's.
- **`leaveOutFlagged` (L6), the website bag's option; no route sets it yet.** The bookings and events with a problem are
  answered `leftOut: true` with their problems, and the rest is priced as a basket of its own (a credit, a day or places
  the flagged line would have taken go to the rest). The staff quote route never passes it, and the order never leaves
  anything out.
- **The answers.** The quote gains `bookings`, `events`, `giftCards` (every line, priced or not) and keeps `booking` and
  `event` as before (the first, null when it couldn't be priced). The order's answer gains `bookingIds`,
  `eventBookingIds` and `giftCards`, and a refusal's details its `line` and `available`, **only for a basket sent in list
  form**: the idempotency rows hold each answer, so a single-field basket (the published staff app's) is answered byte
  for byte as before and no recording moves.
- **The order route (`orders/place-order.ts`, `oneOfEach`)** answered NOT_BUILT before anything was touched for more
  than one booking, event, gift card bought or gift card used, and for a booking on `auto`, until W86c1 (below), which
  keeps it only for several events (`refuseNotBuilt`) until W86c2.
- Rule tests: `orders/several-of-each.test.ts` (all of the above, the order route's refusals and answers),
  `orders/price-basket-postgres.test.ts` "W86b" (three sessions and two events in one statement on real Postgres),
  `orders/price-basket.test.ts` and `orders/w14a.test.ts` (the old problems with their line).

## Several bookings and gift cards in one order: the write, its locks and its undo (W86c1)

The W86a plan's W86c1 row (sections 4 and 5.2 item 1). The order writes every booking, gift card bought and gift card
used, and a booking on `auto`; **several events still answer NOT_BUILT until W86c2** (an event booking's money owed is
its order's, so two events would share one figure: plan 5.2 item 3; W86c2: placed now, below). A single-field basket is written, undone and
answered exactly as before: no recording moved.

- **Locks (`orders/locks.ts`).** Every kind is a list, sorted by id inside its LOCK_ORDER place (the statement sorts
  before it locks): the sessions, the credit periods covering today, the passes, the memberships, the variants, the
  events and the gift cards used. Two orders on the same sessions in opposite basket order queue instead of deadlocking
  (the 50-race test and its control on real Postgres). **For a booking on `auto`** (`customersOwnCredits`) the periods
  covering today of every active membership of the customer's and every pass of theirs with a session left are locked
  before the facts are read, so what the facts choose is current until commit; the booking spends from the period it
  locked (none locked: `insufficient_membership_credit`).
- **T1 is still 7 statements** whatever the basket holds (BEGIN, the locks, the facts, the order, the bookings, the
  audit rows, COMMIT; `place-order.test.ts` pins a basket of three bookings, two gift cards bought and two used). A
  membership bought here and drawn on adds its two (the allocation and the read: one statement can't see rows the
  allocation function inserts, so they stay two). Each line is written from its own quote (`quote.bookings[i]`,
  `quote.events[j]`, the gift card line `gift_card` / `gift_card:<k>`), never by kind.
- **ORDER_SQL.** N gift cards bought, each with its own new code; each gift card line finds its card by code, each event
  line its event booking by event, and each attendee its event booking by event (never a single `(SELECT id FROM card)`).
  A code clash makes the whole statement run again with N new codes (W86c1a: once the cards that attempt wrote beside
  the clash are removed). The refusals name the line for a list-form basket:
  the event that found no room, the product line short of stock, the gift card used whose claim failed.
- **BOOKINGS_SQL (`orders/write-booking.ts`): every booking in one statement.** One guarded claim per session, one per
  pass (as many sessions as the order's bookings on it, every one of their sessions covered), and one check per credit
  period: the live credit bookings already on it **plus this order's** may not pass `credits_allocated`. It replaces
  the count inside each booking's insert, which can't see the sibling rows the same statement inserts (three bookings
  on a two-credit period would each have found one left). The bookings are written only when every claim held, so a
  claim short writes no booking at all; the refusal names the booking that goes over (the one past what the pass or
  period has left). Add-on credits are one claim per membership for the whole order. The bookings' ids are made by T1
  (the pending record names them).
- **The pending record.** One booking: `held_booking`, as before. Several: `held_bookings` (each with its id). Both are
  read (`heldBookingsOf`), so an order pending across the release is still undone right. Several gift cards used:
  `gift_card_redemptions` (T2 records `split` for them on the reader). The charge says "bookings", "gift cards",
  "events" in the plural; one of each is word for word as before (a retried charge sends T1's description).
- **The undo (`orders/undo-order.ts`) over every part: no `LIMIT 1`.** Every booking of the order is locked in id order
  straight after the order; every session's places, every pass's sessions (one per booking that took one), every
  event's places, every event booking, every gift card used and every gift card bought come back or go. `changedSince`
  checks every booking against the record (by id; "booking 2 of 3 is cancelled") and every event booking. Its audit
  row keeps the old `parts` (the first of each) and adds the lists only when there are several (L7).
- **The manual close (`orders/close-stuck.ts`)** gives back what nobody changed, now per booking: an order of several
  bookings can have one cancelled at the desk (a saved-card payment held more than 15 minutes no longer counts as being
  paid on the booking screens; W86c1a, WQ118: it does now, however old) and the others not, and those were never paid.
  A booking still as T1 wrote it goes back as the undo gives it (places, pass session, add-on credits, the booking and
  its seats); a changed one is left as found. Every event booking still pending, every gift card used and every one
  bought come back.
- **After a rollback**, the one-booking-a-day trigger's words carry the day, and a list-form order's refusal names its
  booking on that day. The overlap constraint names no row (time_conflict on the order; the facts' check names the line
  in every case but a race, and T1's one retry after a deadlock is unchanged).
- Rule tests: `orders/several-of-each-order.test.ts` (the rows of a three-booking order, `auto`, the undo, the reader's
  cancel and the manual close over every part, several events written and undone through the test-only
  `placeOrderPastNotBuiltForTests`, which only tests may call; W86c2: gone, through `placeOrder` itself), `orders/place-order-postgres.test.ts` "W86c1" (the races,
  and the bookings statement writing nothing when one claim is short), `orders/lock-statements.test.ts` (every set
  sorted), `orders/undo-order.test.ts` (`changedSince` over several bookings).

## A held order's bookings, and the W86c1 review's fixes (W86c1a)

The W86c1 review's M1 and S1 to S4, with Wayne's WQ118 (29 Nov). No recording moved; nothing changed for a single-item
order but what WQ118 decides.

- **WQ118: a held Worker order holds its bookings at the desk, however old** (`bookings/load-booking.ts`,
  `ORDER_BEING_PAID_SQL`). A pending order paying for a booking counts as being paid when it has a reader intent, is under
  15 minutes old, or (new) is a Worker card or reader order (its pending record's `method`), as Q10's guard counts it. So
  no desk action changes a held order's bookings (Add Guest and add-ons, Check In, Cancel & Refund, Cancel & return
  credit and the club's cancels, Move, Part refund, Refund the rest, Remove Guest, Remove add-on, Take Payment, the
  status) until reconcile confirms or undoes the order, or staff close it from the stuck list. Each refuses with its
  existing words (W86c2: a Worker card order's in the card words), and the booking window greys its buttons with them. A pending order without the Worker's mark keeps the
  15-minute rule. Only `changed_since` and a compensation Stripe refused for good can be closed by hand, so an order
  reconcile leaves for another reason (unclear, other mode, several payments) holds its bookings until reconcile settles
  it.
- **A booking something else depends on is never removed** (`orders/undo-order.ts`, PARTS_SQL's `bookings_in_use`):
  checked in, or named by an add-on line that isn't the order's (another order's, or one with no order), another order's
  line, a store credit row, or a gift card payment that isn't the order's (Settle's and Move's have no order).
  `changedSince` names each ("the booking is checked in", "booking 1 of 3 has an add-on added since"), so the undo
  answers `changed_since` (left for a person), and the manual close leaves such a booking as found and says why ("...,
  because it is checked in"). Removing it would have cascaded another order's add-on line away, with the record of what
  was paid for, or failed on the other keys. The list is the checks' only: it is never recorded (`partsForRecord`, L7).
- **M1** (`orders/place-order.ts`, `writeOrder`): a code clash on one of several gift cards bought first removes the
  cards that attempt wrote beside it (exactly the ids the statement answered), then runs again. T1 is still 7
  statements; a clash adds one only when the attempt wrote another card.
- **S3** (`bookingsToWrite`): each booking's quote and facts must be its basket line's own session (`unpriced`
  otherwise), as `eventsToWrite` checks each event.
- **S4**: a single booking's manual close on the changed path is pinned with its whole audit row
  (`orders/close-stuck.test.ts`): `parts` as before W86c1, `removed` with W86c1's five booking counters (0 there; the
  lead accepted them).
- Rule tests: `bookings/held-order.test.ts` (WQ118: every desk action refused in its words at 16 minutes and three days
  on, the window's words, the desk free once reconcile confirms the payment; a reader order held with no intent),
  `orders/undo-order.test.ts` (the review's R4b, a check-in made before WQ118, PARTS_SQL kind by kind, the words),
  `orders/several-of-each-order.test.ts` (R1's checks on the code clash, R4a, S3's quote and facts out of order). A test
  that needs a held order's booking changed makes the change as the desk could before WQ118
  (`testing/sweep/old-states.ts`, `asTheDeskCouldBeforeWQ118`).

## Refunds and cancels on an order of several lines, and several events in one order (W86c2)

The W86a plan's W86c2 row (sections 5.1 to 5.3; Wayne's WQ114), with migration 038. A single-line order refunds exactly
as before, and no recording moved for money.

- **The refund split (WQ114; `bookings/money-left.ts`, `shareOfOrder`).** Card money still goes back first, never more
  than the card paid, to whichever booking asks first (as before). An order's gift card and store credit are now shared
  over its booking lines once, in line order: each line takes the gift card first, up to the seat money it still holds
  (less what has gone back to the card on it), then the store credit, and the next line takes what is left. Until W86c2
  each booking of the order set the whole gift card and store credit against its own seats, so with two bookings on
  one order both read them as theirs (the Part refund dialog's parts and the paid line counted them twice). Only
  booking lines take part: they are the only lines whose refund splits money by how it was paid. Example: three £20
  bookings paid with a £15 gift card, £15 of store credit and £30 by card; the first is cancelled to the card (£20
  back); the second then reads £10 card and £10 gift card, the third £10 card and £10 store credit, where each read
  £10 of the gift card before. **The cash a Part refund can hand back** (Q26, `cashLeftOn`) is still the order's cash,
  whichever booking asks first, each up to its own seat, and never more cash out than cash in (the cash handed back
  elsewhere on the order comes off, as before).
- **Each event booking has its own money owed (migration 038, `event_bookings.refund_owed_amount`).** Card money a
  place cancel should have given back and didn't (refused and not put back, never found, failed later) is owed on the
  event booking itself (`events/cancel-places.ts` R2, `refunds/refund-watch-settle.ts`), where until W86c2 it was its
  order's one figure, which two events in one order would have shared. The order's own figure is its other lines'.
  **Staff settle both from the order**, as the attendee list's owed bar presses it: what is owed on the order is its
  own figure and its event bookings' together (`orders/money-owed.ts`, `orderOwedParts`, `ORDER_OWED_TOTAL_SQL`: the
  order's refund figures, the Orders list's row and Needs action, the money-owed list, the payment status recount).
  Refund the rest takes all of it and records the card money on the lines in a fixed order: the order's own part on
  its stamped `card` lines, never an event line unless the payment has no other line (an order of events only, or a
  saved-card membership order whose own payment took only events: then the order's oldest line, W86c2a), then each
  event booking's part on its own event line (`owedCardLines`; until W86c2 all of it went on the first event's line).
  It already arrived takes part of it the same way: the order's own figure first, then each event booking in line
  order (`takeOffOwed`). A Refund the rest's claim records what it took off each figure (`owedFrom`, only when an event
  booking's money was in it), and beside it whose money each line of its card part holds (`owedLines`, W86c2a, the W86c2
  review's S1: an event line can hold the order's own part beside its booking's), so a refused card part puts each back
  exactly, and card money that never went, or failed later (the refund watch reads its claim's record), is owed again
  where it came from (`owedAgainFromLines`: from the record when the claim has one, else from each line's kind:
  an event line's share on its event booking). The event line is owed while its booking's figure is above £0
  (`EVENT_LINE_OWES_SQL`), where W30 to W47a read it from audit rows. The attendee list, the place cancel's quote and
  answer, and the whole-event cancel's overview show each booking its own figure.
- **An event's card part is capped by its own line too** (`EVENT_LINE_CARD_LEFT_SQL`: what the event line still holds
  less what has gone back to the card on it), beside the order's card money left, in the quote and in R1, as a
  booking's card part is by its line. The cash is capped by the places' value, which is the event line's own.
- **An event's store credit row names its event booking** (`store_credit_transactions.event_booking_id`, set on the row
  `store_credit_apply` wrote, which takes a session booking only), so two events in one order each have their own.
- **Move's promo check is the booking's own line** (`bookings/move.ts`, `PROMO_ON_BOOKING_SQL`): a code's share on its
  line (`discount_amount`), not a code anywhere on its order, so a code that only took money off a T-shirt no longer
  stops a session moving. An order from the old code (a code and no share on any line) still refuses.
- **Several events are placed** (`orders/place-order.ts`): nothing answers NOT_BUILT any more, and
  `placeOrderPastNotBuiltForTests` and its guard test are gone.
- **Words (W86c1a "needs a decision" 2 and 3).** A booking held by a Worker card order is refused in the card words
  (`CARD_PAYMENT_OPEN_MESSAGE`, `card_payment_open`: `load-booking.ts` `cardPaymentOnly`, `ORDER_BEING_PAID_NOT_ON_CARD_SQL`),
  at the desk, in the booking window and at the status select; a reader order's keeps the reader's. The stuck list's
  `changed_since` words name WQ118's reasons too (checked in, an add-on added, store credit, a gift card payment).
- **The replay** passes over two new things in recordings made before W86c2, by name (`testing/replay/compare.ts`):
  `event_bookings.refund_owed_amount` at its £0 start (`LATER_COLUMNS`; any other figure is a difference), and an
  event's store credit refund naming its event booking where the recording held null (`eventRefundNowNamesItsBooking`).
  Both are pinned in `testing/replay-allowances.test.ts`.
- **The sweep's event invariants** (`testing/replay/invariants.ts`) take several events in one order: an event
  booking's store credit back is its own rows' (they name it), and the places' card money is compared with Stripe
  once per payment, the order's event bookings together. One event per order is checked as before, in the same words.
- Rule tests: `bookings/several-bookings-money.test.ts` (three bookings on card, store credit and a gift card cancelled
  in turn each way, Part refunds sharing the card, the customer's online cancel of one, Q26's cash cap on three, a
  single booking as before, the add-ons inside a line on a new order, Move's promo check, the words; the sweep's
  invariants on the full cancels), `events/several-events-money.test.ts` (two events each way with the sweep's
  invariants, money owed on each, Refund the rest per line, its undo and a card part Stripe never got, It already
  arrived's order, a refund failing later, an event's and a product's both failing later, the overview, the line's card
  cap), `orders/place-order-postgres.test.ts` "W86c2" (two events in opposite basket order, 50 races),
  `orders/admin.test.ts` (an order whose event booking owes is Needs action, its row the total),
  `testing/migration-038.test.ts`, `orders/money-owed.test.ts`.

## The website's bag quote (W86e)

Brief W86e (W86a plan 6; WQ110-WQ120). Two routes, one rule: `POST /api/v1/shop/bag-quote` (`auth: 'public'`, nobody
signed in: public prices, no credits, a members-only event refused on its line) and `POST /api/v1/customer/bag-quote`
(`auth: 'customer'`: the customer is the token's). Both are reads (no Idempotency-Key, no audit row), a POST because a
bag is a body; the public one is in `server/api-allowlist.test.ts` as the one public POST, never idempotent.
- **What the website sends** (`contracts/bag.ts`, `bagQuoteInputSchema`, every object strict so an unknown key such as
  a `customerId` or a price is refused): what its bag holds (`lib/shop/bag.ts`), which is **Sanity ids** for a product
  (with its size), an add-on, an event, a plan, a pass and the gift card type, and a session's own id (Wayne, 29 Nov:
  the W86a plan said database ids, which the site never has). Bookings (`session`, `people`, `addOns`), events
  (`event`, `places`, `accountHolderAttending`), products (`product`, `size`, `quantity`, `fulfillment`), gift cards
  (`giftCard`, `format`, `amount` as text, `recipient`), `membership`, `sessionPass`, `promoCode`, `postageMethod` and
  `mode: 'bag' | 'checkout'`; in checkout mode the guests and attendees (the account holder first, with a date of
  birth) and the 18+ tick. Never a price, an override, a membership or pass id, a way to pay a session or a payment.
  Caps as L1 (10 bookings, 10 events, 30 product lines, 10 gift cards), people 1-10, places 1-50.
- **Two statements** (`orders/bag-quote.ts`): the ids read (`IDS_SQL`: the Sanity ids to the database's, and whether the
  customer has an active membership), then the basket's one facts read with the bag's own columns
  (`loadBasketFactsWith`, `BAG_EXTRA_SQL`: each session's online state, start and length, each event's start). The
  staff statement is unchanged (`factsSql('')`). A Sanity id no row has becomes an id no row has, one per kind and place,
  so the rule refuses that line with its own "not found". No gift card code is ever looked up (the checkout brief's).
- **The one rule** (`priceFromFacts`) with `allowPriceOverrides: false`, `leaveOutFlagged: true`, list form, and two new
  options no staff route sets: `checkGuestDetails` (false in bag mode: only how many people, `validateGuests`'
  `checkDetails` and `checkEvent`'s) and `lineProblems` (the caller's own problems on lines, first, left out like any).
  Every session is `auto` (WQ112, WQ116). **The online booking rule (WQ66) is asked again for every booking**
  (`onlineBookingRefusal` on the read's state; `online_full`, `online_closed`, `online_unavailable`, `online_too_many`).
- **Left out, the rest priced** (lead call L6): bookings and events by the rule; products with a problem by
  bag-quote.ts, which then prices the rest again from the same facts (a gift card, membership or pass the rule refuses
  is never priced by the rule itself, so it only needs its words). A
  product short of stock is lowered to what is left (Figma 1175:16237: "Only 1 left. Quantity reduced to 1."), none
  left is "Sold out." and left out.
- **WQ119** (`price-basket.ts` `seatCovers`): an `auto` seat 1 beside a membership bought here that can't cover it (its
  sessions used up, or Peak on Core) is paid at `plan_seat_terms`, for a list-form basket only (WQ117: the published
  staff app's single fields keep the public price). Staff never send `auto`, so no staff recording moved.
- **WQ120** (customer route only): a signed-in customer with an active membership can't buy another online: the
  membership is left out before pricing, flagged "You already have a membership. To change it, contact us."
- **The gift card's amount**: a preset of the type on sale when one has the amount (whatever Other allows), else an
  Other amount by WQ63's rule (`checkOtherAmount`, its words); a type off sale is refused. Physical is `shipping`.
  Since W93d (WQ231) only a digital card takes an Other amount: see the last section.
- **Postage**: Standard unless Express is sent; `freeOver` is Postage settings' threshold (null at 0). No address is
  sent, so the rule's "address required" is not shown (the checkout's).
- **The answer** (`bagQuoteOutputSchema`, money as text): per booking its start (ISO with the UK offset), minutes,
  type, band, seats (`you` / `guest`, `payBy`, price, `creditFrom` with `boughtHere`), add-ons, price, discount,
  `leftOut`, `problem`; per event its start, places (with `publicPrice` for the struck-through figure), `placesLeft`;
  per product its quantity as priced, `available`; per gift card its amount; the membership's `renewsOn` and
  `creditsUsable`; the pass's sessions and `expiresOn` (both `addMonthsToIsoDate` on the database's London today, as the
  order writes them); totals `creditsUsed.sessions`, `subtotal` (before promo and postage), `postage`, `promoDiscount`,
  `total`; the bag's own problems (promo, empty bag only when nothing was sent, postage). Words: `orders/bag-words.ts`.
- Rule tests: `orders/bag-quote.test.ts` (public vs signed in, the body's customer refused, WQ112, WQ113, WQ119 with
  both its causes and its list-form gate, WQ120, a full session, not enough spaces, one booking a day, stock short and
  sold out, a members-only event, unknown ids, the 30-minute cut-off at 31 and 30 minutes, the made-up-to date, bag and
  checkout modes, gift card presets and Other, postage, promo, an empty bag, a pass, Figma's full bag).

## The checkout quote, the customer's details, migration 039 (W89b)

Brief W89b (the W89a plan's W89b row, sections 2.3, 2.4, 4 and 5; WQ129-WQ131, WQ140). Reads only: nothing is held,
nothing written. The order places none of it until W89c.

- **The checkout quote is the bag quote in `mode: 'checkout'`** (the same two routes; `orders/bag-quote.ts`, and what only
  the checkout adds in `orders/checkout-quote.ts`, pure, for W89c's order to use too). Its answer gains `checkout`
  (`contracts/bag.ts`, absent in bag mode, so the bag's answer is as it was): whether a guest's name is asked in Contact
  (WQ131: no other section asks it) and a date of birth for a membership or pass (not when the account holds one); Collect
  or Deliver, what is posted, Standard and Express with their prices; the membership offer (WQ130: a public session the
  customer attends, paid, with no credit of theirs, never beside an active membership; shown with one chosen); per kind
  of credit (membership, pass, add-on) what this order uses and what is left; store credit; each code typed; what the
  card pays (`toPay`, the reader's one amount: the basket and a membership's first payment); `cardNeeded` (false only
  with nothing to pay and no membership); the saved card; the membership's agreement figures; and every field missing.
  A guest is always a new email (WQ140): the public route prices for nobody.
- **Details are fields, never line problems** (`checkGuestDetails: false` in both modes): `checkoutFields` lists every one
  by its place in the request (a name always; a guest an email; the account holder attending a date of birth, 18 or
  over, unless their account holds one; the 18+ tick whenever anyone but the account holder comes; the buyer; the
  address when anything is posted, a UK postcode), so CheckoutNotice links each, and a missing name never takes a
  booking out of the totals while the customer types. Until W89b checkout mode gave each line its first details problem
  and left the line out. A line left out for another reason (a full session) isn't asked about.
- **The account holder not attending** (backend log 1, L16; `BasketBooking.accountHolderAttending: false`): the facts
  quote the booking for nobody (`quote_booking` with no customer: seat 1 at the guests' price), every seat is a guest's,
  no credit and no plan terms are given (`seatCovers` skips it), add-on credits neither; the 18+ tick is needed even
  for one person; nobody gives a date of birth. The booking is still the payer's (one a day). **The order refuses it
  (NOT_BUILT) until W89c.**
- **Add-on credits chosen by the Worker** (L17, WQ113; `BasketAddonLine.redemptionSource: 'auto'`, the website's only
  value): the customer's own Herd membership's credits (the `own_membership` facts now carry `is_herd`,
  `addon_credits_remaining`, `addons_included` and the period's `credits_allocated`), for the whole line or not at all,
  in basket order, then paid (`chooseAddonCredits`); checked as a staff-named one is (`withOwnAddonCredits`). The bag
  uses it too: a Herd member's towel in the bag is a credit, as Figma draws it (W86e charged it). **The order refuses
  `auto` add-ons (NOT_BUILT) until W89c.**
- **The credit ticks** (WQ129, `creditsAllowed`): an unticked kind is never given to an `auto` booking or add-on, the
  customer's own or one bought here; the Worker still chooses which sessions and which membership or pass (WQ112).
- **The website's payment order** (L7, `choosePayment`): the store credit chosen with the stepper (never more than the
  balance or what is due; signed in only), then each gift card in the order typed, each up to its balance and what is
  still due, then the card. Priced once more from the same facts with them (`paymentChosenLater`: no method is asked
  for, and a membership needs no card saved beforehand), so every total is the rule's. A gift card that can't pay
  (voided, expired, empty, not needed) says why and pays nothing. The staff app's `useStoreCredit` (gift cards first) is
  unchanged.
- **Codes** (W89a plan 4): the codes typed are looked up in the ids read (`IDS_SQL`: gift cards by code, which are made in
  capitals, and which codes are discount codes, any case): the first discount code is the order's (a second: "only one
  discount code per order"), a gift card is used by its id, never one from the page. A code that is neither counts
  against the caller's address (`server/http/rate-limit.ts`, Cloudflare's `CODE_LIMITER` binding in `wrangler.jsonc`, 10
  a minute); past it, every code in the request is "too many tries" and none is used, so the limit says nothing about
  which codes exist. The bag's own promo code counts the same way. A discount refused by the promo rule is answered in
  the checkout's reasons (`discountProblem`, from the rule's words). The answer holds only what was typed: a gift card's
  last four, never its id. **WQ142 (Wayne, 30 Nov):** a once-per-customer code (`one_use_per_customer`) counts per
  customer record online too, so a guest (always a new record, WQ140) can use it again under another real email; it is
  not kept to signed-in customers. Nothing is built for it (W89c2).
- **Delivery** (backend log 12, WQ95, WQ96, L15): in checkout mode `delivery.method` decides every product that can go
  either way and a physical gift card (Collect keeps them; the bag still posts them); posted-only items always post. The
  typed address is the basket's shipping address, the country fixed.
- **`GET /api/v1/customer/details`** (`customer/details.ts`, `contracts/checkout.ts`): the token's customer's names,
  email, phone, the date of birth held, the saved address (only a whole one), the saved card and the store credit.
- **`server/rules/sessions/online-booking.ts`** (moved from `shop/`, with `GROUPS_SQL` and `SPOTS_LEFT_SQL`): the online
  booking rule is the checkout's (money), so `check:fast` reads it as Level 1 (W86e noticed 2).
- **Migration 039** (written, NOT applied: the lead applies it before W89c): `booking_guests_waiver_method_check` gains
  `checkout`; `customers.sms_consent_at`; `orders.order_number` from `orders_order_number_seq` (10001 upwards, existing
  orders numbered by when they were made; WQ133). The saved schema carries it, with its sequence: the catalogue query and
  `scripts/generate-test-schema.mjs` learnt sequences for it, and the test role may use every sequence. The replay passes
  over the two new columns in recordings made before 039 (`LATER_COLUMNS`: no text consent; `LATER_NUMBERED_COLUMNS`: an
  added order numbered 10001 or more), and the sweep numbers each scenario's orders from 10001 again (`RESTART IDENTITY`).
- Rule tests: `orders/checkout-quote.test.ts` (not attending, the ticks, add-on credits, store credit, gift cards and
  discount codes each way, the limit, the membership's figures and offer, the buyer, Contact, delivery, the fields, the
  details route, the order's NOT_BUILT), `orders/bag-quote.test.ts` (W89b's changes), `testing/migration-039.test.ts`,
  `testing/replay-allowances.test.ts`.

## The website's order, dark (W89c)

Brief W89c (the W89a plan's W89c row; sections 2.1, 3.1 to 3.8, 7; WQ140; lead calls L1 to L5, L14, L16 to L20; L6 not
built). Behind the switch kind `website_orders`, which stays off: every staff route, answer and statement is as it was.

- **Five routes** (`server/api-allowlist.test.ts` names the three public ones and each one's guard): a signed-in
  customer's order `POST /api/v1/customer/orders` and a guest's `POST /api/v1/shop/orders` (each with a press key), their
  settles `POST /api/v1/{customer,shop}/orders/:orderId/settle`, and the checkout's email check `POST
  /api/v1/shop/checkout/email`. In order, before anything is read: the switch (`website-switch.ts`: ORDER_PATH_OFF in the
  customer's words), the press limit (`checkoutAllowed`, the `CHECKOUT_LIMITER` binding, 10 a minute per address, its
  own counter for orders and for email checks; W92i2: and for the account's card presses and its payment of a failed
  renewal, the last section), Turnstile on Pay and on the email check (`server/http/turnstile.ts`: the
  `Turnstile-Token` header, outside the request's hash; `TURNSTILE_SECRET_KEY` unset or Cloudflare unreachable refuses).
  Every refusal is data in the customer's words (`website-words.ts`, `websiteRefusal`: a reason, the message, and the
  line, fields, ticks, codes or new figures it is about); no staff sentence reaches the website (`forTheWebsite`).
- **A guest is only ever a new email (WQ140, L5):** T1's first statement makes their record (`GUEST_RECORD_SQL`, `ON
  CONFLICT DO NOTHING`, so an email on file in any case, or one another guest has just taken, writes nothing and T1
  refuses `email_needs_code`, 403). The pending record says `customer_made`, and the one undo removes the record
  (`REMOVE_MADE_CUSTOMER_SQL`, its own statement under the customer's lock) unless a login or anything else names it by
  then; the audit row says `customerMade` and `customerRemoved`. Names come from Contact, else the holder's own place,
  else the delivery address (W89c2, S4); a date of birth only when it is a real date. A signed-in customer's held date of birth is
  used on their place and never sent back or written over; what the order brings (date of birth, mobile, address, the
  two news ticks) is saved only where the record holds none, by T2 (or T1 with nothing to pay).
- **T1 is the staff order's** (`place-order.ts`: `orderLockTargets`, the one facts read with the bag's columns,
  `priceFromFacts` with `websiteOrder` (the only method `website`, one amount as the reader's), `writeOrder`,
  `bookingsToWrite`, `writeBookings`, the audit rows), with the online booking rule asked again (WQ66), the checkout's
  fields and ticks (terms; the safety tick when they attend; an event's own waiver), the codes, Q10 (L18, after the final
  pricing), and the figures the page confirmed (`total_changed`, 409, with the new figures). `order_source 'online'`;
  the account holder's waivers on their own place (L14: method `checkout`, the Health & Safety page's last published date
  from Sanity, `waiver-version.ts`, read before T1 and refused if unreadable; an event's own at
  `events.extra_waiver_version`). Not attending (L16: seat 1 a guest, no date of birth, the 18+ stamp) and `auto` add-ons
  (L17) are placed now, staff and website alike; T1 locks the customer's active membership when an `auto` add-on may
  draw on it (`customersOwnAddonCredits`), so a credit change at the desk and the order take turns. A membership or a
  pass in the bag answered NOT_BUILT until W89d (below).
- **The pending method `website` (L1)** in `orders.reader_payment` (`WebsiteSnapshot`), read as the Worker's own by every
  pending read (`WORKER_PENDING_METHODS_SQL`): Q10, WQ118's held bookings (the desk refuses in the website's words,
  `WEBSITE_PAYMENT_OPEN_MESSAGE`; the booking window says so), the customer's own cancel, a payment date change,
  reconcile, the stuck list (method `website`, `WEBSITE_STUCK_NOTE`), the manual close and changed-elsewhere.
- **The PaymentIntent** after T1 (`createWebsiteIntent`): the Worker's figure, gbp, `payment_method_types: ['card']`
  (Apple Pay and Google Pay are cards), the saved card when chosen, `setup_future_usage: 'off_session'` when "Save this
  card" is ticked, metadata `{ order_id, supabase_customer_id, flow: 'website' }`, "Paddock order PAD-<number>", no
  receipt email, under `<orderId>:website-intent`. A definite refusal undoes the order; no clear answer leaves it for
  reconcile. Its client secret is in the stored press answer only until `pruneClientSecrets`, and never in a log line.
- **One settle (`website-settle.ts`) for the page, Stripe's `payment_intent.succeeded` and reconcile**, reading Stripe,
  never the page's word: succeeded is T2 (paid, `card` or `split`, the card that paid kept on the record: brand, last
  four, wallet; the card saved when asked; W42's card steps); processing is left (the page asks again); anything else
  is the reader's read, cancel, read again (a success meanwhile is finished instead), then the undo, so nothing is held
  between attempts (L2). The notice acts on a success only (a database fault throws, so Stripe sends it again); for an
  order already undone it reads the payment and T2 records it (`order.charge_without_order`) for reconcile's late refund
  (`<orderId>:refund-reader`), as a reader's late payment (plan risk 1). Reconcile settles a website order past 15
  minutes, or finds its intent by `metadata.order_id` when it was never written down.
- **The order's link token** (`server/http/link-token.ts`, L11): HMAC-SHA256 over `order:<id>` and when it ends (400
  days), with `LINK_SIGNING_SECRET`, checked by WebCrypto's verify (constant time); a guest's settle takes it in the
  body. Another order's, a changed or an ended one is not found, in the same words. `redactForLog` takes out its shape.
- **The email check** answers only whether an email has an account, in any case, after the switch, the limit and
  Turnstile.
- Tests: `orders/website-order.test.ts` (the routes on the replay's seed: the gates, the record, the intent, settle each
  way, the token, two presses, store credit, the saved card, Save this card, total changed, the wrong-code limit, a full
  session, not attending, an add-on credit, the credit ticks, the event's waivers, Q10, WQ118, the customer's own cancel,
  the stuck list, reconcile, the notice, 3D Secure while cancelling, a payment after the undo, no intent written, a T2
  fault, the email check, a record kept, changed-elsewhere, the manual close), `orders/website-postgres.test.ts` (real Postgres: one key pressed twice, two tabs, the page, the notice and
  reconcile at once, the undo and T2 each first, the last add-on credit each way, the last space against a staff order
  in 50 races, two guests with one email, the undo against a staff order for the record each way),
  `orders/waiver-version.test.ts`, `server/http/link-token.test.ts` and `server/http/turnstile.test.ts`, and the older
  tests whose pins moved (named in the brief's report).

## The W89c review's fixes (W89c2)

Brief W89c2 (the W89c review's S1 to S7; WQ142). Still dark (`website_orders` off); staff routes, answers and words are
unchanged.

- **S1, the card never pays 1p to 29p** (`choosePayment`, `checkout-quote.ts`; `STRIPE_MINIMUM_PENCE`): Stripe's smallest
  card payment in GBP is 30p, and a PaymentIntent for less is refused. When store credit and gift cards leave the card
  1p to 29p, the shortfall to 30p is taken back off the last gift card used, then the ones before it, then the store
  credit, so the card pays exactly 30p (due £20.00, a £19.85 gift card: it pays £19.70 and keeps 15p). The quote and
  the order share the function, so they stay equal. When all of them together can't make 30p (an order of under 30p),
  nothing is taken back (W89c2 report: a decision for later). The fake refuses an intent under 30p in GBP
  (`amount_too_small`), as Stripe does.
- **S2, the route layer's refusals in the website's words** (`server/http/website-refusals.ts`, from `defineRoute` on
  `public` and `customer` routes only): CONFLICT is `still_working` (a press with the key still running) or `key_stuck`
  (it stopped part way, over 5 minutes ago); IDEMPOTENCY_MISMATCH is `refresh_needed`; the route's VALIDATION (the
  request's shape, a missing press key) is `details_needed`, "Please check your details and try again.", with each field
  zod named (`fields`, "not valid") and `field` as before. The words are the lead's (`website-words.ts`). A handler's own
  refusals are untouched.
- **S3, a gate before the press key** (`RouteConfig.gate`, `idempotencyKeySeen`): the order routes' switch, link secret,
  press limit and Turnstile run after the input is read and before the key is claimed, so a refused press writes no
  `api_idempotency` row and its key stays unused. A key already seen goes straight to its stored answer (or CONFLICT,
  or IDEMPOTENCY_MISMATCH) without the gate, as before: its Turnstile token was spent by its first press.
- **S4, a guest's name:** Contact (`buyer`), then their own place on a booking or event they attend, then the delivery
  address (it may be a friend's).
- **S5, `payment_unconfirmed`:** "We couldn't start the payment, and nothing has been or will be charged. Please try
  again in 15 minutes." (the lead's draft, for Wayne on the preview). Reconcile undoes such an order at 15 minutes;
  until then the same customer is refused (Q10's `order_still_processing` signed in, `email_needs_code` as a guest).
- **S6, a guest's Stripe customer goes with their record** (`made-customer-stripe.ts`): the undo that removes a record
  T1 made writes `customer.stripe_to_delete` (the record, its order, its Stripe customer when known) in its own
  transaction. Straight after, outside it, the press that undid the order deletes it (the order route's definite
  refusal, settle); reconcile's scheduled run deletes whatever is still owed, at most 5 a run, after its items
  (a failure, a Worker that died, reconcile's own undo, the manual close). `customer.stripe_deleted` says it is done. A
  DELETE takes no key at Stripe; "No such customer" counts as done. A record that never learnt its Stripe customer is
  found by its `supabase_customer_id` tag, only 2 minutes after the undo (Stripe's search lags). Owed for 30 days.
- **S7, Turnstile tied to the check and the site** (`server/http/turnstile.ts`): siteverify's `action` must be the
  widget's (`pay` on Pay, `email` on the email check) and its `hostname` one of the site's: `localhost` off
  production, and each host in `TURNSTILE_HOSTNAMES` (commas; the live domain and its www). W148: no longer the
  Worker's workers.dev host, which is switched off. Cloudflare's dummy test keys answer `example.com`, so they don't
  pass on the live site.
- Tests: `orders/website-order.test.ts` ("W89c2": the review's R2 to R6, the 15p and 29p cases, S6 each way),
  `orders/checkout-quote.test.ts` (S1's walk-back), `server/http/idempotency.test.ts` (S2, S3 beside the staff words,
  which are unchanged), `server/http/turnstile.test.ts` (S7), `orders/website-postgres.test.ts` (the CONFLICT words),
  `server/api-allowlist.test.ts` (the guard is in the gate).

## Memberships and passes bought online, dark (W89d)

Brief W89d (the W89a plan's W89d row; 3.3, L9, L10; WQ120, WQ136, WQ140, WQ141). Still dark (`website_orders` off); the
staff routes' answers and statements are as they were.

- **A pass** is a line like any other: T1 writes it as a staff order does, and a session in the same order is drawn on
  it only where its level's band terms let it (`pass_covers_session`: a Core pass never covers a Peak session, which is
  then paid). The buyer of a membership or a pass gives a date of birth, 18 or over (a guest their name too: `buyer`), as
  the checkout quote asks it.
- **A membership's first payment is in the one payment** with the rest (L9, `membershipPart(..., 'website')`: its first
  invoice covered by a coupon for the whole price, "Paid with the order online", as the reader's), and the intent asks
  for the card to be kept (`setup_future_usage: off_session`) whichever card pays. The pending record carries the
  membership as the card's and the reader's do, with `save_card` true unless the customer pays with their saved card
  (theirs already). Its Stripe price is checked before the intent is made (refused: the undo; the plan's words, or
  "couldn't start the payment" when Stripe didn't answer). The membership agreement is a tick (`agreed.membership`;
  missing: `terms_needed` with `ticks: ['membership']`). Q10 counts a membership whatever is left for the card, so two
  tabs can't hold two (as a staff saved-card membership, W13); and while one is held, or a pass, no other order of theirs
  is placed, free or not (W92lmn2, the last section). WQ120: a signed-in customer with an active membership
  is refused (`line_unavailable` on the membership's line, the bag's words) before T1, and again under T1's lock.
- **Nothing to pay today** (L10: store credit or gift cards cover the first payment and the rest): a SetupIntent
  (`<orderId>:website-setup`, `usage: off_session`, the saved card on it when chosen) saves the card with no charge; the
  order answers `payment.kind: 'setup'` (Stripe.js `confirmCardSetup`). Its id is `setup_intent_id` on the record, never
  `payment_intent_id`, so nothing reads it as a card payment; T1 records what paid (`gift_card`, `store_credit`,
  `split`) and T2 leaves it (`methodAtFinalise`), with no PaymentIntent on the order. Settle reads it (expanded with its
  card); never confirmed, it is cancelled (`setupIntents.cancel`) and the order undone (`card_not_confirmed`, its own
  words). Stripe's notice is for payments only, so the page and reconcile finish these.
- **Settle starts the subscription** (website-settle.ts, `finaliseWebsiteMembership`), whoever gets there first: the
  page, Stripe's notice, or reconcile (WQ136: a paid membership nobody finished is finished, never refunded for being
  left). The reader's finalise, step for step: the card the payment left must be one Stripe will charge later
  (`resolveOnlineCard`: kept for off-session use, and attached to the order's Stripe customer); the price again; this
  press's start (W13c: another press's young start holds it off, `subscription_starting`, nothing sent); the subscription
  on that card with the coupon (`<orderId>:coupon`, `<orderId>:subscription`), or, after another press's expired start,
  the one Stripe already has (listed first: that press may have made it under a key Stripe has since forgotten); then T2
  (the membership, or the buy-new row patched; the card saved; W42's card steps). No Q8: online nothing is replaced.
- **One rule per kind of failure:** Stripe refusing for good once something is taken (the card can't be kept, the price
  changed, the subscription refused or not what was asked, a membership T2 can't write): the compensation (membership.ts:
  the mark, the subscription cancelled, the payment refunded, the undo; `refunded`, "We couldn't set up your
  membership, so we've refunded your payment in full"). Stripe not answering (a read, a step not sent in time,
  `startSubscription`'s new `retryable` mark on a "nothing made" answer that wasn't Stripe refusing), or T2's database
  fault: held, never refunded for it; the next settle or reconcile finishes it.
- **The compensation's refund key** (the W89c review's note): a website payment is refunded under `<orderId>:refund-
  reader` (`paymentRefundStep`), the key reconcile's late refund gives it, so a refund one of them made is seen by the
  other as refunded under its key (W13a): one that fails later is the watch's line, never sent again automatically.
- **WQ141:** a yearly membership bought here is Herd from day one: its add-on credits (the plan's `addons_included`)
  cover `auto` add-ons in the same order, after the customer's own, whole lines only, while ticked, on a session they
  attend (`chooseAddonCredits`; the line names no membership: the one being bought). The quote's `credits.addOns` row
  says so (`boughtHere`). T1 writes the membership's row whenever a booking or such an add-on draws on it
  (`onNewMembership`), and the add-on credit is claimed from it. Monthly waits for Herd, as before.
- **After midnight** (WQ136): a buy-new row finished on a later London day than T1 wrote it starts on Stripe's day, and
  T2 moves the credit period T1 allocated for it (the booking's) with it (`moved_period`, website orders only), so
  `allocate_membership_credit_periods()` adds none overlapping it (its exclusion constraint refused every T2 before).
- The fake (`server/stripe/fake.ts`): a website card is a payment method attached to the intent's customer when it is
  kept (`setup_future_usage`, a card-save, or a saved card named on it); `confirmCardSetup`, `declineCardSetup`;
  `payment_method` expanded on reads; a card-save's metadata, mode and cancel.
- Tests: `orders/website-order.test.ts` ("W89d": monthly, a session on the new membership, WQ120, WQ141 in the quote and
  the order, a pass and band terms, Q10, nothing to pay today and declined, the two compensations with item 6's failed
  refund, reconcile finishing (WQ136), after midnight, a stopped press's subscription found, one start at a time, the
  notice), `orders/checkout-quote.test.ts` (WQ141 in the quote), `orders/website-postgres.test.ts` (real Postgres: the
  page and the notice in 20 free-running rounds; the page held inside Stripe's subscription create while the notice and
  reconcile arrive; two tabs).

## The confirmation and the waivers, Worker side (W89e)

Brief W89e (the W89a plan's W89e row; 6.1 to 6.3, 7, 8; L11, L12; WQ102, WQ103, WQ132, WQ133, WQ135). Reads, and one
write (a guest's waiver). No migration. The staff routes' statements are as they were; the staff Orders list's answer
gains one field (below).

- **The order read** (`orders/order-view.ts`, `contracts/order-view.ts`): `GET /api/v1/customer/orders/:orderId` (the
  token's customer: someone else's order, or none, is not found in the same words) and `POST
  /api/v1/shop/orders/:orderId/view` (a guest: the order's link token in the body; another order's, a changed or an
  ended one is not found). Paid (or refunded since) is `confirmed` with everything plan 6.1 lists: the order number
  (`PAD-<n>`, WQ133), the customer's first name and email, each booking (its session, band, people, each place with its
  name, the guest's email, its price or credit and whether its waiver is signed, its add-ons, Add to calendar's facts),
  each event (its places and both waivers), the products, the gift cards bought (format, recipient, whether there is a
  message: never a code, L12), a membership (plan, billing, status, start, next payment, minimum term, credits, the card
  that renews it: signed in, the account's saved card today; by a link, the order's own card, W90b2 below), a pass, the delivery (collect, or Standard or Express from the order's `order.create` audit row, and
  the address), the totals (summed by Postgres: subtotal, discount, postage, credits used, store credit, each gift card
  that paid by its code's last four, what the card paid) and the card that paid. `pending` answers settle's "still
  being confirmed" and nothing more; a failed payment `not_paid`. Never a date of birth or the store credit balance.
- **Add to calendar** (plan 6.2): the Worker gives the facts (a UID per booking or event, its name, its start and end
  as ISO with London's offset); the site's `lib/` module makes the .ics, as the plan says.
- **A guest's waiver** (`waivers/guest-waiver.ts`): the link is `<guest|attendee>.<row id>.<token>`, the token signed
  over `waiver:<guest|attendee>:<row id>` for 400 days (`server/http/link-token.ts`, WQ135). `POST
  /api/v1/shop/waivers/view` answers `sign` (live booking, session or event not ended, not signed), `signed` (however
  long ago, while the link lasts) or `no_longer_valid` (a cancelled booking or place, a passed session unsigned, a removed
  guest, a bad link: nothing else is said). `POST /api/v1/shop/waivers/sign` (the tick, `agreed: true`) holds the booking
  (or the event) FOR SHARE, then one guarded statement records `email_link`, the Health & Safety version now (WQ94; read
  as T1 reads it, unreadable: refused, nothing written) and the time on that row only, and an event's own waiver at the
  event's version; signed already, it keeps how and when (safe twice). Audit: `booking.guest_waiver_set` or
  `event_attendee.waiver_set`, actor `customer` with no id, `channel: 'waiver_link'`. The page draws the waiver's text
  with the site's own Sanity reads (the Health & Safety info page by its slug, Events Settings' terms and the event's
  extra waiver), as the checkout's popup does (WQ94).
- **WQ103** (`customer/sign-in.ts`, `ME_SQL`): a booking, an event booking, a membership or a pass counts unless an
  unpaid order (pending or failed) holds it on its own line; an order counts once paid. A pending checkout unlocks
  nothing; an undone one is gone.
- **The order number in answers** (WQ133): the website's order answers had it (W89c); the staff Orders list's rows gain
  `order_number` ("PAD-10046"). The replay passes over it on a list row of a recording made before (`LATER_ANSWER_FIELDS`
  in `testing/replay/compare.ts`), and nowhere else.
- **W89d2 needs-decision 1** (`goneOrderEnding`): a compensation that refunded nothing (only a card saved) is
  `membership_not_set_up` when the page settles again later.
- **WQ132:** nothing here makes a login; "Create an account" is the site's sign-in popup.
- Tests: `orders/order-view.test.ts` (both routes, every section, the totals, no code or date of birth, another order's
  or customer's, a pending order, WQ103 each way, the waiver each state, 399 and 401 days, another row's or kind's
  link, a removed guest, a passed session, a cancelled booking, the version unreadable, an event's two waivers and a
  changed event waiver), `server/http/link-token.test.ts`, `orders/admin.test.ts` (the list's number),
  `testing/replay-allowances.test.ts`, `server/api-allowlist.test.ts`, `orders/website-order.test.ts` (W89d2 S2's words).

## The checkout emails: the outbox, Resend from the Worker, migration 040 (W89f)

Brief W89f (the W89a plan's W89f row; 6.2, 6.3, 6.4; L11, L12, L13; WQ98 amended, WQ135, WQ137, WQ139, WQ145). Six
emails, owed through an outbox and sent by the Worker. Until W103 an order made at the desk owed none of them (WQ137 was the
website's checkout); it owes the customer the same now (the last section).

- **Migration 040** (`supabase/migrations/040_email_outbox.sql`; written, applied by the lead before this Worker is
  pushed; the saved schema carries it): `email_outbox`, one row per email owed, its `key` unique
  (`order_confirmation:<order>`, `guest_waiver:<booking guest or event attendee>`, `guest_waiver_signed:<the same>`,
  `gift_card:<gift card>`, `membership_welcome:<membership>`, `staff_new_order:<order>`), what to send (kind, order, the
  row it is about, the address), never the email itself; each try counted (`attempts`, `last_error`), and one ending at
  most (`sent_at`, `skipped_reason` or `given_up_at`). The Worker's role reads, adds and changes rows; never deletes.
- **Owed in the transaction that owes them** (`email/outbox.ts`): T2 (`orders/finalise-order.ts`) for a website order
  (`reader_payment.method = 'website'`), and T1 for one with nothing to pay (`orders/website-order.ts`), write the
  confirmation, each guest's waiver invite (a guest who gave an email and hasn't signed, on a booking or event booking
  the order made; never the account holder's own place), each digital gift card (to its recipient, or the buyer when it
  names none), the welcome for a membership the order sold, and the staff's "new order to fulfil" with a product or a
  physical gift card. A rolled-back T2 owes nothing (plan 9.5 bug 14). Sign (`waivers/guest-waiver.ts`) writes the signed
  copy only when its guarded statement signed the row. `ON CONFLICT (key) DO NOTHING`: owed once however often T2 or
  Sign runs.
- **Sent** (`email/drain.ts`): straight after commit by the routes that commit it (the two settle routes when paid, the
  two order routes when paid in T1, Sign; `sendOwedEmailsNow` in `server/email/resend.ts`: at most 20 rows, 6 seconds,
  then the rest are the schedule's), and every 5 minutes by `server/scheduled.ts` after reconcile (at most 50 rows, 60
  seconds; even when reconcile failed). Stripe's notice doesn't send (its answer stays quick): the schedule sends what it
  finished. Each row is claimed first, one at a time (`FOR UPDATE SKIP LOCKED`, a 5-minute claim, the try counted), so the drain after
  commit and the schedule never send one row together (plan 9.3), then made (`email/compose.ts`) from the database as it
  is then, and sent with Resend's `Idempotency-Key` = the key. Resend's 409 `invalid_idempotent_request` (the key was used
  on a different request already) is sent only when an earlier try of that row went unanswered, and a failed try
  otherwise (W90b2, below); `concurrent_idempotent_requests` is let go, uncounted; anything else is a failed try,
  tried again after 5, 10, 20, 40 and 80 minutes (inside Resend's 24 hours for a key) and given up at the sixth, or at
  once for a refusal that won't change (`validation_error` and the like). One that stops the Worker part way each time (too
  big for its memory) records no failed try, so it is given up as it would be claimed a seventh time (W92o3); until then
  it comes after every other row, so none waits for it or loses a try to it. A given-up email is on the stuck list's
  warnings (kind `order`, the order's id) for 7 days, in staff words (`emailNotSentWords`). Nothing to send (a guest
  removed, a booking cancelled, an invite whose waiver was signed first, a gift card voided) ends the row (`skipped_reason`).
- **What each holds** (`lib/email/`, React Email, rendered at run time; `react-email` is a dependency since W89f, WQ145):
  the order confirmation (Figma 05 Emails 1194:48829 / 1205:26393) from the order read (`orders/order-view.ts`): "View
  your order" and Download receipt are the order's link (`/checkout/confirmation/<order>#token=`, and `/receipt` after
  the order: W90c's page; the token after `#` since W90b2, below), Get help is an email to the club with the order number (L23), Before you arrive and Find us only
  with a session or event, the guests' point only with guests, the tracking line only when something is posted, an .ics
  per booking and event attached (`lib/calendar/ics.ts`); the guest waiver invite and the signed copy (1218:343 / 1218:352,
  1218:361 / 1218:370) from the waiver read, with the guest's own link (`/waiver#<link>`; WQ135: "You can view the waiver
  you signed here."); the digital gift card, the membership welcome and the staff's new order in the generic format.
  **A gift card's code is only in its own email** (L12): the confirmation names a code that paid by its last four. Links
  are signed as at the row's own time, so every try makes the same email. Times are the site's one way (`whenLine`,
  WQ69), money `pounds` (WQ123). The words Figma doesn't give are the lead's drafts (WQ139).
- **The settings** (`server/email/resend.ts`; the routes read process.env, the schedule its own env):
  `RESEND_API_KEY` (unset: nothing is sent, the rows wait), `EMAIL_FROM` (unset: Resend's test sender
  `onboarding@resend.dev`, WQ98 amended), `EMAIL_REPLY_TO` (the club's address: replies and Get help), `STAFF_ORDERS_EMAIL`
  (the new order to fulfil; unset: that email fails and is listed), `EMAIL_SITE_URL` (links and pictures; unset: the
  live domain), `LINK_SIGNING_SECRET` (W89c). Under vitest no real fetch reaches Resend.
- **Sign's version** (the lead's change to W89e decision 1): Sign takes the versions the page read and showed
  (`version`, the Health & Safety page's version from the page's own Sanity read; `eventVersion`, the read's
  `waivers.event.version`); either not the version now is refused (`waiver_changed`, "The waiver has just been updated.
  Please read it again before signing."), nothing signed; the event's is checked under the event's hold.
- **The Health & Safety version is the page's Last updated date (W90c2, WQ157; replaces WQ94's last published time):**
  `orders/waiver-version.ts` reads the info page's `lastUpdated` (the date staff set in the Studio, "2026-12-01"), not
  `_updatedAt`. It is what a checkout acceptance, Book now's earlier acceptance (WQ149) and a guest's Sign all record and
  compare. A save that leaves the date alone is the same version (nobody signs again); moving the date is a new one
  (`waiver_changed` for a page drawn before). No date, or anything that is not a day: no version, so Sign and an order
  with someone attending are refused (`waiver_unavailable`), nothing written. Tests: `orders/waiver-version.test.ts`,
  `waivers/waiver-last-updated.test.ts` (through the routes, with a stand-in Sanity holding both fields).
- Tests: `email/outbox.test.ts` (one row per key, written with T2 and rolled back with it, T1 with nothing to pay, sent
  once when the drain and the schedule race, the schedule's own env, retried then listed, given up at once, Resend's
  answers, the time limit, no code in any email but the gift card's, each email's contents, the signed copy only on a real
  sign, Sign's two versions, Resend's request), `lib/email/checkout-emails.test.ts`, `lib/calendar/ics.test.ts`,
  `testing/migration-040.test.ts`, `orders/order-view.test.ts` (Sign sends the versions).

### W89f2: pictures, the welcome's card, the bundle, the run in workerd, 040's rights
- **Pictures (WQ146)** (`email/pictures.ts`): the confirmation's product, event and gift card cards show their first
  picture, read from Sanity's published content when the email is made: a product's colour's gallery, an event's
  gallery, the gift card's gallery for its format (as the bag shows it); a gallery's first item, a video by its poster. A
  membership shows its plan's picture, as the welcome's card does (Wayne, 30 Nov follow-up); a session and a pass keep
  Figma's empty box. One POST to Sanity's query API (its CDN, published documents)
  for the whole email, 2 s at most (`PICTURE_TIMEOUT_MS`); late, failing, unconfigured or in a shape it shouldn't be: no
  pictures, never an error, the email still goes. Each is Sanity's image address at twice the 96 by 120 box, cropped round
  the hotspot, as a JPEG, with alt text (the editor's, else the card's title). A gift card's own email has no picture,
  and no picture's address or words carry a code. Plain `fetch` and plain shape checks, not Sanity's client or zod: the
  schedule's copy of this code is bundled on its own and those two added about 1 MB. A later try can differ from an
  earlier one by its pictures; Resend answers a changed email under a used key as "key already used", which the drain
  reads as sent when an earlier try of that row went unanswered (that one went), so it is still sent once (W90b2, below:
  with every earlier try answered it is a failed try).
- **Where the pictures are** (`server/email/resend.ts`): `NEXT_PUBLIC_SANITY_PROJECT_ID` and `NEXT_PUBLIC_SANITY_DATASET`.
  The routes have them (Next writes them into its build); the 5-minute schedule reads them as Worker variables, which
  `wrangler.jsonc`'s `vars` sets (Wayne, 30 Nov follow-up). Unset, an email goes with empty boxes.
- **The welcome's card (WQ147)**: the plan on the confirmation's own PurchaseCard (`PurchaseCardBlock`, through the
  generic email's `cards`): name, ACTIVE, the billing, the credits, the next payment, the card on file, the minimum term
  (monthly), and the plan's first image from Sanity when it has one (`membershipPlan.images`; none has today, and the
  membership card has no picture field), else the box.
- **The bundle**: `prettier`, `prettier/standalone` and `prettier/plugins/html` are an empty module in `wrangler.jsonc`'s
  `alias` (react-email imports Prettier only for `pretty`, which no email passes; `server/scheduled.test.ts` holds both).
  OpenNext's own build still carries one copy inside its handler (about 250 KB), out of wrangler's reach.
- **Proved in workerd** (W89f2 item 4; `briefs/W89f2-logs/workerd-harness.ts.txt`): the dry run's bundle in Miniflare on
  real Postgres made and sent all six kinds from its schedule, and the signed copy from the Sign route's (Next-built) copy.
- **040's rights**: the file now takes back DELETE, TRUNCATE, REFERENCES and TRIGGER after its GRANT, as the lead did on
  live (the database's default privileges give paddock_worker SELECT, INSERT, UPDATE and DELETE on each new table); the
  test databases' Worker role matches (`testing/database.ts`, WORKER_ROLE_SQL).
- Tests: `email/pictures.test.ts`, `email/outbox.test.ts` ("W89f2 (WQ146): the pictures on the confirmation", the
  welcome), `testing/migration-040.test.ts`, `server/scheduled.test.ts`.

## A line's figure, and the booking panel's Book now (W90a2)

Brief W90a2 (WQ148, WQ149, the lead's calls of 30 Nov). Reads, and the website's order with one more choice. No
migration; the staff routes and their recordings are as they were.

- **WQ148, a line's figure** (`orders/bag-quote.ts` `bookingFigure`; `contracts/bag.ts` `figure`): each booking and
  each event in the bag quote (both modes) gains `{ credits, money }`: the credits used on the line (each seat a
  membership or pass covers, and each add-on line an add-on credit covers, by its quantity; an add-on line is on a
  credit whole or paid whole, the rule's own, so three towels past two credits are paid) and the money paid on it (the
  paid seats or the private price, and every add-on's charge), added in whole pence, before the discount (the summary
  takes that off on its own line). An event's is its places' money and never a credit. The site writes it as "1 credit
  + £18", "2 credits" or "£75" and adds nothing. A quote isn't a stored answer, so no recording moves.
- **WQ149, Book now** (`orders/book-now.ts`): the checkout answer's `bookNow` is `direct` only when the order is
  signed in; holds only session bookings (one or more), each for the customer alone, kept, with no problem and none on
  the bag; leaves nothing to pay by any means (the amount due after credits is nothing, so no store credit or gift card
  either) and needs no card (no membership); the customer holds a date of birth; and they accepted the Health & Safety
  version of today (the info page's last published time, WQ94) at checkout on an earlier booking or event place of their
  own. Anything else is `checkout`. The version is read (Sanity, kept a minute) only for an order that passes everything
  else; unreadable, `checkout`.
- **Where the Terms acceptance is**: nowhere per customer. Every website order needs the Terms tick (`missingTicks`),
  and only a website order writes method `checkout` on the account holder's own place (`booking_guests` with
  `guest_type 'account_holder'`, or `event_attendees` with `attendee_type 'account_holder'`) with the version ticked, so
  such a place at today's version is the Terms and today's Health & Safety accepted together. A desk's (`in_person`) or
  an email link's acceptance never counts; a cancelled booking still does (the acceptance was made); an undone order took
  its rows with it.
- **The order** (`orders/website-order.ts` `bookNowOrder`; `contracts/website-order.ts`): `POST /api/v1/customer/orders`
  takes `bookNow: true` (a guest's order can't: its contract has no such key). Before anything is written the checkout
  quote is asked again for the order as sent, at the version read once, and anything but `direct` is refused
  `checkout_needed` (409 CONFLICT, the customer's words in `website-words.ts`; nothing written). Then the order as any
  checkout's: each booking's one place is the customer's own, named from their record and with their held date of birth,
  and the Terms and the Health & Safety waiver are their earlier acceptance carried over, recorded on the new place at
  that version with method `checkout` (`agreed` as sent is not read). T1 asks everything again under its locks,
  `confirmed` included. Nothing is left to pay, so T1 pays it and the route sends its emails, as any such order. The
  route's gates are unchanged: Turnstile's `pay` check is still asked (the panel runs the same unseen widget), the switch
  `website_orders` and the press limit too.
- Tests: `orders/book-now.test.ts` (the figure: credits only, money only, mixed, private, an event, three towels past
  the add-on credits, before the discount; Book now: a first booking, the page updated since, unreadable, money to pay
  (a guest, a paid towel, a Peak session, the credits unticked), no date of birth, signed out with no version read, an
  event or a membership beside it, someone else in the customer's place, a desk's or an email link's acceptance, an
  earlier event place accepted at checkout (and at the desk, by email link, or a guest's place), a day already booked;
  the press placed and recorded, refused each way with nothing written, a guest's body refused, a credit
  gone since the panel's quote).

## The credit rows' `covers`, and the offer (W90a3)

Brief W90a3 items 3 and 4 (Wayne, 30 Nov; WQ150). Reads only. No migration; the staff routes and their recordings are as
they were (a quote isn't a stored answer).

- **Why a place stayed on a credit with both kinds unticked.** The quote priced the ticks it was sent: a kind unticked was
  never used. The fault was on the page: W90a2 drew a ticked kind that "covers nothing" greyed and empty, and it read
  "covers nothing" as "this answer uses none of it". A pass beside a membership that took the place uses none, so it was
  drawn as if unticked while it was still ticked, and unticking the membership put the place on it.
- **`covers`** (`contracts/bag.ts`, each credit row; `orders/bag-quote.ts` `creditRows`): whether the kind would cover
  something in this order were it the only kind ticked. The order is priced again from the same facts with that kind
  alone (`priceFromFacts`, pure, no read), and the row asked of that price. A kind this answer uses covers. The page
  greys a ticked kind only when `covers` is false (a Core pass beside only Peak sessions; add-on credits with no add-on
  they can take).
- **The offer (WQ150, tightening WQ130):** shown with a public session the customer attends and no live membership
  (`active` or `past_due`, its last day not passed: WQ120's `has_live_membership`) or live pass at all
  (`has_live_pass`: not expired, with a session left; a pass with every session used is finished), whatever either has
  left this month or could cover here; or with a membership or pass chosen. With neither, nothing of theirs could cover
  the session, so the earlier "paid, with no credit that could cover it" is no longer asked.
- Tests: `orders/checkout-quote.test.ts`, "W90a3" (a membership and a pass: all ticked, the membership unticked, both
  unticked at the member's price on Core and on Peak, kinds that could cover nothing; the offer for a member with
  credits, one with none left this month, a past-due member, a pass holder ticked or not and with a Core pass on Peak,
  and nobody, with a used-up or expired pass).

## The W90b review's fixes, Worker side: the links, the 409, the renewal card (W90b2)

Brief W90b2 (the W90b review's S5, S6 and S8; the lead's calls of 1 Dec). No route, switch or migration; no staff
route's statement or answer changes, so no staff recording moves. The page's own fixes (S1 to S4, S7, S9) are the
website's: `web/CLAUDE.md`, "Paying on the checkout".

- **S5: a link's token goes after `#`** (`email/compose.ts`; `lib/routes/checkout.ts` for the page's own). The emails'
  three links are `/checkout/confirmation/<order>#token=…`, `/checkout/confirmation/<order>/receipt#token=…` and
  `/waiver#<link>`. What follows `#` never leaves the browser: it is in no request line and no Referer, so it can't
  reach Cloudflare's stored request logs (Workers Logs keep each request's address and headers for 7 days; their own
  redaction is a rule of thumb that left about 1 token in 170 whole, and no rule covers the Referer). The page reads
  `location.hash` and sends the token in a request's body, as every link route already takes it (W90c). The token itself,
  what it signs and how long it lasts are unchanged. As a belt, `wrangler.jsonc`'s `observability.redact_query_string`
  is on: nothing after `?` is kept either.
- **S6: Resend's "this key was used on a different request"** (`email/drain.ts`, `email/outbox.ts`). W89f read that 409
  as "sent". That is right only when the earlier request under the key was one Resend took, and Resend doesn't say
  whether it also keeps the key of a request it answered with an error. If it does: a first try answered 500, then a try
  that differs (a picture read this time and not last, a guest who has signed since), is answered 409 with nothing ever
  sent, and the row would have ended "sent" with no word to staff (for a gift card, its code reaching nobody). Now the
  409 counts as sent only when an earlier try of that row may have reached Resend unheard: its send had no answer (noted
  with the failed try), or its sender stopped part way (every try that records how it went clears its claim, so a row
  claimed again with a claim that ran out is noted then). The note is `details.unanswered` on the row, beside what
  `details` already held; it is never taken off. With every earlier try answered, the 409 is a failed try: tried again
  as any other and listed for staff at the sixth. An answer from something in front of Resend (a gateway's 502) counts
  as an answer: the safe side, since the worst of it is an email on the staff list that did go.
  - Not decided here (in the report): one no answer and one answered refusal on the same row, in either order, then the
    409. Built as the brief says (an earlier try with no answer: sent). W90d's test with the real key settles what
    Resend keeps.
- **S8: the card a membership renews on, by a link** (`orders/order-view.ts`). The order read gave the account's saved
  card as it is today to every reader. A link lasts 400 days and emails get forwarded, so by a link (and in the
  confirmation email, which is made from the link's read) it is now only ever the order's own: the card T2 kept on the
  order (the one that paid it, or the one a membership with nothing to pay today saved), or none. The signed-in
  customer's read still shows their saved card today. The contract's shape is unchanged.
- Tests: `email/outbox.test.ts` ("W90b2 S6" each way, the note kept with a waiver row's own detail, a claim that ran
  out; the three links after `#` and nothing token-shaped before it in any link or in the plain text; the confirmation's
  card after the account's card changes), `orders/order-view.test.ts` (the renewal card by a link and signed in, before
  and after the account's card changes, and with no card kept on the order), `lib/checkout/payment.test.ts` (the page's
  address, and `redact_query_string`).

## A waiver link is five parts, and the page that reads it first (W90d1)

Brief W90d1 (W90d test 4: a fresh guest waiver link opened as "This link is no longer valid"). No rule, route,
contract, switch or migration changes, and no link changes: every link already sent opens.

- **The cause was the page, not the Worker.** A waiver link is `<guest|attendee>.<row id>.<token>` and the token is
  `v1.<the second it ends>.<signature>`, so a link is five parts between dots. The waiver page reads it off the address
  (`lib/confirmation/link.ts`, `takeWaiverLink`) before it asks anything, and its own idea of a link was three parts:
  it took no link signed here, kept nothing, asked no route, and showed its own "no longer valid" words. Given the same
  link, the live route answered `sign`. Every test and story of the page (W90c) had a made-up link of three parts, and
  no real order could be opened while the switch was off.
- **Now** the page tells a link from anything else after `#` by its kind, a row and a token, and leaves whether it
  opens anything to `waiverLinkFits`. The order's token (`#token=…`) was never read by its shape and did not share this.
- **Held by** `server/http/link-token.test.ts` ("a link signed here is the link its page takes off the address"): the
  signer's own links, a guest's and an attendee's, written into an address as the emails write them, are taken whole by
  the page's own reader and open their row; and the order's token the same way, from the email's two addresses and the
  checkout's. A change to what is signed here, or to what the page looks for, that parts the two fails there.
- Noticed, not changed (the W90d1 report): the emails read `LINK_SIGNING_SECRET` trimmed (`email/resend.ts`, `given`)
  and the routes read it as it is stored (`http/link-token.ts`, `linkSigningSecret`). The live secret is stored clean,
  so they are one key today. (W90d2 made them one reader: the next section.)

## One reader for the link secret; Book now's way to the confirmation (W90d2)

Brief W90d2 (fixes from the W90d test run). No rule, route, contract, switch or migration changes; no link changes,
and every link already sent opens.

- **One reader for `LINK_SIGNING_SECRET`** (W90d1 noticed 1): `readLinkSecret` in `server/http/link-token.ts`
  (trimmed, then 32 characters or more; anything else is no secret). The routes read it through `linkSigningSecret()`
  and the emails through `emailSettings` (`server/email/resend.ts`), which the 5-minute schedule uses too. Before, a
  secret stored with a space or a new line at an end was two keys: every link an email carried was refused by the
  routes, while the checkout's own page still opened. The emails always signed with the trimmed secret, so trimming
  the routes' reading keeps every email already sent working, and on live (stored clean) nothing changes. The 32
  characters are counted after the trim for both, so a secret of 31 and a space is now no secret for either (the
  guest's order is refused `switched_off` before anything is written, as with none set).
  **Held by** `server/http/link-token.test.ts` ("one reader for the signing secret"): W90d1's test of the two
  readings, turned round: one key however the secret is stored, the emails' links open at the routes' checks, and no
  other file under `server/` or `app/` reads the secret from an environment.
- **Book now placed its order and the page stayed where it was** (W90d test 7, PAD-10055). Not a rule: the order, its
  booking and its emails were right. The website's frame (`components/frame/FramePanelsHost.tsx`) closed the booking
  panel by going back the panel's own history step and then asked Next for the confirmation; Next restores a history
  step with priority and throws away a page asked for just before it, so the page was never changed. Now the panel's
  step loses its mark and the new page takes its place, with no step back (at `/book`, where the address holds the
  panel open, nothing changed: it never took a step). The same way out goes to `/checkout` when Book now can't place
  the order at once, and it was broken the same way. The bag is untouched by an order placed at once (it holds the
  panel's booking alone, which was never in the bag). Held by the stories `Frame/Booking panel in the frame` and
  `lib/book/book.test.ts`; pressed on the real router before and after (the W90d2 report).
- The page's words for a card the bank refused (WQ174) are the page's own (`lib/checkout/words.ts`,
  `PAYMENT_WORDS.cardRefused`), shown when Stripe gave the card's own line. Settle's words here are unchanged:
  `SETTLE_WORDS.not_paid` is now what a customer reads only when there is no such line (3D Secure not completed, or an
  attempt an earlier visit left).

## The offer with a membership or pass already in the bag; the waiver view's `hasAccount`; the emails' plain text (W90d3)

Brief W90d3 (WQ179, WQ180, WQ181 and fixes from the W90d test run). No route, switch or migration. Two contract
changes, both additions: the bag quote's input takes `offerChosen`, and the waiver view's `guest` says `hasAccount`.
The wallet fault of that test run (Apple Pay chosen, no button and no Pay Now) was the website's own, in what it asked
Stripe.js for: `web/CLAUDE.md`, "Paying on the checkout".

- **The offer and a membership or pass already in the bag (WQ181).** On Wayne's test the checkout showed "Add a
  membership or pass" for a signed-in customer with a pass in the bag, the pass preselected, though the account already
  held a live pass. **Why:** the rule was `show: buying || (no live membership, no live pass, a public session
  attended)`. Anything of the kind in the bag (`buying`) showed the section before the account or the sessions were
  looked at. The account's pass was read (`has_live_pass`: it was live on the test account, checked on the live
  database) and never asked. The rule is now `offerShown` (`orders/checkout-quote.ts`):
  - nothing of the kind in the bag: as before (WQ130, WQ150, WQ151);
  - a membership or pass already in the bag (bought from its own page): never as an offer;
  - one chosen in the section itself on this checkout stays while it is still offerable, so the choice can be changed
    or taken back. Only the page knows that, so it says so: `offerChosen` on the checkout quote's input (set from a
    mark the bag keeps on the line, `fromOffer`, `lib/shop/bag.ts`). It changes only whether the section shows: never
    a price or a rule, and it never makes an offer of what is not one (a live membership or pass, no public session
    attended). The order's body never carries it;
  - and whenever the buyer still owes their own details there (below): the section's fields are the only place the
    checkout draws them, so without it the order could not be placed. Figma draws no checkout like that one (a
    membership or pass and nothing the buyer attends): where those fields should go is the lead's to say (the W90d3
    report).
- **The buyer's own details are asked once (`buyerOwes`, the same file).** Until W90d3 the buyer of a membership or
  pass always owed a name (a guest) and a date of birth in `buyer`, the offer's own fields, even with a session of
  their own in the order whose "You" fields had just asked both. With the section gone for a membership bought from
  its own page those fields had nowhere to be typed, and the order would have been refused for them. Now one who
  attends a session or an event kept in the order owes nothing in `buyer`: their own place holds their name and, unless
  their account holds one, their date of birth, checked there as it always was (18 or over), and the customer record
  already took both from that place first (`guestNames`, `holderDateOfBirth`). One who attends nothing owes them in
  `buyer` as before. `contact.dateOfBirthNeeded` says when (a guest's name comes with it), and the quote
  (`bag-quote.ts`) and the order (`website-order.ts`) ask the same. This is Figma's "Checkout — New (incl Membership)":
  Contact, the session, Payment and Confirm, with no offer and no second set of fields.
- **The waiver view's `hasAccount` (WQ179)** (`waivers/guest-waiver.ts`, `HAS_ACCOUNT_SQL`; `contracts/order-view.ts`):
  whether a customer record has the place's own email (trimmed, in any case, with a login or not), which is the
  checkout's own meaning of an email on file (`checkoutEmailOnFile`, WQ140). One yes or no, in `sign` and `signed` and
  in Sign's own answer, false with no email; nothing else of the account. The signed page then offers no "Create an
  account" to someone who has one. Safe to say: the page opens only by that guest's own signed link. The field is
  required in a strict contract, so a waiver tab left open across the deploy shows the page's fault words until it is
  reloaded.
- **The emails' plain text** (`email/compose.ts`, `plainTextOf`). The emails are laid out with tables, and to the text
  version a table's rows and cells were nothing, so a row's cells, a table's rows and two buttons side by side ran into
  one line ("…#token=abcGet help with this order"): a mail client that makes its own links from the text then took the
  next words into the address. Now a table row is a line of its own with its cells a space apart, a note beside a name
  stands apart, and a link standing by itself in a cell (a button, the wordmark) is a line of its own, so nothing
  follows its address but the line's end. A link inside a sentence stays in it. The HTML, who is sent what, and when,
  are unchanged.
- Tests: `orders/checkout-quote.test.ts`, "W90d3: the offer and a membership or pass already in the bag (WQ181)"
  (Wayne's case first; every case of the two rules; the first three fail on the old rule); `orders/website-order.test.ts`,
  "W90d3 (WQ181)" (a guest who attends and buys a pass is placed with no `buyer`, and their record is theirs by their
  own place; one who attends nothing still owes them, and a name on a delivery address is not theirs: no record is made
  in the addressee's name); `waivers/guest-waiver-account.test.ts` (each kind of record, both
  kinds of place, and the tie with the checkout's own check); `email/plain-text.test.ts` and `email/outbox.test.ts`,
  "W90d3 (W90d2 noticed 1)" (every email read against its own HTML: no address followed straight by a letter).

## An event's own switch for the Sauna & Cold Plunge Disclaimer; the credits rows; session and pass pictures (W90d4)

Brief W90d4 (WQ178, WQ183-WQ185; the lead's call of 2 Dec on the Event Waiver tick). Migration 041 (written, applied
by the lead with Wayne's yes before this Worker is pushed; the saved schema carries it). Contract changes: the checkout
quote's answer gains `ticks`; the waiver view's `waivers.healthAndSafety` may be null and Sign's `version` may be
missing or null; the order read's event attendee `waiverSigned` may be null; the staff attendee list's event says
`needs_disclaimer`; the desk's waiver flag can refuse `no_standard_waiver`; the shop's sessions say
`sanityServiceTypeId`.

- **Migration 041** (`supabase/migrations/041_events_needs_disclaimer.sql`): `events.needs_disclaimer boolean NOT NULL
  DEFAULT true`. No row is written: every event reads true, as before. Its Down drops the column (only after the
  Worker is back on W90d3). `testing/migration-041.test.ts`.
- **Where it comes from** (`catalog/sanity-sync.ts`, `app/api/sanity/webhook/route.ts`): the Sanity event's
  `needsDisclaimer`, "Needs the Sauna & Cold Plunge Disclaimer". Off only when it is exactly `false`; an event saved
  before the switch existed has no value and reads as on (the Studio draws it on too). Written on every publish, as
  `has_extra_waiver` is. `WEBHOOK_FIELDS` (`scripts/check-fast-level.mjs`) names it.
- **The one rule for a place** (`events/attendance.ts`, `STANDARD_WAIVER_OUTSTANDING_SQL`): the standard waiver is
  outstanding only when the event asks for it (`e.needs_disclaimer AND NOT ea.waiver_accepted`). Used by today's
  events and the waiver gaps, check-in (a place on an event that doesn't ask goes in with nothing signed, and "Mark
  signed" marks nothing standard on it), a guest's waiver link, the waiver emails' queue (`email/outbox.ts`) and the
  customer profile (`customers/read.ts`, the same words, held to it by `events/admin.test.ts`, "W90d4 (WQ178)": the
  customer's profile). The attendee list's event says
  `needs_disclaimer` (the screen reads outstanding itself). A waiver already signed stays as it is everywhere.
- **The desk's waiver flag**: the standard waiver is neither marked nor revoked on an event that doesn't ask for it
  (`no_standard_waiver`, `EVENT_ADMIN_NEW_WORDS.noStandardWaiver`, alone or with the extra one), by staff or the
  customer channel; the guard is in the statement too (`e.needs_disclaimer`). The extra one still is.
- **The checkout's ticks** (`orders/checkout-quote.ts` `waiverTicks`; `orders/bag-quote.ts` `orderWaiverTicks`): the
  safety tick for a session the customer attends, or an event they attend that asks for the disclaimer; the Event
  Waiver tick only for an event they attend with a waiver of its own. The quote answers them (`checkout.ticks`, kept
  lines only) and the order asks the same (`website-order.ts` `ticksAsked`, every line), so a page and an order can't
  differ. Until W90d4 the page showed the Event Waiver tick for any event, and the order asked and recorded it only
  for an event with its own waiver.
- **The order** (`website-order.ts`, `place-order.ts`): the customer's own event place records the standard waiver at
  checkout only when the event asks for it (a safety tick sent anyway, for a session in the same order or from a page
  drawn before the switch went off, records nothing on the event's place). The Health & Safety version is read before
  T1 when the customer attends anything and ticked it, as before; unreadable, an order with a session they attend is
  refused there as before, and one whose places are all events' is refused in T1 only if one of those events asks for
  the disclaimer (an event that doesn't needs no version).
- **A guest's waiver link** (`waivers/guest-waiver.ts`): an attendee's page asks the standard waiver only while the
  event's switch is on (`waivers.healthAndSafety` null otherwise) and the event's own when it has one. Asked for
  neither, a place that signed nothing has no page (`no_longer_valid`; its order owes no invite), and one that signed
  something before the switch went off shows it signed. Sign takes the Health & Safety version only from a page that
  showed that waiver: a version sent for a waiver not asked, or none for one asked, is `waiver_changed`, nothing
  signed; and the switch is read again under the event's hold, so one that moved between the read and the hold is
  `waiver_changed` too (never a standard signature with no version). An event that asks only its own waiver signs
  it alone (audit `which: 'extra'`), and an unreadable Health & Safety page doesn't stop it.
- **The order read** (`orders/order-view.ts`): an attendee's `waiverSigned` is null when the event doesn't ask for
  the disclaimer and the place never signed one. The confirmation email's notes follow it as the page's do
  (`email/compose.ts`: a place asked for nothing has no note, and its guest doesn't count for "Your guests need to
  sign…"); the invite says `disclaimer` false for an event that asks only its own waiver.
- **WQ185, the credits rows** (`orders/checkout-quote.ts` `creditRowsShown`, used in `bag-quote.ts`): a membership's or
  a pass's row only with a public session kept in the order (a session credit pays for nothing else), an add-on
  credit's only with a session booking kept in it. So a bag of a pass, a membership, a gift card, products or events
  alone has no credit row (the W90d test: a pass alone, "Session pass 0 used - 5/5 left", greyed). With a session there,
  a kind that can't cover it is still a row, greyed by `covers` (W90a3). Prices are unchanged: only the rows.
- **WQ183, pictures** (`shop/booking.ts`): a day's sessions say their service type's Sanity id
  (`sanityServiceTypeId`), so the site can keep the session type's picture with the bag line; and the confirmation
  email (`email/pictures.ts`, the one read) asks for the session types' and pass types' first images, which their cards
  show (none: Figma's empty box). The site's own reads are `web/CLAUDE.md`'s.
- Tests: `events/admin.test.ts` "W90d4 (WQ178)" (both ways at the desk: the list, today's events and gaps, check-in,
  the flag, the profile); `orders/order-view.test.ts` "W90d4 (WQ178)" (the quote's ticks, the order, an unreadable
  version, a guest's link and Sign each way, no invite for an event that asks nothing, a signature kept, the switch
  moving under Sign); `orders/checkout-quote.test.ts` "W90d4 (WQ185)" and "W90d4 (WQ178)"; `app/api/sanity/webhook/
  route.test.ts` (the switch each way); `email/event-waivers.test.ts`, `email/pictures.test.ts`, `email/outbox.test.ts`;
  `testing/replay-allowances.test.ts` (the recordings made before 041: the column at its start, the list's new field).

## The Event Waiver popup shows each event's own waiver; Send waiver email; the events list's switch (W90d5)

Brief W90d5 (the W90d4 review's S1; WQ187; W90d4 noticed 2; its Studio help text, WQ186, and the waiver page's Log
in focus ring, W90d4 noticed 3, are outside the rules). No migration. Contract changes: the bag
quote's checkout answer gains `eventWaivers`; two new staff routes with their own contract (`contracts/waiver-email.ts`,
exported last); the staff events list's rows say `needs_disclaimer`; `ADMIN_ACTIONS` gains two actions (43 in all).

- **The Event Waiver popup** (S1; `orders/bag-quote.ts` `orderWaiverTicks`, `components/checkout/Checkout.tsx`): the
  quote names the events whose own waiver the Event Waiver tick accepts (`eventWaivers`: the Sanity ids of the kept
  event lines the customer attends that have a waiver of their own, each once, in the bag's order: the same events the
  tick is asked for and the order records it against). The checkout reads each one's words once, by the waiver page's
  own server action (`app/waiver/actions.ts` `readEventWaiver`), and the popup shows them after Events settings'
  summary, a paragraph for each blank line, as a guest's waiver page does. A read that fails leaves the popup as it was.
- **Send waiver email** (WQ187; `waivers/staff-waiver-email.ts`, `email/outbox.ts` `queueInviteByHand`; `POST
  /api/v1/staff/bookings/guests/:guestId/waiver-email` and `POST /api/v1/staff/events/attendees/:attendeeId/waiver-email`,
  any active staff member, idempotent): queues the invite a website order queues (kind `guest_waiver`, the same row and
  `details`, so the same email, made as it is sent, and the same waiver page) to the place's own email, under a key of
  its own per press (`guest_waiver:<row>:<press key>`): a second press really sends a second email, the same press sent
  again writes nothing. Only while the waiver page would ask the place to sign (the same rule: not signed; for an event,
  the disclaimer while its switch is on or its own waiver at the current version) and before the session or event ends.
  Answered as data: `sent`, `nothing_to_sign` (signed, nothing asked, or cancelled), `no_email` (none, or only spaces),
  `ended`. Refused: a place that isn't there (the waiver flags' own reasons and words) and the booker's own place
  (`account_holder`: the invite is worded for a guest someone else booked, and an order sends the booker none). One
  transaction: the booking (or the event) held FOR SHARE first, as the waiver flags and Sign hold it; for `sent`, the
  outbox row and an audit row (`booking.guest_waiver_emailed` / `event_attendee.waiver_emailed`: the press's key and the
  outbox row's, never the address). The route sends it straight after commit (`sendOwedEmailsNow` by its key); the
  5-minute schedule sends it if that can't. The email asks the waiver page again as it is sent (`email/compose.ts`), so
  a guest who signs in between is sent nothing. Words: `waivers/failure-messages.ts` `STAFF_WAIVER_EMAIL_WORDS`.
- **The events list's switch** (brief item 4; `catalog/events.ts`, `contracts/admin.ts` `eventListRouteOutputSchema`):
  each row of `GET catalog/events` says `needs_disclaimer`, for Catalog → Events' "No disclaimer" badge. Not in the
  stamp (Sanity sets it; an edit isn't refused because it moved) and not in an edit's answer. The recordings made before
  W90d5 have no such field: `LATER_EVENT_ANSWER_FIELDS` (`testing/replay/compare.ts`) passes over it as `true` on a row
  of a list answer that both sides read as that list's event, as on the attendee list's event since W90d4.
- Tests: `waivers/staff-waiver-email.test.ts` (sent, a resend, each refusal and outcome, the switch off with no waiver
  of its own, the same email and page as the order's invite, a guest who signs before it goes, the press and the page
  held together place by place, the words); `waivers/staff-waiver-email-postgres.test.ts` (real Postgres: a press
  racing a booking's cancel, or a place's, waits on the booking's or the event's row and then answers nothing to sign,
  nothing queued; each with its control; a press on each kind of place); `orders/order-view.test.ts` and
  `orders/checkout-quote.test.ts` "W90d5 (S1)"; `lib/waiver/view.test.ts`; `components/checkout/Checkout.stories.tsx`
  "W90d5: two events, one with its own waiver"; `events/admin.test.ts` "W90d5 (brief item 4)";
  `testing/replay-allowances.test.ts` "W90d5"; `admin/helpers.test.ts` (43 actions); `server/staff-app-helpers.test.ts`
  "W90d5" (the staff app's thin call, its buttons and the badge).

## Each event's name over its own waiver; the waiver email's address trimmed; one hold, one race helper (W90d6)

Brief W90d6 (WQ188; W90d5 noticed 1 to 6). No migration, no contract change, no new route.

- **The Event Waiver popup** (WQ188; `components/checkout/Checkout.tsx` `withEventWaivers`): each event's own waiver
  has the event's name over it, as the bag's line names it (one event alone is still named); the summary has none.
  The page's own; nothing new is asked of the Worker or Sanity.
- **A waiver email's address** (noticed 4; `email/compose.ts` `waiverEmail`): the invite and the signed copy go to the
  place's email less the spaces round it, as the outbox records it (it was sent as typed). An address of spaces alone
  falls back to the outbox row's, as an empty one did. Held by `waivers/staff-waiver-email.test.ts` "W90d6".
- **One hold of a guest's booking** (noticed 5): `HOLD_BOOKING_OF_GUEST_SQL` is the desk's (`bookings/admin.ts`, W48
  review L2), exported; a guest's Sign (`waivers/guest-waiver.ts`) and Send waiver email import it. The statement is
  unchanged.
- **One `finishesWithoutWaitingOn`** (noticed 6): in `testing/admin-race.ts` beside `sessionBlockedBy`, taking `pg` as
  it does; the race tests of bookings, events and Send waiver email import it (their own copies are gone, the tests
  unchanged).
- Pointers (noticed 2, 3): the profile's standard-waiver rule is held by `events/admin.test.ts` "W90d4 (WQ178)" (the
  file `events/needs-disclaimer.test.ts` named before never existed).

## A pass or membership bought alone: the buyer's fields in Contact (W90d7)

Brief W90d7 (WQ182, and WQ181 whole). No migration, no new route; the contract's shape is unchanged (its comments
say where the fields are now).

- **`offerShown`** (`orders/checkout-quote.ts`) loses W90d3's last exception: a membership or pass already in the bag
  whose buyer still owed their own details kept "Add a membership or pass" on show, its fields being then the only
  place the checkout drew them. The page now asks them in Contact, so the section shows for one in the bag only when
  it was chosen in the section itself (`offerChosen`) and is still an offer. Display only: never a price or a rule.
- **What the buyer owes is unchanged** (`buyerOwes`): the quote's `contact.dateOfBirthNeeded` says when, a guest's name
  comes with it, the same words (18 or over: "Everyone must be 18 or over."), and the order asks the same. Held by
  `orders/checkout-quote.test.ts` "W90d3: the offer and a membership or pass already in the bag (WQ181)".

## The staff Orders page: PAD numbers, every line, the payment in parts, delivery or collection (W91a)

Brief W91a (the lead's notes of 2 Dec, gaps 1 to 5; W89e needs-decision 1, 30 Nov; WQ133). Reads only: no money moves,
no rule changes, no migration. One new staff route with its own contract (`contracts/order-detail.ts`, exported
last); additive, optional fields on four older reads (a staff app with W91a's types still reads an older Worker).

- **The order panel** (`orders/order-detail.ts`, `GET /api/v1/staff/orders/:orderId/detail`, any active staff member,
  through `adminRead` as the lines read; refusals in `ORDER_DETAIL_WORDS`): every line (the lines read's rows,
  unchanged, and the add-ons bought with a booking from `addon_order_lines`, each straight after its booking's line, or
  last when that line is on another order); a booking's places (who, and how each was paid) on its first line, a later
  line naming the order that lists them; what each line adds to the total (`counts_for`: nothing for an add-on on a
  credit, or a paid one an order before W05c counted inside its session line, by `ADDONS_INSIDE_LINE`); how it was
  paid in parts (card with brand, last four and wallet, from the order's record; the refund rules' own card figures,
  `loadOrderCardPortion`, with a membership's own payment apart (Q40); cash paid and handed back, `orderCashFigures`
  beside `CASH_LEFT_SQL`; each gift card by its last four (W89a L12); store credit; pass, membership and add-on credits
  by where they came from; the discount code); store credit given back on refunds as one figure; and Delivery (the
  address, Standard or Express from the `order.create` row, the postage line's charge) or Collection. Both sums are
  said, never made to fit: `lines_add_up` (the lines against `order_total`) and `paid_adds_up` (the money parts against
  the total less the discount). Live on 4 Dec only legacy PAD-10002 and PAD-10006 fall short.
- **PAD numbers** (`'PAD-' || order_number`): the stuck list names every order it lists by its number (one read for the
  whole list, `ORDER_NUMBERS_SQL`; an id that isn't a uuid, such as an email's key, is never sent) on its checkout,
  changed-elsewhere, claim, refund, warning and watched lines; the money list (`orderNumber`), a promo code's uses and a
  gift card's uses (`order_number`, null for a use with no order) carry it; the Orders list's search finds an order by
  "PAD-10052" or "10052" beside names and emails.
- **What a warning is about** (brief item 1): each stuck-list warning says `about`: `payment`, `subscription` or
  `email`, so the banner heads each kind with its own count (it counted all three as card payments).
- **The recordings** (`testing/replay/compare.ts`): `order_number` on a promo code's uses and on a gift card's uses
  (`w36-gift-card-redemptions`) is passed over as on the Orders list's rows (W89e), each on a row with that read's own
  fields, only as `PAD-` and a whole number of 10001 or more (a gift card use's null, for no order, stays a
  difference); the sweep's staff routes add the detail route.
- Tests: `orders/order-detail.test.ts` (each live test order PAD-10046 to PAD-10059 in its own shape, every line and
  every part adding up; the shapes no test order has; who may read it; the card words; the staff app's panel words on
  the route's own answers); `orders/stuck-list-numbers.test.ts`; `orders/admin.test.ts` "W91a (brief item 2)";
  the named differences in `orders/reconcile.test.ts`, `refunds/money-owed-list.test.ts`, `promo/admin.test.ts` and
  `gift-cards/admin.test.ts`; `testing/replay-allowances.test.ts` "W91a"; `server/staff-app-helpers.test.ts` and
  `server/staff-app-orders-page.test.ts` "W91a" (the thin call, the search, the banner's groups and words, the panel's
  words, the stuck list's numbers through the staff app).

## The account's Bookings and Events: four reads (W92a)

Brief W92a (the W92 account plan, 5.2; lead calls L-A1, L-A3, L-A17, L-A19; risks R1, R12; WQ103, WQ194-WQ196).
Reads only: nothing is written, no migration, no staff route changes. One new contracts file for the whole account
(`contracts/customer-account.ts`, exported last; the later W92 slices add theirs to it). The rule is
`customer/account-bookings.ts`; the customer is always the token's.

- **`GET /api/v1/customer/bookings`** and **`GET /api/v1/customer/bookings/:bookingId`**: step G's own booking reads
  (`bookings/admin.ts`) on the customer channel (`ownOnly` in every statement), with one statement of facts beside them
  (`BOOKING_FACTS_SQL`: times in London, minutes, band, the picture's Sanity id, the figures, the pay-by, the cut-offs,
  the add-on lines held). Upcoming (Payment needed among them, with its pay-by) soonest first; past and cancelled newest
  first (L-A17: a cancelled booking is under Past, tagged Cancelled, with what it held). Each card: the session, start
  and end, minutes, public or private, band, people, waivers "n of m", add-ons (`ready` = prepared), what it holds
  (price paid, which a cancel never lowers, plus its paid add-ons; credits = credit places plus add-on credits) and Add
  to calendar's facts while it is to come. The page adds each place (holder first, its price or credit, its waiver),
  each payment (`PAD-` number, this booking's share of the order, never more than the order took, how it was paid in
  the club's order and the website's card), the cut-offs and `offers`.
- **WQ197** (a W92a follow-up): each payment of a session booking also counts the credits its order used for the
  booking ("Paid 1 session credit", "£18 + 1 session credit"), as the staff order panel counts them
  (`orders/order-detail.ts`): the booking's credit places on the order that made it (its first booking line), an
  add-on's credits on its own order (every line, taken off since or not, as the money). No credit pays for an event, so
  an event booking's payments are money only (`customerPaymentSchema`; a session booking's is
  `customerBookingPaymentSchema`).
- **The cut-offs** (L-A3, L-A19): the real moments 24 hours (move, cancel) and 2 hours (add-ons) before the session's
  real start, written in London: across a clock change too (08:00 on 25 Oct 2026 closes at 09:00 BST the day before).
  `offers` is the first cut only, by the website cancel's own test (`startsWithinRealHours`, as `bookings/cancel.ts`),
  on a confirmed booking not checked in; Move never on a private booking (L-A19). Each change's own rule decides again
  when it is pressed.
- **`GET /api/v1/customer/event-bookings`** and **`GET /api/v1/customer/event-bookings/:eventBookingId`**: the
  customer's event bookings, upcoming soonest first (no date last), past and cancelled (by the customer, staff or the
  club's whole-event cancel) newest first; places held (still booked, or once cancelled, those cancelled with it), both
  waivers as the order read says them (W90d4: an event that asks none says none), the price paid, the payments, the
  cancel cut-off (Q43: the event's own, or its start) and `offers.cancel`, from `event_cancellation_quote`, the
  function the cancel itself asks, whole booking only (WQ196).
- **WQ103** (`customer/sign-in.ts` now exports `BOOKING_NOT_UNPAID_SQL` and `EVENT_BOOKING_NOT_UNPAID_SQL`, `ME_SQL`
  uses them, its text unchanged): a booking or event booking an unpaid order holds is listed nowhere and read as not
  found; an add-on line on an unpaid order is neither listed nor counted.
- **R1, R12, L-A1**: another customer's booking, a made-up id and one an unpaid order holds are all not found in the
  website cancel's own words (`CUSTOMER_CANCEL_WORDS`); no answer carries a staff field (special requests, cancel
  reasons, Stripe ids, who prepared or removed a line, staff names, money owed, dates of birth, the account email).
- Known gaps (the W92a report): money with no order of its own (a desk Move to a dearer session, Settle) is in what a
  booking holds but has no payment row; so are credits with no order (an add-on added at the Paddock with a credit when
  nothing else was due); a promo on add-ons in a shared order can make that order's share a little high; refunds, and
  credits given back, are not shown (W92f).
- Tests: `customer/account-bookings.test.ts` (through the four routes: the lists' order and tags, every field of a card
  and a page, payments, WQ103 each way, another customer's, the offers, a 23:30 session, both clock changes moment by
  moment against `startsWithinRealHours`, the event cut-off and Q43, no staff field in any answer; WQ197: a credit-only
  order, a pass credit beside money, a later order never takes the booking's credit, add-on credits on their own
  order).

## The account's Orders, Passes and Store credit (W92b)

Brief W92b (the W92 account plan, 5.2; lead calls L-A1, L-A11, L-A18, G19; risks R1, R12; WQ103). Reads only: nothing
is written, no migration, no staff route changes. Three reads are new (`contracts/customer-account.ts`); one order's page
is the confirmation's own read (`GET /api/v1/customer/orders/:orderId`, W89e), widened so it says the Paddock's orders
too. The rules are `customer/account-orders.ts`, `customer/account-money.ts` and `orders/order-view.ts`; the customer is
always the token's.

- **`GET /api/v1/customer/orders`**: every paid order of the customer's (refunded since or not), online and at the
  Paddock, newest first: its `PAD-` number, London day, where it was bought, its status, Total paid (the order page's
  own figure, `ORDER_TOTAL_PAID_SQL`) and a line for each thing bought, in the order page's order. A booking is the
  order's that made it (its first booking line, as WQ197): there it is the booking and its people; a later order with a
  booking line for it paid towards it (`booking_payment`); one that only added add-ons lists them. A gift card is its
  value, never its code (L12).
- **G19, the status**: Refunded and Part refunded are the order's payment. Otherwise an order with something to post or
  collect (a product; a physical gift card; one refunded since is left out) is Preparing while any of them waits (a
  product until staff tick it fulfilled, a gift card until they mark it shipped or picked up), then Dispatched when any
  went by post (a product on an order with an address; a gift card for shipping), else Collected. Anything else is
  Paid (sessions, events, memberships, a membership order too, passes, emailed gift cards). Nothing records "ready to
  collect", so it is never said.
- **The order read on the desk's shapes** (each checked in `customer/account-orders.test.ts`): `channel`; `paidBy`, what
  took the money left once credits, store credit and gift cards had paid (`card`: the website's payment, the saved card
  or the reader, `ORDER_PAID_BY_CARD_SQL`, which the account's booking payments now share; `cash`: recorded as cash, or
  as split with no card, as the refund figures count it; null when nothing was left); `membershipCharges` (a payment
  date change, with its new date; an older desk sale whose membership isn't on the account); `standaloneAddOns`; a gift
  card's `sentBy` and `fulfilled`; a pass's `expired` (London's date). A booking's places show only on the order that
  made it; a later order's money for it is `paidTowards`. A cancelled event booking's places are those it held (as the
  account's event page says them). WQ199: a private hire is priced as a whole (its places carry no price), so the order
  that made it gives its price as `hirePrice`, that order's booking lines for it ("Private hire £105" on both pages);
  null on a public booking and on a later order (its money is `paidTowards`).
- **`GET /api/v1/customer/passes`**: every session pass, the ones still to use first (soonest to expire first), then the
  used up and the expired (newest bought first): name, level, bought, expires, sessions left of total, and for a used-up
  pass the London day its last session was booked.
- **`GET /api/v1/customer/store-credit`** (L-A11): the balance now and every movement newest first, said by what it
  means (used on an order or a booking, a refund, a booking or event booking cancelled, added or taken off by the club,
  given back when a payment wasn't completed, a gift card moved, by the last four of its code only), never from the
  staff's note, never who made it, never the balance after. A refund given at or after its booking's cancel is that
  cancel's; one before it (a guest taken off, a cheaper move) is a refund for the booking.
- **WQ103** (`customer/sign-in.ts` now exports `UNPAID_ORDER_SQL`, `ORDER_WAS_PAID_SQL` and `PASS_NOT_UNPAID_SQL`;
  `ME_SQL` uses them, its text unchanged): an order still being paid, or whose payment failed, is in no list, nor is its
  pass or its store credit row; by its address its page says only that (the confirmation's words). While a checkout is
  being paid its store credit is already held, so the balance is lower than the listed rows add up to until it is paid
  or undone.
- **R1, R12, L-A1**: another customer's order, and a made-up one, are not found in the same words; no answer carries a
  staff field (notes, reasons, failure words, Stripe ids, staff names or ids, dates of birth, refund figures, money owed,
  gift card codes).
- Known gaps (the W92b report): a refund is shown on the order page as a whole (Refunded, Part refunded, each refunded
  line), not as its own rows with amounts (W92f); a card reader keeps no card's details, so a desk card payment is
  "Card".
- Tests: `customer/account-orders.test.ts` (the list's order, statuses and lines; every desk shape on the order page:
  cash, reader, saved card, split, store credit, gift card, a part refund, a refunded order with a cancelled event, a
  yearly membership on the reader, a payment date change, an older desk membership, a guest added at the desk, add-ons
  on their own; WQ103 each way; another customer's; no staff field; the contract), `customer/account-money.test.ts`
  (the passes' order and states; every store credit reason and its words; WQ103; no note, maker, balance after or
  code), `orders/order-view.test.ts` (the website shape keeps its answer).

## The account's Membership (W92c)

Brief W92c (the W92 account plan, 5.2; lead call L-A1; risks R1, R12; G7; WQ103, WQ194). Reads only: nothing is
written, here or in Stripe, no migration, no staff route changes. One read is new (`contracts/customer-account.ts`);
the rule is `customer/account-memberships.ts`; the customer is always the token's.

- **`GET /api/v1/customer/memberships`**: every membership of the customer's, ended ones too: the running ones first
  (oldest first), then the ended (the latest to end first). Each is its plan's name, level and billing (none kept reads
  monthly, as W40 takes it), its state, its first day, the day it ends, the credits reset day, each credit period ending
  today or later ("X of Y left", or unlimited, with each session its credits paid for: its London day and its session
  type's name, newest first), the add-on credits held and what the plan gives, the Herd, the next payment (the plan's
  price for the billing on `next_renewal_date`), the minimum term (monthly: 2 months, and whether a cancel now would end
  at the next renewal), the account's saved card, and a failed payment's facts.
- **The state, by London's date**: ended once cancelled (only an `active` membership gives credit,
  `credits/credit-options.ts`) or past its last day (`cancel_effective_date`); payment failed while past due;
  cancelling while it has a last day (it ends the day after: W40's end date); else active. A payment date change keeps
  the row active (Stripe's "trialing" is never stored), so it reads as active with its moved renewal as its next payment.
  `paused` (written by nothing) and no status read as active. An ended one's day is its end date, or, refunded with no
  last day kept, the London day its line was refunded; never a day still to come (Stripe can end a subscription before
  the last day kept: today in its place).
- **The Herd day**: the first day `refresh_herd_flags()` makes it Herd: yearly, its first day; monthly, the first of the
  four days from start + the waiting months (`membership_settings`) on which the job's own test passes (a start on 31
  August joins on 1 March). Not told when the club set it by hand (`herd_override`, never sent), nor, before the Herd,
  when the membership ends first (a cancelling one whose end day comes on or before it).
- **WQ194, a failed payment's next try**, read from Stripe (two reads, nothing sent, only for a past-due membership, one
  after another inside the request's Stripe deadline): the subscription (its customer must be the account's Stripe
  customer), then its newest invoice. Open, with `next_payment_attempt` (before any `cancel_at`): tried again that London
  day; open with none, or the subscription ended or ending: no further try ("the membership is about to end"); paid
  already, voided, written off, or Stripe not read: nothing said of a try. What is still to pay is the open invoice's
  `amount_remaining` when read, else the plan's price; the day it was due is `next_renewal_date` (it stays on the unpaid
  renewal). The bookings to pay are those its credits paid for that wait for a payment
  (`flag_uncovered_credit_bookings`), with the soonest pay-by.
- **WQ103** (`customer/sign-in.ts` now exports `MEMBERSHIP_NOT_UNPAID_SQL`, which `ME_SQL` uses, its text unchanged): a
  membership an unpaid order sold is listed nowhere; a session a period's credit paid for is counted in "left" while an
  unpaid checkout holds it (its credit is held) but not named, and a booking to pay that one holds is not counted.
- **R1, R12, L-A1**: never the subscription's or the customer's Stripe ids, the Herd override, a payment date change's
  fields, notes or staff. (W92c left out bonus add-on credits too; from W92c2, WQ201, they are spendable, so the read
  sends them: `addOnCredits.bonus`.)
- Noticed (the W92c report): nothing refills add-on credits each month (`addon_credits_remaining` is set at purchase and
  only spent, given back or changed by staff): W92c2 (migration 042) tops them up each credit period; and the database
  gives a credit period only from its first day, so the next period is never there ahead of time.
- Tests: `customer/account-memberships.test.ts` (every state; a date change waiting; eleven memberships in their order;
  the four ways to end; unlimited and yearly; the Herd day at a month's end, by hand and with the setting changed;
  add-on credits; London's date in summer; WQ103 each way; another customer's id ignored and no token refused; no staff
  field; the next try from the fake Stripe: summer and winter days, none, unknown six ways, reads only, no Stripe for a
  customer with no failed payment). The fake's renewal invoice now has `next_payment_attempt` (`setNextPaymentAttempt`).

## Add-on credits each credit period, and the bonus (W92c2, migration 042)

Brief W92c2 (WQ201, Wayne 4 Dec 2026; staff +N and −N: Wayne's "Bonus" answer the same day). Migration 042 is not
applied by the brief: the lead applies it, with Wayne's yes, before batch 1's push, and the Worker goes the same day.

- **Two counts on the membership.** `customer_memberships.addon_credits_remaining` is the credit period's own:
  042's `allocate_membership_credit_periods()` sets it to the plan's `addons_included` whenever it gives a membership a
  new credit period after its first (set, not added: unused ones don't roll over, as session credits don't) and names
  that period in `addon_credits_period_id` (null until the first top-up: what the purchase gave). `bonus_addon_credits`
  is what staff gave: never reset (it rolls over until spent) and never touched by the top-up. The Herd rule is as
  before (only a Herd member spends either; a member not yet in the Herd is topped up all the same). The count stays on
  the membership, rather than one count per period on `membership_credit_periods`, because every reader and writer
  already uses it (the claims, the staff dialog, the Customers page, the website): one column names the period it is
  for, and each line records where its credits came from.
- **The spend order** (`credits/addon-credits.ts`): the period's own first, then the bonus, line by line in the order
  given (`bonusPerLine`). A claim is one guarded UPDATE (`CLAIM_ADDON_CREDITS_SQL`: Herd, enough of each, and bonus only
  once the period's own are all taken). A line paid with them records `addon_order_lines.addon_credits_period_id` (the
  membership's when spent) and `bonus_credits_used`: New Order and the website through `write-booking.ts`
  (`place-order.ts`'s `addonPeriodLeft`, from the basket's facts), Add Guest through `bookings/add-guest.ts`
  (`ADDON_COUNT_SQL` under the membership's lock, then the claim). What a member can spend (credit options, the
  basket's checks, the checkout's choice) is both together (`spendable`).
- **Every give-back puts each part where it came from**: the bonus part to the bonus always; the period part to the
  count only while the count is still for the period it was spent in (`IS NOT DISTINCT FROM`, so a credit spent before
  the first top-up goes back until that top-up). Remove add-on and Cancel & Refund (`ADDON_CREDITS_BACK_WHILE_ACTIVE_SQL`,
  an active membership only, as before): a line whose month has passed says so (`addonCreditPeriodOverNote`) and,
  nothing back, is stamped `none`; their claims record `bonusReturned` and `periodId`, so a refused card refund's undo
  takes back exactly what was given (`TAKE_ADDON_CREDITS_BACK_SQL`: never below zero, and none of the period part once a
  new period has reset it). The reader and Add Guest flows' undo reads the snapshot's `from_bonus` and `period_id`
  (`ADDON_CREDITS_BACK_SQL`); an undone order and a held order closed by hand read the lines themselves
  (`addonCreditsBackFromLines`).
- **Staff +N and −N** (`memberships/credits.ts`): +N gives bonus credits (they roll over); −N takes the bonus first,
  then the period's own, never below zero of both together. The dialog's words are unchanged; the answer carries
  `bonus_addon_credits` and the audit row `bonus: { before, after }`.
- **What screens read.** The checkout's add-on row: `left` and `of` the period's own after this order, `bonus` the bonus
  left after it ("1 used - 0/1 left this month + 2 bonus"; "1 used - 2 bonus left" with a plan that gives none). The
  account's Membership card: `addOnCredits.bonus` ("1 of 1 left + 2 bonus"; "2 bonus credits"). Staff: the Customers
  page already shows "(+N bonus)", and New Order's picker counts both; `addon_credits_period_id` is never sent
  (`CUSTOMER_COLUMNS_NOT_SENT`).
- **Locks.** The function now also updates the rows of the memberships it gives a new period, inside its own
  statement. Inside an order's transaction (a buy-new T1, or a reader membership's finalise) it can wait on another
  member's row, or rarely deadlock, only on the day that member's new period is due and before the hourly job has given
  it: T1 tries again once (`inTransaction`), and a claim made from a read taken before a top-up refuses (it fails safe).
- **The window.** Between 042 and the Worker's push, the Worker of the day writes lines with no period and gives a
  returned credit back to the count whatever the period: push the Worker the same day.
- Tests: `credits/addon-credits-routes.test.ts` (through the routes: the spend order and each line's record in New
  Order; Add Guest and its declined flow; Remove add-on and Cancel & Refund within the month and after a real top-up; a
  refused card refund's undo; a declined New Order; a reader cancel, within the month and after a top-up; a held order
  closed by hand), `credits/addon-credits.test.ts`, `testing/migration-042.test.ts` (the file and its Down; the saved
  schema carries it; the top-up cases, a rerun, the ineligible, mark_paid and the hourly job; the claim's guards;
  returns each way; the CHECKs; the worker role), `orders/place-order-postgres.test.ts` (the booking writer's claim on
  real Postgres: no bonus while the period's own are left, and nothing claimed when either count is short of the split),
  `orders/checkout-quote.test.ts` (the row), `memberships/credits.test.ts` and
  `credits-postgres.test.ts` (+N and −N), `customer/account-memberships.test.ts`, `lib/account/membership.test.ts`,
  `lib/checkout/checkout.test.ts`; the stories (Account/Membership "Bonus add-on credits", and at 320; PaymentSection's
  bonus row, and on a phone). Each new test fails on the code before W92c2 (but the new helper's own file).

## The W92c2 review's fixes: a replaced membership's bonus, a held order's words, two memberships online (W92c2a)

Brief W92c2a (the W92c2 review, 5 Dec 2026; WQ203). Migration 042 is amended, still not applied.

- **A replaced membership's bonus moves with it (WQ203; must-fix 1).** A buy-new that replaces a membership (T2's
  `PAID_SQL`, `orders/finalise-order.ts`) moves the old row's `bonus_addon_credits` to the new one in the same
  statement (`carried`, from the statement's snapshot; `replaced` zeroes the old row's), so the bonus is never on both
  rows nor on neither. Its month's own don't move. T2 locks the replaced row first (`REPLACED_MEMBERSHIP_LOCK_SQL`,
  straight after the customer, as LOCK_ORDER has it), so a staff +N or −N (`CREDIT_ADJUSTMENT_LOCK_SQL`, the same row)
  is wholly before T2's snapshot or waits for its commit: without it, the UPDATE that waited would follow the row's
  newest version while `carried` kept the count from before. `order.paid` records `bonusCarried` (only when some). A
  membership line's refund (R1, `orders/refund-lines.ts`) leaves the bonus as it is; its claim records
  `bonusAddonCredits` (only when some) for the record only, and its undo writes none back (an absolute write could undo
  a staff change made since).
- **An undone order and a held order closed by hand say what came back (should-fix 3).** `addonCreditLinesBackSql`
  (`credits/addon-credits.ts`) reads each credit line beside the membership's period as the give-back's own statement
  found it (the `credits` CTE returns `addon_credits_period_id`): `periodBack` (only while the period is the line's) and
  `bonusBack`. When some credit didn't go back (its month has passed), the `order.undo` and `order.close` rows record
  `addonCreditsBack` (only then), and the close's answer is `CLOSE_WORDS.held_order` with "everything else the order
  held (…)" and "last month's add-on credit for Towel couldn't be given back" (`addonCreditsNotBackWords`, a line per
  add-on), not "everything".
- **Two memberships online (should-fix 4).** An `auto` add-on's credit comes from `own_addon_membership`
  (`orders/load-basket.ts`, with an `auto` booking): the customer's live Herd membership (active, not past its cancel
  date) with the most add-on credits to spend (the period's own and the bonus together), the newer of two with as many.
  `chooseAddonCredits`, `withOwnAddonCredits` (the check), `addonPeriodLeft` (T1's split) and the checkout's add-on row
  (`bag-quote.ts`, counting the lines on that membership only) read it. A seat's session credit is still the newest
  membership's with a level (`own_membership`, WQ112), which no longer carries add-on counts. The locks were already
  right: with an `auto` add-on every active membership of the customer is locked before the facts are read.
- **An unlimited plan's add-on credits say when they reset (should-fix 7).** The account's `addOnCredits.resetsOn`
  (`customer/account-memberships.ts`): the running period's `until`, only on an unlimited plan's card (it has no
  `creditsResetOn`), while the plan gives some or some of the period's own are held, and the membership runs on past
  that day. The website draws "Resets on 28 December" under them (`lib/account/membership.ts`; draft words).
- **Staff reads.** `memberships/list.ts` sends `bonus_addon_credits` (Subscriptions' "(+N bonus)", should-fix 2).
- **042's words (must-fix 2; should-fixes 5 and 6).** Without 042 this Worker can't take any booking order, undo any
  order, close a held order by hand or remove any add-on: the header says so and makes the "checks after" a gate before
  the push. A fourth check first (no add-on line below zero), a fourth check after (the two CHECKs), and the Down's
  note: bonus given after 042 goes into the count, with Wayne's yes, before the Down.
- Tests: `orders/membership.test.ts` (the bonus moves; `bonusCarried`), `orders/membership-postgres.test.ts` (a staff
  change racing T2's carry, on real Postgres), `orders/membership-refund.test.ts` (the claim's `bonusAddonCredits`),
  `credits/addon-credits-routes.test.ts` (a held order closed by hand after a new period: its words and record, and
  through the undo), `orders/checkout-quote.test.ts` (two memberships: one Herd, one not; both Herd, the most and a
  tie; the order spends there), `customer/account-memberships.test.ts` and `lib/account/membership.test.ts` (the reset
  day both ways), `testing/migration-042.test.ts` (the amended header and checks), `server/staff-app-helpers.test.ts`
  (the Subscriptions cell and the credit dialog's header), the Account/Membership story "Not drawn". Each new test
  fails on the code before W92c2a (the report gives each run).

## The account's Dashboard; the saved card's expiry; booking reminders (W92d, migration 043)

Brief W92d (the W92 account plan, 5.2 and section 2; lead calls L-A1, L-A14, L-A15; G16; backend log 28). Migration 043
is not applied by the brief: the lead applies it, with Wayne's yes, before batch 1's push (after 042), and the Worker
goes the same day. Without 043 this Worker can't finish any card order (T2's `PAID_SQL` names its columns), replace a
card (K1) or read the Dashboard; and from W92e on it can't read a customer's details (`customer/details.ts`, GET
`/api/v1/customer/details`: the signed-in checkout stops on that failed read, and Personal info can't load) or save
Personal info or Preferences (`customer/account-details.ts`: every save takes the customer's row by `LOCK_SQL`, which
names `booking_reminders`). W92e2: if the Worker goes back to before W92d and 043 stays, the lead clears every expiry
before a W92d-or-later Worker goes again (043's footer has the step and its check) and turns `card_expiry_fill` on.

- **043**: `customers.saved_card_exp_month` and `saved_card_exp_year` (both or neither; a month 1-12 and a four-digit
  year: `customers_saved_card_expiry_check`) and `customers.booking_reminders boolean NOT NULL DEFAULT true`.
- **The expiry is written on every card save (L-A15)**, with the card, by the two writers of `saved_payment_method_id`,
  from what the save already read (no Stripe call of its own): T2's `PAID_SQL` (`orders/finalise-order.ts`, its
  `customer` step; the card from `saveCard`) for the website's "Save this card" and a membership bought online
  (`orders/website-settle.ts`, `resolveOnlineCard`: the PaymentIntent's or SetupIntent's card, else the charge's), and
  a reader order that saves the card (`orders/reader-order.ts`, `resolveSavedCard`: the tap's generated card, else the
  tap); K1 (`customers/saved-card.ts`, `replaceCustomerCard`) for Replace card. A card Stripe gives no expiry for (or
  one that isn't a month and a four-digit year: `cardExpiryOf`, `stripe/saved-card.ts`) saves with none: never a
  failed save. A T2 that saves no card leaves both columns as they were. The audit rows are unchanged (no expiry in
  `customer.card_saved`).
- **The fill (L-A15)**: cards saved before 043 have no expiry. `customers/card-expiry-fill.ts`, run by the scheduled
  handler after reconcile (`scheduled.ts`, its own try: a fault there never stops the run), behind the ORDER_SWITCH kind
  `card_expiry_fill` (off unless named: off, it reads nothing and asks Stripe nothing). Each run (every 5 minutes) takes
  up to 5 such customers in random order (so one Stripe can't read never holds the rest up), reads each card from Stripe
  (`paymentMethods.retrieve`, a read), and writes only the two expiry columns, and only while the card is the same one
  and still has no expiry (a save since is kept); the customers trigger stamps `updated_at`. WQ204 (W92d follow-up, in
  W92e): the same statement, from the same read (no other Stripe call), writes the card's last four and brand too, each
  only where the row has none (null or blank) and Stripe gave one; a value held is never written over (live on 5 Dec, 2
  of the 7 saved cards had neither, so the account showed no card for them). No audit row. One that can't be read, or
  has no expiry, is left as it was (its last four and brand included) and read again a later run. Its log line `card_expiry_fill.run`
  (only from a run that read a card) counts each outcome and how many are `left`; the lead turns it off once `left` is
  0, or once `left` stops falling and each run's line counts only `failed` and `noExpiry` (while the kind is on, those
  cards are read again every run: at most 5 Stripe reads a run).
- **`GET /api/v1/customer/dashboard`** (`customer/account-dashboard.ts`): the Dashboard in one read, made from the
  account's reads so it always says what the pages say (WQ103 included): `readMe` (first name, sections),
  `listCustomerBookings` (the next visit: the soonest still to come, a Payment needed one included, with `daysAway`, London
  days from today; the Payment needed bookings), `listCustomerEventBookings` (the next event), `listCustomerMemberships`
  (a stat per running membership; Stripe read only for a failing one, as that page), `listCustomerPasses` (a stat per
  active pass), `readCustomerDetails` (Your info: the phone, a whole address and a chargeable saved card only when
  held), and one statement of its own: London's today, the store credit (null unless there is some to spend), the card's
  expiry and whether today is in or past its last month, the preferences (Email news and offers `marketing_consent`, Text
  messages `sms_consent_at` kept, Birthday treat `birthday_marketing_consent` only with a date of birth (G16, else null),
  Booking reminders `booking_reminders`), and the next visit's days.
- **Needs your attention (L-A14)**, in this order: each running membership whose renewal failed (its plan, billing, card
  and `paymentFailed`, as the Membership page has them); each Payment needed booking still to come (soonest first); the
  saved card from the first day of its last month (`expired` from the first day after it; still listed: it is the card
  saved until it is replaced); each active pass whose last day is within 14 days (`PASS_EXPIRING_DAYS`, today's
  included); each cancelling membership and the day it ends.
- **R1, R12, L-A1**: the customer is the token's; every field is named in `customerDashboardOutputSchema`; never the
  card's payment method, a Stripe id, a note, staff or the date of birth.
- Tests: `customer/account-dashboard.test.ts` (Figma's Full: the stats, the seven attention items in order, the next
  visit past a cancelled and a held booking, the next event, info and preferences; the stats as the pages read them; a
  sparse brand-new account with no Stripe; another account's preferences and half an address; London days for the next
  visit in summer; the card from the first day of its last month in winter and summer, and expired after it; no item
  without an expiry or a chargeable card; a pass at 14 and 15 days across London's midnight; another customer's id
  ignored and no token refused; no staff field), `customers/card-expiry-fill.test.ts` (the switch, one read per card,
  five a run, the two columns only, faults and changes on the way, the budget, the code's shape), `scheduled.test.ts`
  (the fill after reconcile, its log, a throwing fill), `orders/website-order.test.ts`, `customers/saved-card.test.ts`,
  `orders/reader.test.ts` and `orders/reader-postgres.test.ts` (the expiry on each save, none when Stripe gives none),
  `orders/kinds-off.test.ts` (the new kind), `testing/migration-043.test.ts` (Up and Down; its header and checks).

## Personal info, Preferences, and the account's Resend buttons (W92e)

Brief W92e (the W92 account plan, 5.2 "W92e"; lead calls L-A1, L-A2, L-A10; G5, G15, G16, G18). No migration: the only
column new to a write is 043's `booking_reminders`. Every write here is the customer's own, behind the ORDER_SWITCH kind
`customer_details` (L-A2: off unless named; the lead turns it on after the live check).

- **The switch** (`customer/account-switch.ts`): each write route's `gate` (`customerDetailsGate`), which `defineRoute`
  runs after the input is checked and before the Idempotency-Key is claimed. Off, the press is refused `ACCOUNT_PATH_OFF`
  (501, a new error code, added last) with `reason: 'switched_off'`, `kinds: ['customer_details']` and "Sorry, we can't
  make this change online right now. Please try again later.", and nothing is stored (no key row: the same press works
  once the kind is on). The reads (details, preferences, bookings, orders) answer either way.
- **The customer edit rule** (`customer/account-details.ts`): what was sent is checked before anything is read (the
  contracts are strict objects, so an email, a date of birth or a store credit sent is refused `details_needed`; then
  first and last name are required after trimming and a postcode must be a UK one, `UK_POSTCODE`, in the checkout's
  field words); then ONE transaction: the customer's own row FOR NO KEY UPDATE (the only lock Save address and
  Preferences take; Save details takes more since W92e2, below), compared with what was sent: nothing different writes
  nothing (no audit row); else one UPDATE and the audit rows. Answers what the page shows next (the details read, or the
  preferences).
  - `POST /api/v1/customer/details` {firstName, lastName, phone}: a blank mobile saves none. `customer.details_changed`
    names the columns that changed (`changed`), never their values. Since W92e4 it also takes `seen`, and writes only
    the fields changed on the page (below).
  - `POST /api/v1/customer/address` {address: {line1, line2, city, postcode} or null}: the postcode saved upper-case;
    null takes the four columns off (`removed: true` on the same audit row). `country` is never written (WQ95: UK only).
  - `GET` and `POST /api/v1/customer/preferences` {emailNews, textMessages, birthdayTreat?, bookingReminders}: the
    Dashboard's four, as it reads them (G16): `marketing_consent`; `sms_consent_at` (stamped when turned on, kept while
    on, cleared when off); `birthday_marketing_consent`, read null without a date of birth (the page shows no switch;
    turning it on without one is refused `no_date_of_birth`, left out it is kept); `booking_reminders` (nothing sends a
    reminder until W92p). One audit row per change: `customer.marketing_consent`, `customer.sms_consent`,
    `customer.birthday_consent`, `customer.booking_reminders`, each with the new value, `channel: 'customer'` and
    `how: 'account'`.
  - Never the email (W92j's Change email), the date of birth (staff only), the saved card (W92h), store credit, money,
    Stripe or an email.
- **Resend waiver email** (`waivers/staff-waiver-email.ts`, staff's Send waiver email rule with a customer channel):
  `POST /api/v1/customer/bookings/guests/:guestId/waiver-email` and `POST
  /api/v1/customer/event-bookings/attendees/:attendeeId/waiver-email`. The place's booking (or event) held FOR SHARE
  first, as staff's press holds it, but only on the customer's own booking (`HOLD_OWN_BOOKING_OF_GUEST_SQL`,
  `HOLD_OWN_EVENT_OF_ATTENDEE_SQL`), then the place's row FOR NO KEY UPDATE (`OWN_GUEST_PLACE_SQL`,
  `OWN_ATTENDEE_PLACE_SQL`): another customer's place, or one not there, is not found in the same words; the holder's
  own place is refused `own_place`. Staff's outcomes are website refusals: `nothing_to_sign`, `cancelled`, `ended`,
  `no_email`; then `payment_open`, a session guest's while a payment is open on the booking (W92lmn2, the last section).
  L-A10, under the place's lock: one per 10 minutes and 5 a London day per place (`RESEND_LIMITS`,
  `customer/resend-limits.ts`), counting every `guest_waiver` email of the place (the order's own invite and staff's
  too), never the press's own key (a press sent again is not a second email). One outbox row per press
  (`guest_waiver:<place>:<press key>`, as staff's), sent straight after commit (`sendOwedEmailsNow`; the 5-minute
  schedule if that can't), and staff's audit row (`booking.guest_waiver_emailed`, `event_attendee.waiver_emailed`) with
  the customer as actor and `channel: 'customer'`. The answer is `{status: 'sent'}`: the page says its own words.
- **Resend gift card** (`customer/gift-card-email.ts`): `POST /api/v1/customer/orders/:orderId/gift-cards/:giftCardId/email`.
  ONE transaction: the card on one of the customer's own paid orders (the line's order; another's, a wrong order or one
  still being paid is not found in the same words), held FOR NO KEY UPDATE; refused when it isn't sent by email
  (`not_emailed`), is voided or its line refunded (`voided`), or its last day has gone by (`expired`, London's); at most
  3 a London day, counting every `gift_card` email of the card (the order's own included). The email is the order's own
  (kind `gift_card`, compose.ts makes it as it is sent and sends a voided card nothing) under the press's key
  (`gift_card:<card>:<press key>`, outbox.ts `giftCardByHandKey`), only to the address on file (the recipient's, else
  the buyer's: QUEUE_ORDER_SQL's rule), never one the press names; audit `gift_card.emailed` (the customer, the press's
  key, the outbox row's key, the order; never the address or the code).
- **The flags the pages show** (`customer/account-bookings.ts`, `orders/order-view.ts`): `resendWaiver` on a place (a
  guest's place, not signed: for an event either waiver it asks, with an email, on a booking still to come and not
  cancelled; a session's Payment needed included, and none with a payment open on it: W92lmn2), with `guestId` or
  `attendeeId`; `resend` on a gift card (digital, not voided,
  its line not refunded, its last day not gone by), with `giftCardId`. A flag only shows the button: the rule above
  decides, and refuses a press the flag would not have shown.
- **Words** (`customer/account-words.ts`): every refusal names its reason (`CUSTOMER_ACCOUNT_REFUSALS`) and its message
  in `details`, so the website shows the Worker's words.
- Tests: `customer/account-details.test.ts` (the three writes: saved, audited, nothing changed, required, extra fields
  refused, own only, a press sent again, the address taken off, each consent on and off with its audit row,
  `sms_consent_at` kept, no date of birth, the switch off for each write with nothing stored), `customer/resends.test.ts`
  (each resend sent once per press with its outbox row and audit row; L-A10's limits with the order's own email counted,
  London's day in summer; every refusal in the website's words; the gift card email the same as the order's own),
  `customer/resends-postgres.test.ts` (real Postgres: two presses at once take turns on the place's or the card's row,
  two Preferences saves on the customer's, each with a control), `customer/account-bookings.test.ts` and
  `customer/account-orders.test.ts` (the flags), `orders/kinds-off.test.ts` and the switch lists (the new kind).

## Batch 1's fix-up: Preferences from an older page, a changed name, consents at checkout, the fill (W92e2)

Brief W92e2 (the W92 batch 1 review's should-fixes 1-10; WQ205, WQ206; the lead's queue). No migration: 043's words
amended (043 and 042 stay unapplied).

- **Preferences from an older page** (`customer/account-details.ts`, `saveCustomerPreferences`): the Save sends `seen`,
  the four switches as the page showed them (its read, or its last save's answer), beside each as it now is. A switch
  is written, and audited, only where the customer changed it on the page (sent unlike `seen`) and the row doesn't
  hold it already, so a page opened before a change made elsewhere (another tab, the checkout's news tick) never undoes
  it. Birthday treat is refused without a date of birth only when the page turned it on.
- **WQ206: a changed name on what is still to come** (`saveCustomerDetails`). In the same transaction, a changed first
  or last name is written on the customer's own place (`booking_guests.guest_type = 'account_holder'`) on each booking
  still to come (not cancelled; its session not started by London's wall clock; Payment needed included) and on their
  own place (`event_attendees.attendee_type = 'account_holder'`, not cancelled) on each event booking still to come
  (not cancelled; the event not called off and not started, or with no start). Past and cancelled are untouched;
  guests' names never change. Locks in LOCK_ORDER: the bookings still to come (`HOLD_BOOKINGS_TO_COME_SQL`, FOR NO KEY
  UPDATE in id order), the customer's row (`LOCK_SQL`), then, only for a changed name, the event bookings still to
  come (`HOLD_EVENT_BOOKINGS_TO_COME_SQL`). Remove Guest and every booking change (the booking, then the customer) and
  a places cancel (the order, the customer, the event, the event booking) take the same order, so each takes turns with
  the save. Corrected in W92e3 (the W92e2 review's S3), as this said the same of everything: T2 did not (it took a
  website order's pending event booking, then the customer's row; since W92e3 it takes that row straight after the
  order's), and a membership refund's R1 does not (the customer, then the credit bookings still to come): against it
  Postgres may end one of the two in a deadlock, and each runs once more (W92e3, below).
  `customer.details_changed` gains `renamed: {bookings, eventBookings}` (the places renamed) whenever the name changed.
- **Consents the website turns on** (`customer/news-consents.ts`, the W92e report's 8.1): each has its own audit row,
  as Preferences' do: `customer.marketing_consent` or `customer.sms_consent`, `channel: 'customer'`, with `how:
  'checkout'` and the order's id, or `how: 'sign_up'`. A signed-in customer's ticks are turned on by one guarded
  statement each (`WHERE` not on yet, `RETURNING id`), so a row is written exactly when the statement turned the
  consent on (Postgres re-checks the WHERE on the newest row version), never for one already on: in T1 when nothing is
  left to pay (`orders/website-order.ts`), else in T2 when the payment lands (`orders/finalise-order.ts`, website orders
  only, under PAID_SQL's hold on the customer); `pending-order.ts`'s `newsTicksOf` reads the snapshot's ticks. A guest's
  record (made only for a new email) writes its ticks in its INSERT, with a row for each. Sign-in: a new customer's
  tick, and a tick that turns an existing customer's consent on (`customer/sign-in.ts`).
- **The card-expiry fill** (`customers/card-expiry-fill.ts`, the W92e report's 8.4) also reads a card that has its
  expiry but no last four (since WQ204's fill wrote both): it writes only the last four (and the brand where none),
  never the expiry; Stripe giving no last four leaves the row as it is (`no_last_four`, counted in the run's log line as
  `noLastFour`, and read again next run).
- **The confirmation email** (`email/compose.ts`, the W92b report's 16.8): a private hire's card has "Private hire £105"
  as its first row (`CARD_WORDS.privateHire`, the hire's price as a whole, WQ199), as the confirmation page has it.
- Tests: `customer/account-details.test.ts` (Preferences from an older page, each way; the names on what is still to
  come, and what is never renamed), `customer/account-details-postgres.test.ts` (real Postgres: a rename and Remove
  Guest at once, each way, both answered; a control taking the locks the other way round deadlocks),
  `customer/resends-postgres.test.ts` (two Preferences saves at once, both pages showing Email news off: one write, one
  audit row), `orders/website-order.test.ts` and `customer/sign-in.test.ts` (the consent rows),
  `customers/card-expiry-fill.test.ts` and `scheduled.test.ts` (no last four), `email/compose.test.ts` (the hire's row,
  in the HTML and the plain text), the review's London-time proofs
  (`customer/account-dashboard.test.ts` P5 and P6, `customer/resends.test.ts` P7, `customer/account-bookings.test.ts`
  P2), `testing/migration-043.test.ts` (the rollback note's clearing step and its check).

## The lock order's fix-up, and Save details run again (W92e3)

Brief W92e3, part 1 (the W92e2 review's S1-S5; the W92e2 report's 6.1). No migration; no contract change.

- **T2 takes the customer's row straight after the order's** (`orders/finalise-order.ts`, S1): every T2, before
  anything else is locked or written (LOCK_ORDER: the order, then the customer). Before, only a T2 that followed a
  saved card or wrote a membership took it (W42a, W42b); PAID_SQL's `event` part took a website order's pending event
  booking and then its `customer` part could write the customer's row (an address, a card, the where-none save, then
  the news ticks): the reverse of WQ206's rename (the customer, then their event bookings), a deadlock. Every time
  rather than only when that part can write: one rule, which can't fall behind PAID_SQL. Safe: T2 holds no booking,
  and nothing takes a pending order (or the plan T2 holds first) after a customer's row (the Add Guest undo updates the
  booking's paid order after it; the desk refuses while an order for the booking is being paid). Reworded in W92f (the
  W92e34 review's S2). One statement more in each T2 (about 20 ms through Hyperdrive).
- **Save details runs once more after a deadlock** (`customer/account-details.ts`, `saveCustomerDetails`, S2), as
  inC1 does: a membership refund's R1 holds the customer's row and then flags the credit bookings still to come, which
  the save may hold first. Postgres ends one of the two (40P01); a deadlock rolls all of the save back, its audit row
  too, and it calls nothing outside the database, so it runs once more and the run that commits writes the one row. A
  second deadlock is the press's INTERNAL (corrected in W92e4: a refusal, CONFLICT `try_again`, below). Only when the
  save opened the transaction: one it joined is its caller's.
- **Save details runs again for a booking that came while it waited** (S4): once it holds the customer's row, it reads
  the bookings still to come again, with no lock (`BOOKINGS_TO_COME_SQL`, HOLD_BOOKINGS_TO_COME_SQL without its lock
  clause). One its hold didn't take (a checkout's T1 holds the customer's row first and may commit one meanwhile) ends
  the run, and the next run's hold takes it, in LOCK_ORDER; locking it there, after the customer's row, would bring
  back the order WQ206 keeps away. Twice at most (`RUNS_AGAIN_FOR_NEW_BOOKINGS`); the run after renames what it holds.
  Only for a changed name (nothing else renames), and only when the save opened its transaction.
- **A signed-in customer's own place takes their record's name** (`orders/website-order.ts`, 6.1): T1 reads the name
  on the record (`RECORD_NAME_SQL`, "First Last" as WQ206 writes it) under its lock on the customer's row, and writes
  it on the customer's own place: the first place on each booking they attend, and the account holder's place at each
  event. A page opened before a rename sent the old name. Guests keep theirs; a guest checkout, and a record with no
  name, keep the page's. W92o: the same statement says whether the account was closed while T1 waited, and then the order
  is refused (`cannot_buy`, nothing written).
- The three explanations of the lock order corrected (S3): `LOCK_SQL`'s comment in `customer/account-details.ts`, the
  WQ206 entry above, and the W92e2 report's item 2 (a dated note under it).
- Tests: `customer/account-details-postgres.test.ts` (real Postgres, S5: a rename and a website event order's T2 at
  once, each way: both finish, the event booking free while T2 waits, and a control without T2's new lock ends one of
  the two in 40P01; S2: a membership refund's flag against the save: the save runs twice, both finish, renamed once;
  S4: a T1 that commits a booking while the save waits: the save runs again and renames it; 6.1: a T1 waiting on the
  save writes the new name), `customer/account-details.test.ts` (a deadlock: run once more, one audit row; a second:
  INTERNAL and nothing saved, since W92e4 CONFLICT `try_again`; inside a caller's transaction: never run again; S4:
  twice at most, never for a mobile alone), `orders/website-order.test.ts` (6.1: the holder's own places from the
  record, the guests as sent; not attending; a record with no name), `orders/reader.test.ts` and
  `orders/saved-card.test.ts` (T2's statements).

## Save details from an older page, and a second deadlock refused (W92e4)

Brief W92e4, the Worker's part (the W92e3 report's noticed 1, 2 and 4). No migration. One contract change
(`customerDetailsSaveInputSchema`, and `try_again` in `CUSTOMER_ACCOUNT_REFUSALS`; the staff app's workerContracts.ts
regenerated, types only).

- **Save details from an older page** (`customer/account-details.ts`, `saveCustomerDetails`; noticed 1), as Preferences
  since W92e2: the press sends `seen`, the three fields as the page showed them (its read, or its own last Save
  details' answer; never Save address's, which may carry a mobile changed elsewhere that the form doesn't show).
  Required: a press without it is refused by the route (`details_needed`), as anything the strict contract doesn't
  know. A field is written, and named in `customer.details_changed`'s `changed`, only where the customer changed it on
  the page (sent unlike `seen`, both trimmed, a blank mobile as none) and the row doesn't hold it already; the UPDATE
  writes only those columns (a name by `COALESCE`, the mobile by a flag, as it may be taken off). So a page opened
  before a change made elsewhere (another tab, staff, a checkout) never undoes it, and a press that changes nothing
  writes nothing (no audit row). Blank names are refused as before, on what was sent.
- **WQ206's rename only for a name written**: a mobile alone renames nothing, takes no event booking's lock and never
  runs again for a booking that came meanwhile (S4). The places take the name the record holds after the write
  (`RETURNING`, in RECORD_NAME_SQL's words, trimmed): a first name changed here beside a last name changed elsewhere
  renames them "Robert Tester", never "Robert Test".
- **A second deadlock is a refusal** (noticed 2): the second 40P01 in a row ends the press as CONFLICT (409) with
  `reason: 'try_again'` (added last) and "That didn't save. Please try again." (`ACCOUNT_WORDS.tryAgain`), its cause in
  the log only (`logDetail`). A refusal is a definite answer, stored against the press's key as any refusal is: the
  website reads it as refused (`readAccountWrite`) and lets the key go (`letsKeyGo`), so the customer's next press is a
  new save; the old key answers the same refusal again. Nothing was saved: both runs rolled back.
- Tests: `customer/account-details.test.ts` (an older page never undoes a change made elsewhere; nothing changed on the
  page writes nothing; `seen` required; a mobile on an older page keeps a rename made elsewhere; the record's name,
  trimmed; a second deadlock: 409 `try_again` in the contract's shape, refused as the website reads it with its key let
  go, the same key answering the same, a new key saving; noticed 4: S4 inside a caller's transaction, one hold, no
  read again, renamed once, the caller's transaction commits), `customer/account-details-postgres.test.ts` (the
  rename's press sends `seen`).

## Cancelling online: the checked-in guard, the cancel emails, migration 044 (W92f)

Brief W92f: part 0 (the W92e34 review's M1, S1 and S2) and the W92 plan's 5.2 "W92f" (L-A3, L-A4, L-A5, L-A17, R1,
R3, G9; WQ196: an event booking is cancelled whole). One migration, **044, written and not applied** (the lead applies
it before the Worker that writes the new kinds goes live). Contracts: `customerBookingCancelQuoteSchema` gains
`creditUsableAgain`, `customerBookingDetailSchema` gains `cameBack`, `customerEventBookingDetailSchema` gains
`cancelStoreCredit` and `cameBack` (the staff app's workerContracts.ts regenerated, types only). **`customer_cancels`
stays off**: W33's two cancel routes refuse (501 `customer_cancels_off`) until the lead turns it on after Wayne's test.

- **Part 0** (the W92e34 review). M1: Save details' `seen` has its own schema with no length limits (it is only
  compared, never written); the 30/100 limits hold on a field the customer changed, each refused under its own name,
  so an older record's longer mobile never stops a name change (`contracts/customer-account.ts`). S1: Save details,
  Save address and Preferences answer every other database failure that rolled the save back as CONFLICT `try_again`,
  as inC1 does (`customer/account-details.ts`, `nothingSaved` and `inSave`); only a COMMIT with no answer
  (DbCommitUnknownError) stays INTERNAL, and a save inside a caller's transaction leaves the failure to its caller. S2:
  the W92e3 entry's wording (above).
- **A checked-in booking is never cancelled online** (L-A4, R3; `bookings/cancel.ts`, `customerCannotCancel`): a
  booking with `checked_in_at` set is refused `checked_in` (CONFLICT; `CUSTOMER_CANCEL_WORDS.checkedIn`, the lead's
  draft), after `not_cancellable` and before `refund_owed`, on the quote (`blocked`) and the press. R1 reads it under
  the booking's lock (`LoadedBooking.checkedIn`, `bookings/load-booking.ts`), which staff's Check In takes first, so a
  check-in and a cancel can't both go through: the one that waits finds the other's write. Staff's own cancels of a
  checked-in booking are as they were (the guard is the customer channel's only). An event booking was already
  refused with a place checked in (Q43's `attendee_checked_in`); its words now speak of the whole booking (WQ196,
  `placeCheckedIn`, draft).
- **The quote says whether a credit comes back to use** (`creditUsableAgain`; `creditUsableAgainNow`): as R1 works it
  out when it runs: a membership credit while its credit period still covers today in London (or is unlimited), a pass
  session while the pass is unexpired. The popup says the credit is back only then; a member who booked ahead on a
  period that has since ended is told it isn't. Reads only.
- **The cancel emails** (`email/cancel-emails.ts`): a customer's own cancel online writes its emails into the outbox
  **in its own transaction**, once R1 has done everything (`cancelForCustomer`, `cancelEventPlacesForCustomer`, inside
  inC1's work), so they exist exactly when the cancel does: a refused cancel, or one rolled back, leaves none. The
  customer's `booking_cancelled:<booking>` or `event_booking_cancelled:<event booking>` (the event's only once the
  booking itself is cancelled), and `guest_booking_cancelled:<place>` to each guest with an email on the places
  cancelled, never the booker's own place nor an address that is the booker's (trimmed, any case). The row keeps what
  came back (`details.cancel`, `CancelledFacts`: the store credit as money text, the session credit only when it can
  be used again, add-on credits, an event's places); the rest is read when the email is made. inC1 may run R1 twice
  (a deadlock): the keys are those of the run that commits. The route sends exactly those keys after commit
  (`sendOwedEmailsNow(db, { keys })`, OutboxFilter `keys`: the claim takes a `text[]`, one key a list of one); the
  5-minute schedule sends any it couldn't. The keys never go to the website. A staff cancel owes no email.
- **What they say** (`email/compose.ts`, `GENERIC_WORDS.cancelled`, the lead's drafts: no cancel email is drawn): the
  session or event, when, how many, and what came back in the popup's words, with its note on store credit; a guest is
  told who cancelled and nothing of the money. Made only while the booking (or the place) is cancelled; otherwise, or
  when it is gone, the row ends with nothing sent.
- **Why cancel-emails.ts and email/sql.ts are files of their own**: outbox.ts imports events/attendance.ts, whose own
  imports reach the cancels (attendance.ts → cancel-event.ts → cancel-places.ts). A cancel importing outbox.ts closed
  that circle, and whenever attendance.ts loaded first, outbox.ts built its order SQL before attendance.ts's constants
  existed ("column "undefined" does not exist", on every website order's emails). cancel-emails.ts imports only
  `email/sql.ts` (`EMAIL_GIVEN`, no imports); `cancel-emails.test.ts` holds it.
- **Migration 044** (`supabase/migrations/044_email_outbox_cancel_kinds.sql`): `email_outbox_kind_check` dropped and
  made again with the three kinds after 040's six. No row written. Without it the W92f Worker refuses every customer
  cancel online (the CHECK refuses the email, the whole cancel rolls back: nothing cancelled). With `customer_cancels`
  off both routes refuse before any of that, so 044 can go on at any time before the switch. Its Down refuses while a
  row of the three kinds is there. `EMAIL_KINDS` (outbox.ts) holds the nine; `EMAIL_KIND_WORDS` names the new three
  for the stuck list. (W92g extends 044, still unapplied, with two more kinds: below.)
- **The booking after a cancel** (`customer/account-bookings.ts`; the W92a report's 9): a cancelled booking's
  `cameBack`, whoever cancelled it: the store credit given for it at or after its cancel, as the Store credit page
  counts it (`CAME_BACK_SQL`), and from the cancel's own audit row the session credit given back to use and the add-on
  credits; a cancelled event booking's `cameBack.storeCredit` (`EVENT_CAME_BACK_SQL`). A card refund isn't read (the
  brief asks for store credit and credits). An event booking's page has `cancelStoreCredit` while Cancel is offered:
  the quote's own `value` (Q43's function), what the cancel would add to store credit.
- The website (not rules): the Cancel booking popup (`components/account/CancelPopup.tsx`, Figma 1135:10658 and
  1177:20468) for a session booking and, in the same layout with the event's words, a whole event booking (G9,
  WQ196); `lib/account/cancel.ts` (the views, rows, notes, toasts); `ACCOUNT_PRESSES.cancel` on; the toasts slide in
  and out at the top right with the bag's motion (WQ210, `components/components/feedback/Toast.tsx`).
- Tests: `customer/cancel-emails.test.ts` (L-A4 on the quote and the press, staff's cancel of a checked-in booking as
  it was; the emails written once by the cancel's own transaction and the route sending exactly those, a press again
  and a new press writing nothing; who is told (never the booker's own place, even with an older address on it); a
  member's credit; a refused cancel writing nothing; an event cancelled whole and a place at a time; a cancel ended by
  a deadlock and run again: its emails from the run that commits; the booking after a cancel (store credit given before
  the cancel, by staff's Remove add-on or an event place, isn't counted); `creditUsableAgain` against R1's own answer;
  an email made only while cancelled; a drain by keys; the import circle), `customer/cancel-emails-postgres.test.ts` (real Postgres, R3: Check In and the cancel at
  once, each way; the emails seen only once the cancel commits), `testing/migration-044.test.ts` (the file, the saved
  schema, the rows, the role, the header's SQL, the Down). Older tests: `customer/cancels.test.ts` (13 pins gain
  `creditUsableAgain`), `bookings/several-bookings-money.test.ts` (the answer is `.answer`),
  `testing/migration-040.test.ts` (044 applied after 040 before the catalogue is compared).

## The account's Cancel membership and Keep my membership (W92g)

Brief W92g: the W92 plan's 5.2 "W92g" (R1, R7, R8, G20, L-A2). **Migration 044 extended, still not applied** (two more
kinds, below). Contracts: `contracts/customer-account.ts`'s last section (the quote, the cancel's input and answer, the
keep's answer, the refusal and its reasons; the staff app's workerContracts.ts regenerated, types only).
**`customer_memberships` stays off**: the three routes refuse (ACCOUNT_PATH_OFF `switched_off`) until the lead turns it
on after Wayne's test. No money moves: a cancel sets the day the subscription ends, and the payments before it are
taken as they always were.

- **Three routes** (`app/api/v1/customer/memberships/[membershipId]/`): `GET cancel/quote`, `POST cancel` (idempotent;
  body `confirmed`, the figures the customer was shown) and `POST keep` (idempotent). The customer is the token's,
  never the body's (R1: a body naming anyone is refused by the contract). Each has `customerMembershipsGate`
  (`customer/account-switch.ts`): on only while ORDER_SWITCH names both `customer_memberships` and staff's
  `membership_changes` (the same Stripe changes, so stopping staff's stops the website's too); off, ACCOUNT_PATH_OFF
  with the kinds off in `kinds`, before the press key is claimed and before anything is read.
- **W40's rule on the customer channel** (`memberships/cancel.ts`): M1's checks are now `checkFound` (takes the
  actor), `checkCancel` and `checkUndo`, in M1's order, shared by the press (under the lock) and the website's quote
  (`readMembershipFacts`, without it), so the two refuse alike. M1's facts gain `price` (the plan's for the
  membership's billing, as the Membership page reads it) and `held_unpaid` (WQ103: for a customer, a membership an
  unpaid checkout holds is not found, as another customer's is; staff's cancel is as it was). `renewalsLeft` (G20): the
  renewals a cancel still leaves, each before the end date, on Stripe's anchor (`renewalRun`: the start date's run, or
  the next renewal's own after a payment date change moved it off). Two hooks, the website's only: `confirmCancel`
  (R7, under the lock after the checks, before anything is written) and `written` (its email, in M1's transaction).
  Staff's routes pass neither.
- **The quote** (`customer/membership-cancel.ts`, `quoteCustomerMembershipCancel`): `endsOn` (W40's end date, the
  first day no longer covered), `paymentsLeft` (each renewal still to take, at the plan's price for the billing),
  `billing`, `minimumTerm` (monthly: two months, `complete` once a cancel ends at the next renewal; yearly none), or in
  `blocked` W40's reason and the website's words. Not theirs, not there, or held by an unpaid checkout: refused
  NOT_FOUND, in the same words for all three. A read: nothing written, Stripe not asked.
- **R7, the press sends what it showed** (`confirmedAsNow`): the cancel goes only when `confirmed` is what it does now
  under the lock (the same end day, the same payments on the same days at the same amounts, in order). Otherwise
  CONFLICT `figures_changed` with the quote as it now stands in `details.quote`, and nothing is written. The website
  never sums: it shows the quote's figures and sends them back.
- **R8, the customer's words** (`customer/membership-words.ts`, drafts, the site's apostrophes): each W40 reason
  (`not_active`, `already_cancelling`, `payment_date_changing`, `no_renewal_date`, `renewal_due_today`,
  `still_sending`, `not_cancelling`, `stripe_refused` per press) and `figures_changed`; any other (staff's
  `permission_denied`) the fallback. W40's own words, Stripe's included, go only to the log (`logDetail`). Stripe's
  unclear answer: the change stands here, the automatic check finishes it, and the answer has `confirming` (the
  lead's draft).
- **The emails** (`email/membership-emails.ts`; `compose.ts`, `GENERIC_WORDS.membershipCancel`, drafts: no membership
  email is drawn): `membership_cancel_scheduled` (the end day, the payments still to take in G20's sentence, credits
  until then, bookings from the end day, keep any time before) and `membership_cancel_undone` (it carries on; the next
  payment). Key `<kind>:<membership>:<press key>`: one per press, as a membership can be cancelled and kept more than
  once, and the same press sent again writes none. Written by the `written` hook in M1's transaction, waiting
  PROCESSING_MINUTES (15). The route makes them due and sends them at once when Stripe has done the change (or there
  was no subscription); after an unclear answer they wait. `compose.ts` answers a new `wait` (the drain lets the row
  go uncounted, as `busy`: never given up for it) while a `cancel_at` step for the membership is open
  (`memberships/left.ts`'s `openSteps`: the automatic check has it, or a person does after Stripe refused it for good),
  then makes the email only while the change stands as it was made (set to end: running, with the cancel's own last
  day; kept: running, no last day); otherwise the row ends with nothing sent (`not_cancelling`, `not_kept`). A staff
  cancel or undo owes none (W92fg-fixes, WQ211: now it owes the same two, below); a customer with no address gets none,
  and the change still goes.
- **Migration 044, extended** (`supabase/migrations/044_email_outbox_cancel_kinds.sql`): the check gains the two kinds
  after W92f's three (eleven). Without it the W92g Worker refuses every Cancel membership and Keep my membership (the
  CHECK refuses the email, M1 rolls back: nothing changed). With `customer_memberships` off the routes refuse before
  any of that. Its Down refuses while a row of any of the five is there. The saved schema carries it.
- **The switch kind** `customer_memberships` (`orders/order-switch.ts`, ORDER_KINDS' nineteenth, last). Reconcile
  never asks it: a change left with no clear answer is still finished once it is off.
- **W92f's noticed 1**: `customer/cancel-words.ts`'s apostrophes are the site's (’), as the popup shows them.
- The website (not rules): the Cancel membership popup (`components/account/MembershipCancelPopup.tsx`, Figma
  1170:12340 and 1177:20580: the quote asked when it opens, the end day and the payments, the press sending the figures
  shown; a refusal, a changed quote and no answer each in place); Keep my membership on a card set to end
  (`AccountMembership.tsx`) and on the Dashboard's attention item (`AccountDashboard.tsx`); the toasts;
  `lib/account/membership-cancel.ts` (the views, the G20 line, the calls, the toasts); `MEMBERSHIP_PRESSES`'
  `cancelMembership` and `keepMembership` on.
- Tests: `customer/membership-cancel.test.ts` (32: `renewalsLeft` on the anchor, a short month and after a date change;
  the quote in and after the minimum term, after a date change, yearly; the press and Keep end to end with Stripe's
  `cancel_at` and the emails; R1 (another customer's, one not there, an unpaid checkout's, a body naming someone); R7
  (no figures, a changed price, a moved end, every other difference); R8 (each refusal on the quote and both presses;
  Stripe's refusal put back; the words); an unclear answer (`confirming`, the email held while the step is open and
  never given up, sent once reconcile finishes, ended when Stripe refused); the emails' words; staff owe none; the
  switch; no import circle). Older tests: `testing/migration-044.test.ts` (eleven kinds, the header's standing count
  waits for a due row, the Down with W92g's kinds), the kind lists (`memberships/membership-switch.test.ts`,
  `bookings/lapse-sweep.test.ts`, `catalog/plan-switch.test.ts`, `orders/kinds-off.test.ts`: the website's presses
  stop with `membership_changes` too), `memberships/cancel.test.ts` (a title), `lib/account/cancel.test.ts` (the
  apostrophes).

## Batch 2's fix-up: a rolled-back cancel, staff's emails, offers, held checkouts (W92fg-fixes)

The W92fg review's S1, S2 and S4, WQ211, and the W92g report's noticed 1, 2, 4 and 10. S3 (Stripe's UTC renewal moment)
is a proposal for the lead, not built (the staff app's `briefs/W92fg-fixes-report.md`, section 1.9). Built at W92fg-s3
(the next section).
- **S1, a rolled-back M1** (`memberships/cancel.ts` `inM1`, `CancelOptions.notWritten`): the website's cancel and keep
  run M1 as bookings' C1 runs (`inC1`): once more after a deadlock, and a database failure that rolled M1 back (a
  `DbError` or a Postgres refusal, never an `ApiError` or a `DbCommitUnknownError`) is a definite refusal: CONFLICT,
  `reason: 'try_again'` (added last to `CUSTOMER_MEMBERSHIP_REFUSALS`), "Nothing has changed. Please try again." The
  page lets the press key go. Only in a transaction M1 opened itself. Staff pass no `notWritten`: their M1 runs once,
  as before. A failure after M1 committed (Stripe's refusal put back, and the put-back failing) stays no answer.
- **S4 (WQ214)**: `confirming` is "We’re confirming this with our payment provider." alone.
- **WQ211, staff's emails** (`customer/membership-cancel.ts` `membershipEmailOf`; the staff routes
  `app/api/v1/staff/memberships/[membershipId]/cancel` and `undo-cancel`): staff's cancel and undo pass the website's
  own `written` hook (one row per press, keyed by the staff press's Idempotency-Key, in M1's transaction), then make it
  due and send it once Stripe has done the change, as the website's routes do. A change that doesn't stand ends its row
  with nothing sent (`not_cancelling`, `not_kept`). **Migration 044 must be live before this Worker**: without it the
  CHECK refuses the row and every staff cancel and undo fails.
- **Noticed 1, `offers.cancel`** (`contracts/customer-account.ts` `customerMembershipSchema.offers`, last field;
  `memberships/cancel.ts` `cancelOffered`; `customer/account-memberships.ts`): W40's standing checks (active, not set
  to end, a next renewal date). The page offers Cancel membership only with it, so a paused membership, or one with no
  status (both read as active), offers none. The passing reasons stay the quote's.
- **Noticed 2**: `customer/account-words.ts`'s apostrophes are the site's (’), with every copy pinned to them;
  `customer/words-apostrophes.test.ts` holds the three customer words files to it.
- **Noticed 4** (`memberships/cancel.ts` `checkFound`): staff are refused a membership an unpaid checkout holds,
  CONFLICT `held_unpaid`, in their own words (`MEMBERSHIP_CANCEL_NEW_WORDS.heldUnpaid`; the dialog shows them, having
  none of its own for that reason). The customer channel is unchanged (not found).
- **Noticed 10** (the website): a refusal carries its `details.quote` (`lib/account/writes.ts`), and the Cancel
  membership popup shows a `figures_changed` refusal's quote at once (`changedQuoteOf`), asking again only when none
  comes.
- **S2** (the website): the toast's live region (`data-toast-region`, `aria-live="polite"`) is never hidden; only the
  inner `data-toast-host` slides.
- Tests: `customer/membership-cancel.test.ts` (S1: the cancel and keep rolled back, then pressed again; a failure after
  M1 committed; staff unchanged. WQ211: one email per staff press, the same key again writes none, the undo's email,
  inside the minimum term, none for a change that didn't stand, an unclear answer waits for reconcile. Noticed 4: staff
  refused a held membership), `customer/account-memberships.test.ts` (`offers`), `customer/words-apostrophes.test.ts`,
  the website's `lib/account` tests and stories (`TryAgain`, `FiguresChanged`, `FiguresChangedAskedAgain`, the
  toast's region in each state).

## A cancel ends at Stripe's own renewal moment; W41 moves the date to London noon (W92fg-s3)

The W92fg review's S3, proved first on a Stripe test clock (test mode; the staff app's `briefs/W92fg-s3-report.md`,
section 1). Stripe shortens a renewal into the period that holds `cancel_at` and prorates it, whatever
`proration_behavior` says: W40's `cancel_at` (London midnight of the end day) took £44.12 of a quoted £45.00 from an
ordinary monthly membership cancelled inside its minimum term, and £30.00 of £45.00 from one a summer payment date
change had moved. A `cancel_at` exactly at a renewal moment takes the last renewal in full and nothing after.
- **The end** (`memberships/renewal-moments.ts`, `endAtRenewal`): with a subscription Stripe shows live, a cancel ends
  at one of Stripe's renewal moments. Monthly: the first renewal from the current period's end whose London date is on
  or after the day before W40's end day (Q33's `membershipEnd`, unchanged); yearly: the current period's end. Renewals
  step from `billing_cycle_anchor` by whole UTC months at the anchor's UTC time, the day held to a shorter month's last
  (`monthlyRenewalAt`; the clock's case F). The payments a cancel leaves are Stripe's renewals before the end, as London
  dates (`CancelEnd.paymentDays`: the quote, R7's check and the email). The last day is the London date of `cancel_at`,
  less a day: the webhook's own sum (`membership_sync_cancel_at_period_end`). No subscription, or one Stripe has ended:
  W40's London sum, as before.
- **The read before M1** (`memberships/cancel.ts` `cancelMembership`, `stripeSeenFor`): M1's checks run first, under M1's
  lock in a transaction of their own that writes nothing (a press refused there asks Stripe nothing, and presses are
  decided in turn, as W40's M1 decided them); then one `subscriptions.retrieve` under the request's Stripe deadline; then
  M1, which checks again and holds the row to what Stripe showed (`endOf`): the same subscription, and the row's next
  renewal the London date of Stripe's period end, else CONFLICT `stripe_dates_differ` (both dates in staff's words), or,
  when the period end isn't on the anchor's grid, `stripe_dates_differ` with `stripeDatesUnclear`. Stripe unread:
  CONFLICT `stripe_unread`, nothing written; Stripe can't find it: `stripe_refused` before anything is written (W40's
  step's sentence). Staff's cancel and the website's run the same sum. The undo is unchanged.
- **The website** (`customer/membership-cancel.ts`): the quote reads Stripe the same way (its route passes Stripe; still a
  read, nothing sent); unread or the dates differing make it `blocked` (`stripe_unread`, `stripe_dates_differ`, the
  website's words in `membership-words.ts`, quote-only reasons, so the press's refusal list is unchanged). The press
  answers `stripe_unread` as `try_again` (nothing written, so the page lets its key go) and `stripe_dates_differ` as
  `figures_changed` with the quote as it now stands.
- **The stuck list's last day for a cancel step** (`left.ts` `stepWhat`) is the webhook's sum too; it was a day late for
  any `cancel_at` after London midnight. **The still-live check** (`still-live.ts`) doesn't list a membership whose
  Stripe end is still to come on the day after its last day (the renewal moment, later that day).
- **W41** (`payment-date.ts` `londonNoonSeconds`): a payment date change moves the date to noon in London on the chosen
  day (`trial_end`), not London midnight (23:00 UTC in summer, so a summer change renewed on the day before in winter:
  the clock's D2; noon stays on the chosen day all year: DN). A change already recorded keeps its own moment (every
  later step reads the `started` row's `trialEnd`). Memberships already moved keep Stripe's anchors.
- **The fake** (`stripe/fake.ts`): renewals step from the anchor by whole months (or years), as Stripe's (they added a
  month to the period's start: 31 January, 3 March); `setSubscription` takes `anchor`.
- Tests: `memberships/cancel-stripe-moments.test.ts` (the clock's cases turned round on both channels: A, C1, C2, D1,
  E, F; M1's match check; a renewal between the read and M1; Stripe unread; a subscription Stripe can't find; a period
  end off the anchor's grid; the stuck list's last day),
  `cancel-wins.test.ts` (the still-live check), `payment-date.test.ts` (noon; a change recorded at midnight keeps it),
  `fake.test.ts` (the month grid); W40's, the website's, the webhook's and the real-Postgres race files moved to Stripe's
  renewal moment and the extra read (a cancel's M1 is its second transaction). Sweep: 13 W36 cancel scenarios (the read,
  `cancel_at` at 09:00) and 21 payment date scenarios (`trial_end` at noon) re-recorded.

## Why Cancel isn't offered, cancelled bookings' labels, the read before M1 (W92fg2)

WQ218, WQ219, the W92fg-s3 review's F-2, and the W92fg-fixes report's noticed 10. F-3 (staff's M1 and an unpriced plan's
email) isn't built: the staff app's `briefs/W92fg2-report.md`, section 5, gives the fix.
- **WQ218** (`contracts/customer-account.ts` `cancelClosed`, the last field of `customerBookingDetailSchema` and of
  `customerEventBookingDetailSchema`; `customer/account-bookings.ts`): a booking's read says when the only reason Cancel
  isn't offered is that its cut-off has passed, in the website cancel's own reasons: `within_24_hours` on a session (a
  confirmed booking still to come, not checked in, inside its 24 hours by the offer's own test), `after_cutoff` on an
  event (a confirmed booking still to come, no place checked in, the event not called off, the quote's `before_cutoff`
  false). Anything else is null: Payment needed, pending, checked in, cancelled, past, an event with no cut-off of its
  own (Q43: its start). The page (`lib/account/cancel.ts` `bookingNoteOf`, `eventNoteOf`) shows the sentence where "You
  can cancel until…" goes, "contact us" a link to `/contact` (`lib/account/words.ts` `bookingClosedNote`,
  `eventClosedNote`); no clock of its own.
- **WQ219** (the website, `lib/account/bookings.ts`): once a booking is cancelled, each place says who it is and what it
  cost, nothing of its waivers (sessions and events). Resend and "can sign when they arrive" already can't show there:
  the read offers no resend on a cancelled booking.
- **F-2, the read before M1** (`memberships/cancel.ts` `readBeforeM1`): a cancel's read before Stripe writes nothing, so
  a database failure there, a COMMIT with no answer included, is a definite refusal on both channels: the website's
  `notWritten` (CONFLICT `try_again`; the page lets its key go), staff's CONFLICT `try_again` in "Nothing was changed.
  Please try again." (`MEMBERSHIP_CANCEL_NEW_WORDS.nothingChanged`; the staff app reads a reason with words as a
  refusal, so its next press has a new key). Only in a transaction the read opened itself. M1 keeps `inM1` as it was: a
  COMMIT with no answer there stays no answer.
- **Noticed 10** (the website, `lib/account/cancel.ts` `changedQuoteOf`, `components/account/CancelPopup.tsx`): the
  booking and event cancel popups show a `refund_changed` or `figures_changed` refusal's quote at once (one that can no
  longer be cancelled: its refusal), asking again only when none comes or it doesn't read.
- Tests: `customer/account-bookings.test.ts` (`cancelClosed` either side of each cut-off, private hire, checked in,
  Payment needed, pending, cancelled, past, an event with no cut-off, a called-off event),
  `customer/membership-cancel.test.ts` (F-2: the read's COMMIT unanswered on both channels, then pressed again), the
  website's `lib/account` tests and stories (the closed notes and their link, cancelled bookings' labels, changed
  figures on both popups).

## The account's Update card and Add card (W92h)

Brief W92h: the W92 plan's 5.2 "W92h" (L-A2, R1, R4; FB17; the plan's surprise 2; Wayne's Q45). **No migration** (043
has the expiry columns). Contracts: `contracts/customer-account.ts`'s last section (the setup's answer, the save's
input and answer, the refusal and its reasons; the staff app's workerContracts.ts regenerated, types only).
**`customer_cards` is off** until the lead adds it to ORDER_SWITCH after Wayne's test: both routes refuse
(ACCOUNT_PATH_OFF `switched_off`). **No payment is taken** by either press (Q45): paying a failed renewal is W92i's.

- **Two routes** (`app/api/v1/customer/card/`), both idempotent, the customer the token's (R1: `card/setup`'s body is
  empty and the save's holds only the card-save's id; a body naming anyone is refused by the contract). Each has
  `customerCardsGate` (`customer/account-switch.ts`): on only while ORDER_SWITCH names both `customer_cards` and the
  desk's `card_moves` (the same rule and the same card steps, so stopping the desk's stops the website's too); off,
  ACCOUNT_PATH_OFF with the kinds off in `kinds`, before the press key is claimed and before Stripe is asked anything.
- **`POST card/setup`** (`customer/card.ts`, `setUpCustomerCard`): a card-save (Stripe's SetupIntent) for the popup's
  card fields or wallet button. The customer's own Stripe customer from their row, found or made as the checkout makes
  it when they have none (`stripe/customer.ts`, `ensureStripeCustomer`); then one SetupIntent: `payment_method_types:
  ['card']` set explicitly, as the checkout's (Apple Pay and Google Pay are cards; nothing else shows), `usage:
  'off_session'`, metadata `supabase_customer_id` and `flow: 'account_card'` (never `website`: the webhook acts on
  that, for orders, and reconcile reads only the card-saves an order names, so both leave this one alone), under the
  Stripe key `<customer>:card-setup.<press key>` (a press sent twice makes one). No clear answer: sent once more under
  the same key. Answers `{ clientSecret }` and nothing else. The stored answer keeps the secret for 15 minutes
  (`http/idempotency.ts`, `pruneClientSecrets`, which now names this endpoint). It saves no card and moves no money.
- **`POST card`** (`saveOwnCard`), body `setupIntentId` (shaped `seti_...`, checked before Stripe is asked):
  1. the customer's Stripe customer from their row (none: not found, with nothing read from Stripe and none made);
  2. the card-save read from Stripe once, with its card (`expand: ['payment_method']`);
  3. refused unless it is that Stripe customer's (FB17, checked first, so another customer's reads exactly as one
     that isn't there: NOT_FOUND `card_not_found`, the same words, R1), Stripe confirmed it (`succeeded`; else
     `not_confirmed`), and its card can be charged later (`orders/website-settle.ts`, `resolveOnlineCard`, W89d: kept
     for off-session use, and attached to the customer; else `not_reusable`);
  4. W42's rule, `replaceCustomerCard` (`customers/saved-card.ts`), with the card as read and the customer as the
     actor (`{ type: 'customer', id }`, the token's): K1 (FB17 again under the customer's lock; the card, its brand,
     last four and expiry on their row; `customer.card_saved`; one card step per live membership), then each
     subscription moved under its step's key and the invoice default set. The newest card wins.
  Answers `card` (brand, last four, expiry: what GET details then reads, so Personal info shows it at once; no Stripe
  id) and `confirming`: null when every live membership is moved, else the website's sentence. A membership Stripe
  refused or didn't answer for leaves the card saved and its step left: listed on the Orders page, sent again by
  reconcile past the press's window, checked 20 minutes after it closes (W40's machinery, as for the desk).
- **The plan's surprise 2** (`stripe/saved-card.ts` reads only what a reader's tap leaves, so a card entered online
  was refused): `ReplaceCardOptions` gains `card` (a card already read by the caller; none: the reader's reading, as
  it was) and `notSaved` (the website's press: K1 run once more after a deadlock, and a database failure that rolled
  it back answered as a definite refusal, as W40's `notWritten`; none: the failure as it comes). The desk's route
  gives neither, so the desk is as it was: a reader's tap is saved there, and a card entered online is still refused
  there in the old words. The check that a card can be charged later, K1, the steps and the sends are the same code.
- **The refusals** (`customer/card-words.ts`, drafts, the site's apostrophes; contract `customerCardRefusalSchema`):
  `switched_off`, `card_not_found`, `not_confirmed`, `not_reusable`, `try_again`. Every one is definite with its
  reason and words in `details`, so the page lets its press key go: Stripe not reached or not readable, and a save the
  database rolled back, are `try_again` (CONFLICT), never a fault with no reason (the route stores a press's answer
  under its key, so a stored fault would be given back to every press of the same popup). W42's own refusals are put
  in the customer's words (`inTheCustomersWords`: K1's `other_customer` is not found, a card it won't keep is
  `not_reusable`, anything else `try_again`); the desk's sentences, Stripe's words and every Stripe id go to the log
  only (`logDetail`). Only a COMMIT with no answer stays INTERNAL (the card may be saved; the page keeps its key).
  W92i: that answer is no longer kept against the key (`internalNotStored`, below), so the same press again runs and
  saves the same card.
- **The switch kind** `customer_cards` (`orders/order-switch.ts`, ORDER_KINDS' twentieth, last). Reconcile never asks
  it: a membership's move left with no clear answer is still finished once it is off.
- The website (not rules): the card popup (`components/account/CardPopup.tsx`, Figma 1399:38281 and 1177:20641 Update
  card, 1399:38309 and 1180:24257 Add card: one component for both, with the checkout's own `PaymentMethods` and
  `WalletButton`, so the card's fields and the wallets are the checkout's; WQ175: a wallet whose own button says it
  isn't here is not offered). Save card is three steps under one press: `card/setup`, Stripe's confirm
  (`lib/checkout/stripe.ts`: a card-save's outcome now carries its id, `setupIntentIdOf`), then `card`. A refusal shows
  in the Worker's words in the popup; a save with no answer, or refused `try_again` or `switched_off`, keeps the
  confirmed card-save, and the next press sends only the save again (`lib/account/card.ts`, `keepsCardSave`: the card is
  never given to Stripe twice for one press). Apple Pay is asked for a recurring payment for a member
  (`cardRecurringOf`: the membership whose next payment comes soonest), and no wallet is offered until the page knows
  which. The presses: Replace card on the saved card, and Add card's tile only when there is none (G14;
  `AccountDetails.tsx`, `components/components/cards/SavedCard.tsx`, `AddCardTile.tsx`); Update card on the Membership
  card (`AccountMembership.tsx`) and the Dashboard's Card expiring and failed payment items (`AccountDashboard.tsx`).
  Saved: the popup closes, the page shows the answer's card at once, and a toast says "Card replaced" or "Card added"
  (with `confirming`'s sentence after it). `DETAILS_PRESSES.replaceCard` and `MEMBERSHIP_PRESSES.updateCard` on
  (`lib/account/presses.ts`); `lib/checkout/card-fields.ts` is the card fields' one check, the checkout's and the
  popup's. W92i's "Save card and pay" (below) is a step after `sendSave`'s `done`, with its words in
  `lib/account/card-pay.ts`.
- Tests: `customer/card.test.ts` (28: the setup's request, key and answer; a Stripe customer made once for a customer
  with none; a key per press; Stripe's refusal, no clear answer and a lost answer; the secret pruned; Update card end
  to end with the audit row, the step, the Stripe calls and the expiry; Add card; two memberships and an ended one; a
  failed renewal's membership moved with no payment; a wallet's card; the same press again and a newer card winning;
  a membership not moved (`confirming`, then reconcile); R1 / FB17 (another customer's card-save, one not there, a
  body naming a customer, K1's own check, no Stripe customer, signed out); not confirmed, not attached, not kept for
  later, a reader's tap; Stripe unreadable; the desk as it was, both ways; a rolled-back save; the switch; the words).
  Older tests: the kind lists (`memberships/membership-switch.test.ts`, `bookings/lapse-sweep.test.ts`,
  `catalog/plan-switch.test.ts`, `orders/kinds-off.test.ts`: the website's card presses stop with `card_moves` too),
  `customer/words-apostrophes.test.ts` (the card words read too). The website's: `lib/account/card.test.ts` (15: the
  words by mode, the first press's key for ten minutes, which refusals keep the card-save, the recurring request, the
  toasts), `lib/checkout/card-save.test.ts` (9: the card-save's id from Stripe's answer, its error, or the client
  secret; a payment's outcome as it was), `lib/checkout/card-fields.test.ts` (5), `lib/account/writes.test.ts` (the two
  calls), and the stories `components/account/AccountCard.stories.tsx` (39: Add and Update on a desktop, a phone and at
  320; saved; each refusal; no answer at either press; a wallet hidden, chosen, gone, declined and refused; a member's
  recurring request; nothing closes it while saving; each entry point), `components/components/cards`
  (`AddCardTile`, `SavedCard`'s Replace card) and `AccountDetails.stories.tsx` (the tile, the note, no popup's Stripe
  asked for until it is opened).

## The account's "Save card and pay": a member pays their own failed renewal (W92i)

Brief W92i: the W92 plan's 5.2 "W92i" (Q-A3, R1, R4, R7; WQ224; the plan's surprise 5). **No migration.** Contracts:
`contracts/customer-account.ts`'s last section (the quote, the figures, the press's input and answer, the refusal and
its reasons; the staff app's workerContracts.ts regenerated, types only). **`customer_payments` is off** until the lead
adds it to ORDER_SWITCH after Wayne's test: both routes refuse (ACCOUNT_PATH_OFF `switched_off`).

- **The rule is W47r's** ("Try the payment again now", `memberships/retry-payment.ts`), with a second caller. Its press
  is `pressRetry`, which answers what the press came to (`paid`, `ended`, `held`) before it is put into anyone's
  words; `retryPayment` (the desk's) is that with the desk's words and codes, as before. The actor is
  `RetryPaymentActor` (staff, needs Issue refunds) or `RetryPaymentCustomer` (`{ type: 'customer', id }`, the token's
  customer: no permission asked; the membership must be theirs, `mayPress`, checked from the row before Stripe is read
  and again in P1 before the locks). The `started` row carries `channel` (`staff` or `customer`) and its rows'
  `actor_type` is the presser's. Everything else is one code path: S1's two reads, P1 under the customer's lock and
  the membership's (the subscription's card is the saved card and no card step is open, R4; no date change, step or
  retry open; the figures still the quote's), the ONE `invoices.pay` naming the saved card as it is under the lock,
  keyed `<retryId>:pay`, never sent twice; the paid write is the webhook's `recordInvoicePaid`; no clear answer is
  held for reconcile, which reads and never sends.
- **Two routes** (`app/api/v1/customer/memberships/[membershipId]/retry-payment/`), the customer the token's (R1: the
  quote takes only the membership's id; the press's body holds only `confirmed`, and a body naming a customer, an
  invoice or a card by Stripe's id is refused by the contract). Each has `customerPaymentsGate`
  (`customer/account-switch.ts`): on only while ORDER_SWITCH names both `customer_payments` and the desk's
  `payment_retries` (the same rule and the same send, so stopping the desk's stops the website's too); off,
  ACCOUNT_PATH_OFF with the kinds off in `kinds`, before the press key is claimed and before Stripe is asked anything.
- **`GET .../retry-payment/quote`** (`customer/payment-retry.ts`, `quoteOwnPaymentRetry`): theirs (another customer's,
  one that isn't there and one an unpaid checkout holds, WQ103, are NOT_FOUND `membership_not_found` in the same
  words, with nothing read from Stripe), then W47r's quote (read only). Answers `amount` (Stripe's `amount_remaining`
  on the subscription's newest invoice, as money text; the site never sums), `card` (the saved card's brand and last
  four), `canPay`, `bookingsToPay`, and `blocked` (why the saved card can't be charged as things stand, in the
  website's words). No Stripe id (L-A1). The amount is given whenever a card save would let it be paid: no card saved
  yet (`retryPaymentQuote`'s `amountWithoutCard`: Stripe is read for the invoice though the row has no card; the desk's
  quote doesn't set it and is refused from the row as before), or the saved card not yet the subscription's or a card
  step open (`card_not_ready`): "Save card and pay £45.00". `canPay` only when nothing is in the way: "Pay £45.00".
  W92i2 (the batch 3 review's S1): with a card step of the customer's own open (a save in hand) no amount is named,
  so no second save is offered: the last section.
- **`POST .../retry-payment`** (`payOwnFailedRenewal`), idempotent, body `confirmed: { amount, card: { brand, last4 } }`
  (R7, Q18: what the page showed, sent back as it came):
  1. theirs (as the quote);
  2. the quote now. Blocked: refused in its words. The amount as text and the card's brand and last four must be what
     it shows: else CONFLICT `figures_changed` with `details.quote` (the quote as it now stands), nothing taken;
  3. `pressRetry` with the customer as the actor and the invoice, amount and card THAT quote named, so P1 holds them
     against the row under its locks (a change between 2 and P1: `figures_changed` with a quote read again, or
     `card_not_ready`). The page never names what to charge: it can only agree or disagree with the Worker's figures.

  Paid: 200 with `amount`, `card`, `bookingsConfirmed`, `confirming: null` (the flagged bookings confirmed and the
  membership active, by the webhook's own write). One of Stripe's own tries had already paid it: nothing sent,
  `amount: "0.00"`, `alreadyPaid`, the membership brought up to date (no figures needed). No clear end: 200 with
  `confirming` (the website's sentence; `amount` null while nobody can say whether it was taken, the amount when the
  money went through and the membership isn't up to date yet, or had ended: `paid_after_end`, held for a person with
  Mark refunded as the desk's).
- **The refusals** (`customer/payment-words.ts`, drafts, the site's apostrophes; contract
  `customerPaymentRefusalSchema`, reasons `CUSTOMER_PAYMENT_REFUSALS`): W47r's reasons mapped by `paymentRefusalWords`
  (`nothing_to_pay`, `membership_ended`, `no_saved_card`, `card_not_ready`, `still_confirming`, `busy`,
  `figures_changed`, `try_again`; one with no entry is `get_in_touch`), and the send's own: `declined` (402
  PAYMENT_FAILED: the bank's words, which `runRetry` now hands on as `bankSaid`, then "Nothing has been taken."),
  `bank_confirmation` (402 PAYMENT_NEEDS_AUTHENTICATION: "Your bank wants to confirm this payment. Please call us.",
  for Stripe's `authentication_required` and for a payment Stripe leaves waiting on the customer; that one is held,
  so no second payment can start until it ends, and the quote and every press say the same again, read from the open
  record by `openRetryWaitingOn`), `not_taken` (Stripe refused the request for a reason that isn't the bank's: its
  words go to the log). Every one is definite with its reason and words in `details`, so the page lets its press key
  go. The desk's sentences, Stripe's request errors and every Stripe id go to the log only (`logDetail`).
- **A database failure.** Before the record: rolled back, CONFLICT `try_again`. After the record nothing throws (W47r:
  anything unexpected is held). P1's COMMIT with no answer stays INTERNAL.
- **An INTERNAL answer is not kept against the press key (W92h "Noticed" 4)**: `http/route.ts`, `internalNotStored`,
  set on this press and on `POST /api/v1/customer/card` and on no other route (pinned). The route layer stored every
  answer under the press's key, so a COMMIT with no answer was given back to every press of that key for ever. With
  the option, an INTERNAL answer has the key's row deleted instead (`http/idempotency.ts`, `releaseIdempotencyKey`:
  only while it is still in progress), so the same press again passes the gate, claims the key afresh and runs, and
  finds the truth by the handler's own records, never by the key: the card save's K1 saves the same card again (no
  money); this press finds its record open (`still_confirming`, nothing sent; reconcile ends it not taken past the
  window) or none (it pays, once). Every other answer, a refusal included, is stored as before; if the row can't be
  deleted it stays in progress (CONFLICT, never a second run). Only for a handler safe to run again after stopping
  anywhere; a route that says it without `idempotent` is thrown when it is defined.
- **No email**: a paid retry sends none today (the desk's press, the webhook's `invoice.paid` and reconcile queue
  nothing; `EMAIL_KINDS` has no kind for it), so the customer's press sends none either. No new kind, no migration.
- **Staff's list.** A held website payment is listed with the desk's own lines, saying whose it was
  (`memberships/failure-messages.ts`, `PAYMENT_RETRY_STUCK_WORDS_WEBSITE`: "A membership payment the customer made on
  the website ...", chosen by the record's `channel` in `orders/stuck-list.ts`; the desk's lines are word for word as
  they were).
- **The switch kind** `customer_payments` (`orders/order-switch.ts`, ORDER_KINDS' twenty-first, last). Reconcile never
  asks it: a payment left with no clear answer is still finished once it is off.
- **The website** (`components/account/CardPopup.tsx`; WQ224). Figma draws no pay state in Update card (1399:38281, on
  a phone 1177:20641) or Add card (1399:38309, 1180:24257), so it is drafted from the nearest drawn pay popup (Add
  add-ons' pay step, AddOnsPayModal 1399:34508) in this popup's own layout; every word is a draft
  (`lib/account/words.ts`, `ACCOUNT_CARD_PAY_COPY`).
  - What opens it: the pressed card or item says what the popup is opened as (`lib/account/card.ts`, `cardTurnOf`):
    Add card when the read names no card (the W92h report's noticed 5: "Card added"), and `pay: { membershipId }` only
    for a membership whose payment failed, while `MEMBERSHIP_PRESSES.payNow` is on (`lib/account/presses.ts`). The
    failing Membership card's Update card (`lib/account/membership.ts`, `AccountMembership.tsx`) and the Dashboard's
    failed-payment item (`lib/account/dashboard.ts`, `AccountDashboard.tsx`); its "Update your card to keep your
    membership." line stays (noticed 2).
  - What it offers is the quote's to say (`lib/account/card-pay.ts`, `payOfferOf`), asked once as the popup opens
    (`lib/account/writes.ts`, `paymentRetryQuote`: a read, no key), the button showing the loading ring meanwhile. An
    amount: "Save card and pay £45" (`pounds` of the quote's own text: nothing is summed, WQ123's whole pounds), with
    a line above the button saying what the press takes and from which card. `canPay`: the saved card as a way to pay
    beside the others (the checkout's "Saved Card (•••• 1234)"); chosen, the button reads "Pay £45". A new card is
    the one chosen as the popup opens (W92i2, WQ227: the saved card is, when the quote says it can pay: the last
    section). No amount: W92h's popup, saving a card only, with the Worker's words for why.
    The quote refused (the switch off, the membership not found): the same, with not a word. No answer: the same, and
    "We couldn’t check your payment just now, so this will only save your card."
  - One press: the card saved by W92h's three steps, then, at the one place a card is saved (`sendSave`), the payment
    as its own press (`CARD_PRESS.pay`, its own key; `paymentRetry`) with the figures the popup showed when the press
    began (`payFiguresOf`: the quote's amount as it came, the card's brand and last four; R7). The card just saved is
    from then on the saved card the popup pays with, so it is never given to Stripe a second time, and its fields are
    made again, empty. "Pay £45" sends only the payment.
  - Paid: the page closes the popup, says "Payment made. Your membership is active again." (`cardPaidToast`;
    `confirming`'s sentence in its place; "Your payment had already gone through. ..." for `alreadyPaid`) and reads
    again. Not taken: the Worker's words in the popup, after "Your card is saved, but we couldn’t take your payment."
    when this press saved the card; the page behind reads again, and the popup then offers what the Worker now would
    (the refusal's own `quote` for `figures_changed`, `quoteOfRefusal`; else the quote asked again). No answer: the
    press keeps its key and what it sent, and the popup never says that nothing was taken.
  - A wallet still only saves the card (Stripe's sheet for a card-save shows no amount), so the line over the wallet's
    own button names the amount, and the payment follows the save as for a typed card.
  - A login the Worker won't take, at the quote, the card-save, the save or the payment, closes the popup (noticed 9;
    the frame asks them to sign in).
  - With them: the Add card tile's corners are 4px (WQ225; `components/components/cards/AddCardTile.tsx`); the
    no-card note reads "No saved card yet. Add one here, or save one at checkout." (WQ226); `PressLink`'s `busy` and
    `busyWords` are optional (noticed 10; `components/account/account-parts.tsx`); the stories' fake Stripe with
    `ready: false` offers no wallets (noticed 11; `components/checkout/sample-payment.ts`); and in the popup Expiry
    stands above Security code wherever "Security code" (87px) doesn't fit beside its ⓘ: the popup's ways under 316px
    wide, a window under 380px (noticed 6; `components/modules/checkout/PaymentMethods.tsx`, a container query by the
    popup's own name, so the checkout is as it was, and the popup as drawn at 390px).
- Tests: `customer/payment-retry.test.ts` (the quote and the press: W47r's refusals in the customer's words, another
  customer's membership and one not there, paid with the flagged bookings confirmed, a decline that changes nothing,
  3-D Secure held and said again, a card step open, the figures changed with the new figures, the switch off either
  kind, a body naming a customer or an invoice, paid with a newer invoice started (`confirming`), a read failing before
  the press (`try_again`), the desk's press and quote as they were), `http/idempotency.test.ts`
  and `customer/card.test.ts` (an INTERNAL answer not kept, and which routes say so), the kind lists and
  `customer/words-apostrophes.test.ts` (the payment words read too). The website's: `lib/account/card-pay.test.ts`
  (21: the offer by quote, the words, the figures sent back, the refusal's quote, the notices, the toasts),
  `lib/account/writes.test.ts` (the two calls), `lib/account/bookings.test.ts` (seventeen addresses; the payment's
  figures come only from the quote), `lib/account/card.test.ts`, `membership.test.ts` and `dashboard.test.ts` (what
  each press opens the popup as), and the stories `components/account/AccountCard.stories.tsx` (Save card and pay
  and Pay with the saved card on a desktop, a phone and at 320; paid; declined; 3-D Secure; the card saved and the
  payment refused; no payment sent when the card isn't saved: the bank's refusal, the Worker's, a save with no answer;
  Add card from the Membership page and the Dashboard, and then paid; a wallet; the figures changed; no answer and
  the same press again; nothing to pay; the quote unread or still being asked; signed out at each call; at 375).

## Batch 3's fix-up: a save in hand, the press limit on the card presses, the popup over a page not read (W92i2)

Brief W92i2: the batch 3 review's S1 to S3 and N1, WQ227, WQ228. **No migration.** Contracts: `too_many_tries` added,
last, to `CUSTOMER_CARD_REFUSALS` and `CUSTOMER_PAYMENT_REFUSALS` (`contracts/customer-account.ts`; the staff app's
workerContracts.ts regenerated, types only). No new kind: `customer_cards` and `customer_payments` are as W92h and
W92i left them, both still off.

- **S1: with a save in hand the quote names no amount** (`customer/payment-retry.ts`). W92i's quote named the amount
  for `card_not_ready` always, so after "Save card and pay" had saved the card and its move of the membership was
  still open (a card step with no clear answer from Stripe), the popup asked for a card again. `quoteNow` now reads,
  only when `card_not_ready` is what stands in the way, whether a card step of the customer's own is open
  (`cardSaveInHand`: `openSteps`, `kind === 'payment_method'`, their `customerId`: the read and the test of W47r's own
  guard, `memberships/retry-payment.ts`, `cardAndTurnRefusal`). One open: `amount: null`, `canPay: false`, the saved
  card named, `blocked: card_not_ready` (a second save would change nothing; reconcile finishes the first). None open
  (the subscription has another card, or none, and nobody is moving it): the amount, for "Save card and pay", as
  before. `no_saved_card` keeps the amount, as before. A step Stripe refused for good still counts as open (a person
  is already asked to look). The read failing is the quote's failure: no amount is ever named on a guess. The press is
  unchanged: it refuses `card_not_ready` before the figures are looked at, and sends nothing (R4).
- **S2: the card presses and the payment are counted** (`server/http/rate-limit.ts`). `CHECKOUT_COUNTS` gains
  `card_setup`, `card_save` and `payment_retry`, and `checkoutAllowed(request, what)` takes one of the list: the
  checkout's own limiter (`CHECKOUT_LIMITER`, 10 a minute an address), each press under its own count, because one
  "Save card and pay" sends one of each (counted together, a try could be refused part-way, its card confirmed and not
  saved). Each of the three routes' gates is the switch, then the count, both before the press's key is claimed
  (`app/api/v1/customer/card/setup/route.ts`, `card/route.ts`, `memberships/[membershipId]/retry-payment/route.ts`).
  Past the limit: 429 RATE_LIMITED, reason `too_many_tries`, "Too many tries. Please wait a minute and try again."
  (`customer/card-words.ts`, `customer/payment-words.ts`), with nothing read from Stripe, nothing written and no answer
  stored (the key is unused, so the same press goes through once under the limit). Never counted: the same press sent
  again (its stored answer: the route layer runs a gate only for a key it hasn't seen), a press the switch refuses, one
  with no login, a body the route won't take, and the quote (a read: its gate is the switch alone). It counts by
  address, as the checkout's does, not by customer.
- **N1**: `orders/order-switch.ts`'s W92g paragraph now says which routes under
  `/api/v1/customer/memberships/:membershipId/` ask `customer_memberships` (W92g's three; W92i's two retry-payment
  routes there ask `customer_payments`).
- **The website** (not rules):
  - S1 (`lib/account/card-pay.ts`, `cardStillSettingUp`; `components/account/CardPopup.tsx`, `offerFrom`): a quote read
    after a refused payment that says only that the card that payment was to be taken from is still being set up (no
    amount, `card_not_ready`, the same brand and last four) leaves what the popup offered alone: that card, chosen,
    "Pay £45", no card's fields, under the Worker's "try again in a few minutes" words; for this press's own save and
    for every later "Pay £45" of the same opening. With an amount and `card_not_ready` (no save in hand) nothing is
    said over "Save card and pay £45" (`payOfferOf`). `keepsCardSave` (`lib/account/card.ts`) keeps the confirmed
    card-save after `too_many_tries` (S2), so the card is never given to Stripe a second time.
  - S3 (`AccountMembership.tsx`, `AccountDashboard.tsx`): the card popup is drawn while a card offers the press or once
    it has been used, whatever the page's read has come to (as W92g's cancel popup is), and what Apple Pay is told of
    the renewals comes from the page's last answer. So a Pay with no answer whose page then can't be read again keeps
    its popup, its words and its press key. The popup is drawn outside the page's column on both pages, so what the page
    draws later (its "couldn't load" words and Try again) is out of reach behind it (`components/ui/usePopup.ts` makes
    what is beside a popup inert as it opens). On closing, when the button that opened it has gone from the page, the
    focus goes to a heading by script (`account-parts.tsx`, `pressHasGone`).
  - WQ227 (`lib/account/card-pay.ts`, `opensOnSavedCard`; `CardPopup.tsx`): on a failed renewal the saved card, when
    the opening quote says it can pay, is the way chosen as the popup opens ("Pay £45"), New Card second. Only for a
    customer who has done nothing with the ways to pay while the quote was read: a way picked, a card begun or the
    focus among them is never changed under them.
  - WQ228 (`lib/account/membership.ts`, `actionsOf`; `lib/account/words.ts`): the Membership card's card button reads
    "Add card" when no card is saved, as the popup it opens (`cardTurnOf`'s mode).
- Tests: `customer/payment-retry.test.ts` (S1: the review's rule test, a save's send unclear and then no amount; R4
  before and after reconcile; the amount only while no card step of the customer's own is open. S2: the payment
  counted, the three counts apart, what is never counted), `customer/card.test.ts` (S2: both card presses counted, each
  its own count, what is never counted; the words and the reasons), `server/http/rate-limit.test.ts` (the counts and
  their keys). The website's: `lib/account/card-pay.test.ts` (`cardStillSettingUp`, nothing said over "Save card and
  pay", `opensOnSavedCard`), `lib/account/card.test.ts` and `lib/account/writes.test.ts` (a 429 with a reason is a
  definite refusal, and keeps the card-save), `lib/account/membership.test.ts` (WQ228), and the stories
  `components/account/AccountCard.stories.tsx` (saved, not ready yet, then "Pay £45"; the popup over a page that can't
  be read, on both pages; the saved card chosen first and New Card second; a choice made while the quote is read
  kept) and `AccountMembership.stories.tsx` (no card saved: "Add card").

## The card popup's polish: `card_not_usable`, no way chosen while the quote is read, the no-card words (W92i3)

Brief W92i3: WQ229, WQ230, and the W92i2 report's noticed 6, 9 and 12. **No migration.** Contracts: `card_not_usable`
added, last, to `CUSTOMER_PAYMENT_REFUSALS` (`contracts/customer-account.ts`; the staff app's workerContracts.ts
regenerated, types only). No new kind: `customer_cards` and `customer_payments` are as they were, both still off.

- **`card_not_usable`: R4 with no card save in hand, in its own words** (`customer/payment-retry.ts`, `quoteNow`;
  `customer/payment-words.ts`, `cardNotUsable`, `CARD_NOT_USABLE`). W47r's guard says one thing (`card_not_moved`:
  the saved card isn't the subscription's card) for two cases, and W92i2 told them apart only by the amount: a save of
  the customer's in hand (waiting helps) and none (the subscription has another card, or none of its own, and nobody
  is moving it: waiting changes nothing). Both were given `card_not_ready`'s "We’re still setting up your card with
  our payment provider. Please try again in a few minutes.", which is untrue of the second. `quoteNow` now puts
  `card_not_usable` in `card_not_ready`'s place when the rule said `card_not_moved` and `cardSaveInHand` says none is:
  "Your saved card can’t be used for this payment. Add a card to pay." (The rule's other card reason, `card_step_open`,
  is a save in hand by itself: `card_not_ready` and no amount, with no second read of the steps, which W92i2 made and
  which could, between the two reads, name the amount for a card whose step had just closed.) The quote names the
  amount with it (`aCardSaveFixes`: `no_saved_card` or
  `card_not_usable`), as W92i2's S1 did; `card_not_ready` now always means a save is in hand, and never comes with an
  amount. The press goes by the same decision (`payOwnFailedRenewal` step 2 throws what `quoteNow` blocked: 409
  CONFLICT, nothing sent, no record), so the quote and the press never differ. Unchanged: a card that changes under
  the press's own locks (P1, P2: `card_not_moved` or `card_step_open` thrown by the rule) is still `card_not_ready`
  (`paymentRefusalWords`): a change in that moment is a save in progress. What it guards is unchanged: the old card is
  never charged.
- **The website** (not rules):
  - `card_not_usable` (`lib/account/card-pay.ts`, `A_CARD_SAVE_ANSWERS`): answered by the popup itself, as
    `no_saved_card` is: "Save card and pay £45", and the Worker's words aren't shown over that button. A press refused
    so shows them.
  - WQ229 (`lib/account/card-pay.ts`, `wayChosen`; `components/account/CardPopup.tsx`;
    `components/modules/checkout/PaymentMethods.tsx`, `payWith` may be null): on a failed renewal, while the opening
    quote is read a quiet "Checking your payment…" stands where the confirm line will, and on Update card (a card is
    saved, which the quote may say can pay) no way to pay is chosen for the customer: the ways to give a card are
    offered with none chosen and no card's fields. The popup takes its shape once, from the answer: the saved card
    chosen (WQ227), or New Card with its fields. Add card (no card saved, so none for the quote to choose) opens on a
    card's fields as before, and doesn't change shape at all. A way the customer picks meanwhile is chosen at once and
    kept (WQ227's rule). The W92i2 report's noticed 9: any press among the ways to pay
    counts as the customer's doing (a pointer-down on their box), so a tap that gives nothing the focus and changes no
    choice still keeps the saved card from being chosen for them.
  - WQ230 (`lib/account/membership.ts`, `failedPaymentLines`; `lib/account/dashboard.ts`, `attentionCard`;
    `lib/account/words.ts`, `addToKeep`): with no card saved the failed payment's note ends "Add a card to keep your
    membership." (on the Membership card and the Dashboard) and the Dashboard's button reads "Add card", as the
    Membership card's does (WQ228). All three follow the popup the press opens (`cardTurnOf`'s mode).
- Tests: `customer/payment-retry.test.ts` (no card of its own in Stripe: `card_not_usable` on the quote and the press,
  the words; S1's test: `card_not_usable` with the amount while nothing is in hand, `card_not_ready` with none while
  the customer's own card step is open; the words and the reasons). The website's: `lib/account/card-pay.test.ts`
  (`wayChosen`; `card_not_usable` answered by the popup; the samples), `lib/account/membership.test.ts` and
  `lib/account/dashboard.test.ts` (WQ230), and the stories `components/account/AccountCard.stories.tsx` (while the
  payment is checked: no way chosen, then the saved card, or New Card; a wallet or a card picked meanwhile kept; a press
  among the ways; on a phone; from the Dashboard with no card: "Add card"), `AccountMembership.stories.tsx` and
  `AccountDashboard.stories.tsx` (no card saved).

## The live domain (WQ237); a physical gift card's amount (W93d)

Brief W93d. **No migration. No contract change** (the bag's reason `amount_not_allowed` is the one already there, so
the staff app's workerContracts.ts is as it was). No new kind.

- **WQ237: the live domain is `thepaddockwellnessclub.co.uk`**, bare (`www.` redirects to it), in place of WQ2's
  (the same name without `club`), which nothing spells now. One constant decides the rest: `LIVE_HOST` in `lib/site.ts`.
  From it: `SITE_URL` (`app/layout.tsx`'s `metadataBase`; and the emails' default site, `server/email/resend.ts`
  `siteOrigin`, when `EMAIL_SITE_URL` is unset or isn't an https origin), `isLiveHost` (`lib/seo/robots.ts`; the
  design grid's overlay) and `LIVE_HOST_RULE` (`next.config.ts`'s no-index rule). Two places spell the domain
  themselves: `public/_headers` (Cloudflare reads that file, not the code; `lib/seo/noindex.test.ts` holds it to
  `LIVE_HOST`) and the calendar uid (`orders/order-view.ts`, `calendarFacts`:
  `<kind>-<id>@thepaddockwellnessclub.co.uk`, a literal on purpose: a calendar tells one entry from another by its
  uid, so it must not move if a host setting ever does). `lib/routes/outside.ts`'s `OWN_HOSTS` had the club's
  spelling already and is as it was.
- **What each host answers** (the built Worker run in workerd, and `lib/seo/noindex.test.ts`): on
  `www.thepaddockwellnessclub.co.uk` and on any other host (W148: the Worker's workers.dev address is off), every page, route
  and static file carries `X-Robots-Tag: noindex, nofollow`, and robots.txt is `User-Agent: *` / `Disallow: /`. On
  `thepaddockwellnessclub.co.uk` alone there is no `X-Robots-Tag`, and robots.txt lets the public site be crawled
  (not `/account`, `/checkout`, `/auth`, `/waiver`; AI search crawlers by name, AI training crawlers blocked: WQ14).
  The domain and its www are custom domains of the Worker, set in Cloudflare's dashboard since go-live (19 Dec), so
  `wrangler.jsonc` has no route.
- **A physical gift card takes only its type's amounts on sale** (WQ231; `orders/bag-quote.ts`, `mapBag`). The gift
  card page offers a physical card no Other amount (W93a: `otherFor`, `lib/shop/gift-card.ts`), but the bag quote and
  the order took one from any request that sent it. Now a gift card line whose `format` is `physical` and whose
  amount isn't a preset of its type on sale is refused before WQ63's rule is asked, with the bag's reason
  `amount_not_allowed` and words of its own (`BAG_WORDS.amount_not_allowed.physical_gift_card`, draft): "This amount
  isn't available for a physical gift card. Choose one of the amounts on the gift card page." Never the Other rule's
  words (whole pounds, the limits): a physical card has no Other field to put right. `mapBag` is where the bag quote
  (both routes, bag and checkout modes) and the website's order (both routes) build the basket, so the quote leaves
  the line out with its words (`leftOut`, `problem`) and the order is refused whole, naming the line
  (`line_unavailable`, 409, `line: { kind: 'gift_card', index }`), with nothing written and Stripe not asked, as an
  Other amount outside the limits already was. That includes a physical card at an amount taken off sale after it
  went into the bag (before W93d that became an Other amount). A digital card is unchanged.
- **The desk is unchanged**: `price-basket.ts` (`resolveGiftCard`, the one rule the staff quote, `place-order.ts`
  and the website share) still takes a custom amount for a card to collect or to post, as New Order offers it
  (Custom amount with Digital, Pickup or Shipping). W93d's rule is the website's alone, so it is in `mapBag`, where
  WQ63's Other rule for the website is.
- Tests: `orders/bag-quote.test.ts` (W93d: another amount refused on its line and left out, a digital card of the
  same amount kept; never the Other rule's words; an amount taken off sale; Other switched off; signed in and at the
  checkout, to collect and posted), `orders/website-order.test.ts` (W93d: the order refused naming the line, nothing
  written, Stripe not asked, signed in and a guest, and beside a line that can be sold; an amount on sale still sold,
  with a digital card at another amount), `email/outbox.test.ts` (its posted physical card is £30, so £30 is an
  amount on sale there). The domain: `lib/seo/noindex.test.ts`, `lib/design/grid-overlay.test.ts`,
  `email/outbox.test.ts` (the settings), `orders/order-view.test.ts` and `customer/account-bookings.test.ts` (the
  calendar uid).

## The account's Change email (W92j, migration 045)

Brief W92j (Q-A6 / WQ238; the W92 account plan's R10 and L-A16). **Migration 045, written and NOT applied** (the lead
applies it before the push). **A new kind, `customer_email`**, off. Contracts: `contracts/customer-account.ts`, "Change
email" (two inputs, two outputs, `CUSTOMER_EMAIL_REFUSALS`), exported last, so the staff app's `workerContracts.ts`
grows at its end.

**Who changes what.** Supabase changes the SIGN-IN's address, by its own email change: the page asks
`updateUser({ email })`, Supabase sends one 6-digit code to the NEW address, the page confirms it with
`verifyOtp({ email: <new>, token, type: 'email_change' })` and is given a new session whose token carries the new
address. The Worker never changes a login and holds no Supabase secret key. What the Worker does is make the customer's
record, their Stripe customer and the old address follow:

- **`POST /api/v1/customer/email/check`** (`customer/email-change.ts`, `checkCustomerEmail`), before a code is sent.
  What was typed can be an address (`newCustomerEmail`: the staff form's and the checkout's rule), isn't the one the
  account has in any case (`same_email`), and no OTHER customer holds it in any case, with or without a login
  (`lower(email) = lower($1)`, as the unique rule `customers_email_lower_key`; CONFLICT `email_taken`). Answers the
  address as the record would hold it (trimmed, small letters). **It never says whose an address is**: no id, name or
  login is in the answer or the log. A read: no lock, no write, no press key. Counted (`email_check`).
- **`POST /api/v1/customer/email/sync`** (`syncCustomerEmail`), once the code is confirmed. The body is empty (the
  input is a strict empty object: a body naming an address or a customer is refused 400). The customer is the token's;
  the ADDRESS is the token's login's, read from Supabase by the route with the customer's own token
  (`authenticateSignIn`: `getClaims`, then `getUser(token)`; the email confirmed, an email-code login, and the token's
  own email still the login's, so a token from before the change is refused). Then the change (below), and after it
  commits whatever a change of this customer's email still owes: the notices not yet sent (the route sends them now,
  `sendOwedEmailsNow`) and the Stripe customer's email. Answers `{ email, changed }`; `changed: false` means the record
  held the address already (a sign-in's mend got there first, or the press was sent again with a new key), and the
  page treats it as done. Idempotent (a press key), `internalNotStored`. Counted (`email_sync`).
- **Sign-in (L-A16)**: `linkSignIn` and `createSignInCustomer` (`customer/sign-in.ts`) mend a linked record that holds
  another address than its login, when the route passes `mendEmail` (the switch). After the sign-in's own transaction
  has committed, in a transaction of its own (`mendEmailAtSignIn`), which **never fails a sign-in**: anything that
  goes wrong leaves the record as it was, and the next sign-in tries again. The sign-in's answer gives the address the
  record then holds; `change` stays `none` (no contract change). It sends nothing itself: the notice goes with the
  5-minute schedule, the Stripe update with reconcile's run (or the popup's own press, if the mend got there first).

**The change** (`changeEmailIn`), one transaction:

1. The customer's own row locked **`FOR UPDATE`** and read. That is the lock its UPDATE takes (`email` is in a unique
   rule), taken at once so the transaction never asks for a stronger lock on a row it holds. It takes no other lock,
   so LOCK_ORDER is unchanged (it is the `customer` step, alone).
2. The row must still be linked to the login whose address is being written (`not_linked`: nothing written).
3. An address the record already holds in any case is no change (`same`): an imported customer's capitals stay, and
   nothing is written. A difference of case only is never a change.
4. Another customer holds the address: nothing changed; one `customer.email_change_refused` row (`reason:
   'email_taken'`, `from`, `to`, `heldBy`; one for a customer and an address, however often it is tried). The sync
   answers CONFLICT `email_taken` in words that ask them to get in touch (their sign-in now has an address their
   record can't take: only a person can put that right); the sign-in answers the record as it is.
5. Else `customers.email` is written; the notice to the OLD address is queued; `customer.email_changed` records
   `from`, `to`, `changeId` (a new uuid), `stripeCustomerId` (the record's, or null), `notice` (`queued`,
   `no_old_address`, `kind_not_live`), `how` (`account` or `sign_in`).

A unique rule that refuses the write (another customer took the address at that moment) ends the transaction; it runs
once more and then finds that customer (step 4). So does a deadlock. Any other database failure that rolled it back
is CONFLICT `try_again` (as the account's other saves, W92f S1); only a COMMIT with no answer stays INTERNAL, and the
route doesn't keep that against the key.

**The notice** (`email/account-emails.ts`; kind `email_changed_notice`; key `email_changed_notice:<customer>:<change>`).
Written in the change's transaction, due at once, with the OLD address as the row's `recipient` (the record no longer
holds it) and the new one in `details.emailChange.to`. `compose.ts` makes it from the row: to `row.recipient` only,
never the record's address; the first name is the record's when it is sent. No button, no link into the account, and
no help line of its own (its last paragraph asks for the reply, once). A blank old address owes none. **Migration 045** adds the kind to `email_outbox_kind_check`. Until it is applied the
INSERT writes nothing (its own `WHERE` asks `pg_constraint` whether the check names the kind), so the change is still
made and its audit row says `notice: 'kind_not_live'`: a refused row would have ended the whole change.

**Stripe** (`customer/email-stripe.ts`, by the pattern of `orders/made-customer-stripe.ts`). The change's audit row is
the record written first. What is owed: a `customer.email_changed` row less than 30 days old, with no
`customer.stripe_email_updated` row for its `changeId`, **whose `to` is still the record's email**, for a record that
names a Stripe customer. So Stripe is only ever given the address the record holds now, and a change the record has
moved on from is never sent. `sendOwedStripeEmails` sends `customers.update(<the record's Stripe customer>, { email })`
outside any transaction and then writes the settled row: `outcome: 'updated'`, or `'refused'` with Stripe's words for
a definite refusal (no such customer, an address Stripe won't take), which is never sent again. No clear answer (a
500, a timeout, no time left, Stripe not reached, a refused key): left, with no row, for the next run. It never throws.
- The press that made the change sends it once, under the change's key (`<customer>:email.<change>`).
- Every later send (reconcile's scheduled run, at most `MAX_STRIPE_EMAILS_PER_RUN` = 5, oldest first, after the made
  Stripe customers' deletes; or a later press of the same customer) is a request of its own: the change's key and the
  sender's request id, as a membership step's (`memberships/left.ts`, `stepKey`). Stripe keeps a 500 against a key and
  answers every repeat of that key with it, so the first key alone could never settle; and giving Stripe the same
  address twice changes nothing.
- A run asked for by staff (Resolve now) sends none, as it deletes no Stripe customer: housekeeping is the scheduled
  run's. Reconcile never asks ORDER_SWITCH: a change already made is finished with `customer_email` off.

**The switch.** `customer_email` (`orders/order-switch.ts`, the 22nd kind, last; `customer/account-switch.ts`:
`customerEmailPathOff`, `customerEmailGate`, `customerEmailOn`). Off: both routes answer ACCOUNT_PATH_OFF (501,
`switched_off`, `kinds: ['customer_email']`) from their gates, before the limiter is asked and before a press key is
claimed; a sign-in mends nothing. It can't stop Supabase changing a login's own address: off, such a login's record
keeps its old address until the kind is on and they next sign in. **The gates' order**: the switch, the limiter
(`server/http/rate-limit.ts`: `email_check` and `email_sync`, each its own 10 a minute an address), and on the sync
the login's read from Supabase (so a token Supabase no longer takes for its login is turned away with the key unused,
and the same press sent with the new token still runs).

**Words** (`customer/email-words.ts`, drafts for Wayne; curly apostrophes, held by `words-apostrophes.test.ts`):
`taken` "That email address is already in use. Please use a different one."; `takenAfterCode` "We couldn’t finish
changing your email, because that address is already used by another account. Please get in touch and we’ll help.";
`same` "That’s the email address you already use."; `invalid` (the checkout's "Enter a valid email address.");
`tooManyTries`; `switchedOff` and `tryAgain` (W92e's). A wrong or expired code and a code asked for again too soon are
Supabase's refusals, worded on the page (`lib/account/words.ts`).

**Codes.** `switched_off` ACCOUNT_PATH_OFF 501; `email_invalid` and `same_email` VALIDATION 400 (field `email`);
`email_taken` CONFLICT 409 (field `email` from the check); `too_many_tries` RATE_LIMITED 429; `try_again` CONFLICT 409.

**The website** (Personal info: `components/account/EmailChangePopup.tsx`, what each answer leads to in
`lib/account/email-change.ts`, the presses in `lib/account/writes.ts`, Supabase's two calls in
`lib/sign-in/supabase.ts`). The email on Personal info opens the popup; Send code asks the check, then Supabase for the
code; six digits are confirmed with Supabase; then the sync is pressed with the new session's token (a press key, an
empty body). Confirming the code also makes the frame ask who is signed in (`lib/sign-in/who.ts`, `whoIsSignedIn`): when
who am I answers a record whose address is not the login's, it asks `sign-in/link` once more (the mend above) and then
who am I again. So the popup's sync and a mend of the same change can reach the Worker together, in either order (the
real-Postgres test), and the sync may answer `changed: false`. The mend is asked at most once a look; a record that
can't follow (the kind off, the address another customer's) leaves them signed in as they were. With `customer_email`
off the popup still opens: Send code is refused in the Worker's words before Supabase is asked for a code.

**Supabase's own email** (the code, to the new address) is its "Change email address" template:
`lib/email/email-change-code.tsx`, the sign-in email less its button, rendered once by its test with
`CHANGE_EMAIL_TEMPLATE_OUT=<folder>` and pasted into Supabase, as the sign-in email is. It shows the code only: no link
that confirms the change (the site's link page signs in only, and the record must follow through the sync) and neither
address (it may be read by a stranger when the address was mistyped). **Supabase's settings the build leans on:**
"Secure email change" OFF (ON, Supabase sends a code to each address and wants both, so the popup's one code can't
finish the change); its own "Email address changed" notification OFF (the Worker's notice is the one sent).

**Standing checks for the lead** (read-only):
- logins whose address differs from their record's (a change not yet mended, or one refused as taken; 0 on 9 Dec):
  `SELECT count(*) FROM public.customers c JOIN auth.users u ON u.id = c.auth_user_id WHERE lower(btrim(u.email)) <> lower(btrim(c.email));`
- changes refused because another customer holds the address (each needs a person):
  `SELECT entity_id, details FROM public.audit_log WHERE action = 'customer.email_change_refused' ORDER BY at DESC;`
- Stripe updates refused for good, and changes whose old address was never told: 045's header gives the second; the
  first is `SELECT entity_id, details FROM public.audit_log WHERE action = 'customer.stripe_email_updated' AND details->>'outcome' = 'refused';`

Tests: `customer/email-change.test.ts` (both routes and the sign-in routes on the live schema with the fake Stripe:
taken in any case, the body never read, one press one change, the notice once to the old address, each way Stripe can
answer, the 30 days, without 045, the switch, the limiter, a stale token, a failed mend),
`customer/email-change-postgres.test.ts` (real Postgres: two customers to one address, a staff create at that moment
either way round, the press and a mend of the same change at once, the row lock), `testing/migration-045.test.ts`,
and the older ones the kind and the counts touch (`orders/kinds-off.test.ts`, `http/rate-limit.test.ts`,
`customer/sign-in.test.ts`, `testing/migration-040.test.ts`, `testing/migration-044.test.ts`, the three switch tests).
The website's: `lib/account/email-change.test.ts` (what each answer leads to, the two presses as sent),
`lib/sign-in/who.test.ts` (the mend asked once, and only for a login that has moved on), `lib/sign-in/email-code.test.ts`
(Supabase's answers read, its two calls pinned), `lib/email/email-change-code.test.ts` (Supabase's template) and the
stories (`components/account/AccountEmail.stories.tsx`).

## A stuck email change, told (W92j2, WQ246; the W92j review's S1)

Brief W92j2. No migration, no new kind, no new switch. A customer's record and their sign-in can be left at different
addresses that the sign-in can't put right, two ways (one gap):

- **`email_change`**: the sign-in has an address another customer's record holds, so the record couldn't take it
  (`customer.email_change_refused`: the sync's step 4 above, or a sign-in's mend).
- **`sign_in`** (W85a's): a sign-in was turned away because the record with its address is linked to another sign-in
  (`customer.sign_in_refused`, which now also keeps `email`, the turned-away login's address). Supabase lets one login
  hold an address, so the record's own login has moved off it and the record didn't follow.

**The customer** (`customer/details.ts`, `readCustomerDetails`). The details read answers **`emailChangeStuck`**: true
while the address the customer's own token carries is not the record's (in any case) and another customer's record
holds it. The address is the token's `email` claim (`server/auth/customer.ts`: `VerifiedToken.email`, then
`CustomerContext.loginEmail`, trimmed and small letters; null for a token with none, which is never stuck). It is worked
out from the live records each time, so it is true exactly until the record and the sign-in agree again, or the other
record lets the address go (then the next sign-in's mend finishes the change). Save details and Save address answer it
too (their answer is the read, given the route's `loginEmail`); the Dashboard's use of the read gives none (it doesn't
show it). A customer only ever learns this of their own record, as a yes or no: never whose record holds the address.
Personal info shows "We couldn’t finish changing your email. Please contact us." under the email, "contact us" a link to
`/contact` (`lib/account/words.ts`, `ACCOUNT_EMAIL_COPY.stuck`, draft; `components/account/AccountDetails.tsx`,
`EmailStuckNote`), and the page shows it at once when a closed Change email reads the details again.

**Staff** (`customer/email-stuck.ts`, `listStuckEmails`; **GET `/api/v1/staff/customers/stuck-emails`**, any active
staff member; the staff app's thin `getStuckEmails` and Overview's "Needs attention: sign-ins", hidden while empty). A
line for each customer's latest refusal of each kind that is newer than the customer's latest `customer.email_changed`
or `customer.email_change_cleared`, while its cause still holds:

- `email_change`: the record doesn't hold the refused address (`to`); `heldBy` is the customer whose record holds it now
  (null once none does: the next sign-in finishes it);
- `sign_in`: the record still holds the turned-away address (`email`; a row written before W92j2 has none, and is read
  as the record's address now) and is still linked to the same sign-in (`linkedAuthUserId`).

Each answers `customerId`, the names, `recordEmail`, `loginEmail` (the address the sign-in has, as last seen), `kind`,
`since` (the refusal's time) and `heldBy`, longest waiting first. The Worker can't read Supabase's logins, so a line
clears by what it can see: the record's email changing (the customer's change, a mend, staff), the record coming to hold
the refused address, the record moving off a turned-away address or being linked to another sign-in, or a sign-in
finding its record holding its own address while a line is open (`clearStuckEmail`, from `withEmailMended` once the
mend has run: one `customer.email_change_cleared` row, `details: { channel, how: 'sign_in', email }`, written under the
customer's row lock, never failing the sign-in). So a sign-in a person puts BACK to the record's address clears at that
customer's next sign-in, not before. The refusal row's once-only rule (`REFUSED_ALREADY_SQL`) now counts only since the
record's email last changed or a line was last cleared, so a change stuck again on the same address shows again.

**Staff words** (`frontend/utils/stuckEmails.ts` in the staff app, drafts): the heading "Needs attention: sign-ins"; the
badge "Email change stuck" or "Sign-in turned away"; under the name "Signs in as <login>, but the record still has
<record>: another customer's record (<name>) has <login>." (once none does: "<login> is free now, so the change finishes
the next time they sign in."), or "A sign-in as <address> was turned away: this customer's record has that email but is
linked to another sign-in."; the list not read: "The booking system didn't answer, so customers whose email or sign-in
needs attention can't be listed right now. Look again in a minute."

The lead's standing check "changes refused because another customer holds the address" (above) is now this list.

Tests: `customer/email-stuck.test.ts` (the customer's read from their own token only, never another's state; the save
answers; the staff route staff-only; each way a line clears; a refusal again after a change; a turned-away sign-in's
line; the staff app's `getStuckEmails` through the route and unanswered, and its words), `server/auth/customer.test.ts`
(the token's email), `customer/sign-in.test.ts` (the turned-away row's `email`), `lib/account/details.test.ts` and
`lib/account/email-change.test.ts` (the note and its words), and the stories (`AccountDetails.stories.tsx`: Personal
info, email change stuck, on a phone and with Change email off; `AccountEmail.stories.tsx`: the address taken after the
code then closed, a stuck change then one that finishes).

## Paying for a booking change in the browser, dark (W92k)

Brief W92k (the W92 account plan's W92k row; L-A2, L-A5, L-A6, L-A7, R6, R7). **No migration. A new kind,
`website_flows`**, off. The changes that start one are the next section's (W92lmn); this is what they share. Contracts:
`contracts/booking-payments.ts`.

**A third method of the flow, `website`,** beside the saved card's and the reader's (W19, W12). The three rules are the
desk's own (`settleBooking`, `moveBooking`, `addGuestToBooking`), given `actor: { type: 'customer', id }`: never a copy.
What differs for a customer's press is in one file, `bookings/customer-change.ts`:

- **The switch** is asked first, of every customer's press, however it is paid (`websiteFlowsPathOff`:
  `website_flows`, and `booking_changes`, which the change itself stands on; ACCOUNT_PATH_OFF, `switched_off`, the kinds
  off in `kinds`). A press that brings no `switchValue` is refused as off.
- **Whose booking.** Before C1 and again under the booking's lock; anyone else's is NOT_FOUND `booking_not_found`,
  exactly as one that doesn't exist. The customer is the one the options name (a route takes them from the token).
- **How it is paid.** Store credit, a gift card and `website`. Cash, `card` (the desk's charge with nobody there) and
  `reader` are VALIDATION `invalid_payment_method`. `payWith: 'saved_card'` (an option, never the input) makes the payment
  name their saved card, for them to confirm on-session (L-A7); the default is a card or wallet entered there.
- **What they confirmed.** A customer's press that sends no `figures.amountDue` confirmed £0, so any other amount is
  refused as changed (R7) and nothing they weren't shown is taken. A price they send, `canManagePricing` and
  `canIssueRefunds` are ignored: the catalogue's prices, always.
- **Money back** (L-A5). A cheaper move gives store credit; `refundMethod: 'card'` is refused before C1
  (`refund_method_invalid`), the quote offers no card, and the plan has no card part. Nothing a customer presses here
  sends a card refund: the one that exists is reconcile's, for a payment that came after an undo.
- **The rows** name the customer (`actor_type 'customer'`, `channel: 'customer'`) and no staff member.

**Starting it** (`bookings/website-flow.ts`, `startOnTheWebsite`). C1 is today's, one transaction with no Stripe: every
claim, then the flow's record last (`method: 'website'`, `channel: 'customer'`, the Stripe customer, the saved card when
they chose it). Then one PaymentIntent under `<pendingId>:website-intent` (`websiteFlowIntentRequest`, built from the
record alone): `payment_method_types: ['card']` (Apple Pay and Google Pay are cards to Stripe; Klarna, Link and the rest
never show), `metadata` the flow's own and `method: 'website'`, no `confirm`, no `off_session`, no `setup_future_usage` (a
new card isn't kept), no `receipt_email`. It is written onto the record, and the press answers `websitePayment`
(`pendingId`, `paymentIntentId`, `clientSecret`, `amount`, `savedCard`). Stripe refused it: undone there and then,
`payment_not_started`. No clear answer: held, never undone by the press (`payment_unconfirmed`); the page never had the
secret, so it can't be paid, and reconcile cancels it. With nothing left for a card, the change goes through with the
press and Stripe isn't asked.

**Finishing it, once** (`finishWebsiteFlow`), asked by three:

| Who asks | Paid | Still with the bank | Anything else |
|---|---|---|---|
| The page, `POST customer/booking-payments/:pendingId/finish` | C2 | left, `pending` | the payment cancelled, then the undo |
| Stripe's notice (`payment_intent.succeeded`, `metadata.method: 'website'` with a `pending_id`) | C2 | left | left: the notice only ever finishes |
| Reconcile, past 15 minutes | C2 | left (`payment_processing`), watched by a close by hand | cancelled, then undone |

It reads the payment live from Stripe, never from what it was told, then runs W12's C2 or undo. Each locks the flow's
row and looks again, so the route and the webhook can never both finish one; a success that lands while the page is
cancelling is finished. C2's order is `order_source 'online'`, `payment_method 'card'`. A fault of ours or no answer
from Stripe is `pending` to the page and an error to Stripe, which sends the notice again.
**Paid after an undo (R6):** C2 finds the flow undone and records `reader_payment.charge_without_record`, and reconcile's
late refund gives it back in full under `<pendingId>:refund-reader`, as it does a reader's: refunded once, however often
it is told (two asks at the same moment can each write the row; the refund has one key).

**The undo looks at the membership again** (W92lmn; the W92k review's item 1; the desk's reader and saved card too). While
a Settle or a Move of a credit booking is held, the booking carries no membership, so a renewal paid or failed, a
membership ended, or one refunded in full can't see it. The press writes the membership's status on the flow's record
(`old_membership_status`, only for a membership credit booking). The undo locks the membership in its place in
LOCK_ORDER, puts the old values back, then compares:

| The membership now | The booking |
|---|---|
| As it was at the press (or no status on the record: one from before this) | exactly the old values |
| Active again | confirmed, no pay-by, unless its session is after the membership's last day |
| Past due, or ended | Payment needed if no longer covered, by the database's own functions (`membership_mark_payment_failed`, `flag_uncovered_credit_bookings`; one refunded in full has no last day and covers nothing from today) |

Never decided by "is it active now": a booking can be Payment needed on an active membership, and that is what the press
found. A renewal landing as the undo runs waits for the membership, then finds the booking back and changes it itself.

**The finish route** is signed-in, asks no switch (a payment in hand is always finished), takes no press key (it is safe
to ask again) and is given the token's customer (`ownedBy`): anyone else's payment is NOT_FOUND `payment_not_found`.

**On staff's side.** While it is being paid the booking's other presses are refused, as for any payment in progress
(`paymentOpen`, `bookings/load-booking.ts`); the stuck list shows it at 15 minutes, its words starting "A customer is
paying for this booking change on the website."; a close by hand undoes it and watches the payment; the reader's two
routes refuse it.

**Words** (`customer/booking-payment-words.ts`, drafts for Wayne): the payment's own. The three rules' refusals (a full
session, a changed amount, an open payment) are the desk's words; the next section puts them in the customer's.

**The page's step** (`components/account/ChangePayPopup.tsx`) asks for the finish after every attempt, so only a change
whose tab was closed waits for the 5-minute check.

Tests: `bookings/website-flow.test.ts` (each of the three changes: the start, paid, declined, 3D Secure left, abandoned,
unclear at each step, told twice, the webhook through its signed route, the switch, whose it is, the figures, store credit
and gift cards (held, given back and spent once; one card, two changes), the membership changed meanwhile, the saved card,
money back, the desk beside it), `bookings/website-flow-postgres.test.ts` (real Postgres: the page, the notice and the
check at once in every order, the bank's yes at each moment of the undo, one refund from two checks, a renewal paid or
failed as the undo runs, two tabs, the desk's press at once), the sweep's `w92k-` scenarios
(`testing/sweep/website-flow-presses.ts`), and the switch lists (`orders/kinds-off.test.ts`, `bookings/lapse-sweep.test.ts`,
`catalog/plan-switch.test.ts`, `memberships/membership-switch.test.ts`).

## A customer changes their own booking online, dark (W92lmn)

Brief W92lmn (the W92 account plan's W92l to W92n; L-A3, L-A4, L-A5, L-A19; WQ195, WQ240, WQ241, WQ245). Contracts:
`contracts/booking-changes.ts`, exported last. **No kind of its own:** `website_flows` and `booking_changes`, asked by each
route and again by the rule.

| POST `/api/v1/customer/bookings/:bookingId/…` | The change | Closes online |
|---|---|---|
| `addons/quote`, `addons` | add-ons (W92l) | 2 hours before the session starts |
| `guests/quote`, `guests` | one guest (WQ195) | 2 hours before |
| `move/quote`, `move` | to another public session (W92m) | 24 hours before the session it is on now |
| `settle/quote`, `settle` | paying for one that is Payment needed (W92n) | at its pay-by, or when its session starts |

### What every change shares

- **The rule is the desk's own,** given the customer as its actor (W92k), never a copy. `customer/booking-changes.ts` only
  turns what the website sends into what the rule takes, and the rule's answer into the website's.
- **A quote is a read that is refused exactly as its press would be,** so the page never offers to pay for a change that
  can't be made. It claims nothing and takes no press key.
- **When they may** (`bookings/customer-change.ts`, `customerMayChange`; L-A3, L-A4): asked by the quote, and again by the
  press under the booking's lock. One reason is given, the first that holds: cancelled; a payment open on it (before the
  rest: while one is, the booking can read as anything); checked in; still to be paid for; finished; past the cut-off;
  another order of theirs still being paid for that holds a membership or pass it is buying (W92lmn2, the last section). The
  hours are `CHANGE_CLOSES_HOURS`, real hours (`time/london-time.ts`); exactly that long before is still in time. The
  account's booking page offers each by the same figures; the last reason is said once it is pressed.
- **How it is paid** (`customer/change-pay.ts`): store credit, one gift card, then the card, by the checkout's own function
  (`choosePayment`, so a card is never asked for 1p to 29p). The press sends back every figure it was shown: one that can't
  be read, or that no longer stands, is refused and nothing is taken (Q18, R7). A gift card is its code; its id never
  leaves the Worker.
- **Limits.** A wrong gift card code counts in the checkout's own limiter (`codeLimiterFor`), in a quote and in a press
  alike. Each press is counted under its own name in `CHECKOUT_COUNTS`, ten a minute; past it, nothing is read and the
  press's key isn't used. The finish has no limit (a payment in hand is always finished).
- **Words** (`customer/change-words.ts`, drafts for Wayne). Every refusal of the rule goes through `forCustomer`; one with
  no words of its own gets a plain sentence, never the desk's. The payment's own refusals (W92k) are left as they are.
- **Ids.** A booking's and a session's id are put in small letters by the contract (`databaseId`; W92lmn2: a cancel's too,
  `contracts/customer-cancels.ts`): a booking's records (a refund still being checked, what its payments took) are found by
  its id as text, so one sent in capitals would find none.
- **Emails** (`email/change-emails.ts`) are written in the transaction that makes the change: the press's own when nothing
  was left for a card, else the finish (`orders/reader-flow.ts`, `finaliseFlowInTransaction`), whoever runs it: the page,
  Stripe's notice or the 5-minute check. The route then sends them; any it can't, the 5-minute schedule does. An undone
  change owes none, and neither does a desk one. The kinds migration 046 adds are written only once the table's check names
  them: a refused row would end the change it is written in, one already paid for included.
- **While its payment is waiting** the booking read (`customer/account-bookings.ts`) says `paymentOpen`, by the staff
  page's own test, and offers nothing (W92lmn2: nor any guest's waiver email).
- **The session it is on** is in that read too (`sessionId`): the page marks it "Current" when a new time is chosen.
- **A booking that never moves online isn't offered a move** there: a private one, and one a discount code took money off
  (`promoOnBooking`, the move's own check).
- **What its order says.** The order holds the card's money only, as a desk payment's does, so a refund counts each part
  once. What store credit and a gift card paid is on the change's record, and the order page, the confirmation email and
  the booking's payments read it from there (`orders/order-view.ts`, `CHANGE_STORE_CREDIT_SQL`, `CHANGE_GIFT_CARD_SQL`; a
  website change's only). An order that paid for add-ons alone says so (`addOnsOnly`), and `paidInAll` is what the
  booking's payments come to together.
- **A payment with no order** (Wayne's Q36: a move, or a Payment needed booking, paid for with nothing on a card) is listed
  on the booking's page from its own audit row (`booking.move`, `booking.settle`), online or at the desk, with `change` for
  what it was and no order to open. `storeCreditBack` is what cheaper moves have given back, so the page still adds up.
- **Secrets.** Each press is on `pruneClientSecrets`' list (`server/http/idempotency.ts`), or its stored answer would keep
  the payment's secret for 7 days.

### Add-ons, and a guest (W92l, WQ195)

Over `addGuestToBooking` (W20). An add-on is named by its Sanity id, 1 to 20 of each. Its price is the customer's own: a
member's, a sale's. **Which are on add-on credits is the Worker's choice,** the checkout's own (`chooseAddonCredits`: Herd
only, a whole line or none of it, the period's own credits before the bonus, only for a booking they attend). The press says
how many credits it was shown, and any other number now is refused (`credits_changed`).

A guest is their name, their email and the 18 or over tick, each refused by its own field in the checkout's words. Their
price is a place in a public session, or what a private hire of one more costs more: £0 while its price covers the group. A
full session, and a booking with as many people as one can have (6, or 10 private), are refused when quoted.

The emails: the change's own order's confirmation (`order_confirmation`, none when nothing was paid), and the new guest's
waiver link (`guest_waiver`, one a place ever). Only theirs: `queueOrderEmails` would invite the booking's other unsigned
guests again.

Tests: `customer/booking-changes-add.test.ts` (through the routes, in customer-changes.ts's harness: each price and credit
case, each way to pay, the finish, each refusal in its words, the cut-off to the second, the limits, whose booking it is, the
emails, what its order says, and the money given back by a later cancel), `bookings/website-flow.test.ts` (the emails
whoever finishes it), `customer/account-bookings.test.ts` (the offers, `paymentOpen`, the payments), and the sweep's `w92l-`
scenarios through the real routes (`testing/sweep/customer-change-presses.ts`). The sweep's price-paid check
(`testing/replay/invariants.ts`) counts store credit and a gift card beside a card against the change's add-ons after the
card, as refunds do (`bookings/money-left.ts`).

### A move (W92m, WQ240)

Over `moveBooking` (W24), everyone on the booking and their add-ons with it.

- **Where to** (`bookings/move.ts`, `customerMayMove`): any public session the website would sell them now with room for them
  all, by its own rule (`sessions/online-booking.ts`: on sale, more than 30 minutes away, its time not taken by another
  service's booking). Never to or from a private one. The desk moves a booking to any open session of its type, up to its
  start. Asked by the quote, and again under both sessions' locks.
- **Never online:** a booking a discount code paid part of (the desk's own rule), and one whose places have no price kept
  (`places_unpriced`): the desk moves that one for nothing, with someone looking.
- **The price** is the desk's: each place's difference, a member's at their own price. Dearer is paid for as above. Cheaper
  goes to store credit, never a card (L-A5), in the press's own transaction. An order is written only for a card's money.
- **Their session credit** (Q34, Q54): the quote says what becomes of it, `kept`, `current_membership`, `given_back` or
  `lost`, and the press sends that back beside the store credit it was shown. Either one changed: refused, before anything
  about how it is paid (`credit_changed`, `refund_changed`). It is `given_back` only when they can use it again: its month
  covers today and its membership is still on, or its pass hasn't expired (`bookings/credit-usable.ts`).
- **A payment open on the booking is said first,** at the desk too (the W92k review's item 7): while one is, the booking reads
  as moved already, so a second press used to hear "pick a different session".
- **The emails:** `booking_moved` to the customer (the new time, the old one, what they paid or get back) and
  `guest_booking_moved` to each guest with an email of their own (the two times, nothing of the money). One of each for a
  move, whatever runs it; ended with nothing sent if the booking has since been cancelled or moved again.

Tests: `customer/booking-changes-move.test.ts` (through the routes), `customer/booking-changes-move-postgres.test.ts` (a desk
move and a desk cancel against an online move, each first, then free-running; two tabs), the sweep's `w92m-` scenarios, and
W92k's own moves, whose seeds now have the timetable made.

### Paying for a Payment needed booking (W92n, WQ241, WQ247)

Over `settleBooking` (W19): a booking made on a session credit their membership no longer covers, paid for at the price its
place was booked at, never worked out again. Nothing else on it changes, and nothing else on it can be changed until it is.

- **When** (`bookings/customer-change.ts`, `customerMayPay`): what stops every change stops this, then one reason more: it
  is confirmed (paid for already, or covered again), or its pay-by has come or its session has started (`STILL_PAYABLE_SQL`,
  which is also what the account's booking page offers Pay by). The pay-by is a real moment read as the lapse sweep reads
  it, so at its deadline a booking is the sweep's alone. A press begun before then is in time, even if it waits for the
  booking's lock past it: Postgres's `now()` is when its transaction began.
- **Beside the lapse sweep (W43):** both lock the booking. While its payment waits it reads as confirmed with no pay-by, so
  the sweep leaves it alone; one given up after its deadline is put back, and the next sweep cancels it. Where the sweep is
  itself waiting on the membership's payment being tried again (W47r-a's hour), the booking still can't be paid for past
  its pay-by.
- **Beside the membership's own payment (R9; `membership_mark_paid`):** landing first, it confirms the booking on its
  credit, and the press is refused with nothing taken. Landing while theirs waits, it finds a confirmed booking and leaves
  it: paid, it stays paid for and the credit is theirs to use; given up, the undo sees the membership is good again and
  confirms it on its credit (the W92k review's item 1).
- **A payment open on the booking is said first,** at the desk too (its item 7): a second Settle used to hear "no longer
  awaiting payment" while the first one's was still being taken.
- **The email:** `booking_confirmed` (WQ247), one a booking ever, however it was paid: once paid for it hangs on no
  membership, so it can't be Payment needed again. Its figure is the whole price. Ended with nothing sent if the booking is
  no longer confirmed when it comes to be sent.

Tests: `customer/booking-changes-settle.test.ts` (through the routes), `customer/booking-changes-settle-postgres.test.ts` (the
sweep at the deadline and the membership's payment, each first, then free-running; the desk's cancel; two tabs), and the
sweep's `w92n-` scenarios.

### Migration 046 (written, not applied)

`supabase/migrations/046_email_outbox_booking_change_kinds.sql`: `email_outbox_kind_check` gains `booking_moved`,
`guest_booking_moved` and `booking_confirmed` (WQ247) after 045's twelve. **Applied before this Worker is pushed:** without it
a booking is still moved or paid for online, and nobody is emailed about it. Its Down refuses while any row of the three is
there. Tests: `testing/migration-046.test.ts`; 040's, 044's and 045's take it out first, or put it back after.

## The W92lmn review's fixes: what an unpaid order holds, the waiver email, three small things (W92lmn2)

Brief W92lmn2 (the W92lmn review's S1, O1 and S2, and three of W92lmn's "Noticed"). No migration and no new kind.

**What an order still being paid for holds (S1, O1).** T1 writes a pass always, and a membership when something in the order
draws on it (`active`; Herd, with its add-on credits, when yearly), all before anything is paid. Until T2 they read as paid
for: member prices, session credits, add-on credits, for nothing. And once any other row names one, its order's undo can't
remove it: the order is stuck, and the customer keeps what they never paid for. `buyingUnpaidSql`
(`orders/pending-order.ts`) says when an order of the customer's holds one, and while it does nothing of theirs that would
read it is priced or written:

| Whose press | Refused meanwhile | In whose words |
|---|---|---|
| The customer's | a change to a booking (add-ons, a guest, a move), when it is quoted and when it is pressed: the last of `customerMayChange`'s reasons | the checkout's (`order_still_processing`, `orders/website-words.ts`) |
| The customer's | any website order, free or not | the same |
| Staff's | any New Order for them, however it is paid | Q10's (`ORDER_STILL_PROCESSING_MESSAGE`) |
| Staff's | add-ons on a booking of theirs, and a Move of one (its dialog says so before the press, `blocked`) | the same |

- **Whoever took that order, and however old it is:** it ends with its payment (T2) or its undo, whichever of the page,
  Stripe's notice, the 5-minute check or a close by hand brings it.
- **Not refused:** paying for a Payment needed booking (`customerMayPay`: the price kept on the place); a guest with no
  add-ons, at the desk (a guest's price is never a member's); anything at all for an unpaid order that buys neither, beyond
  Q10.
- **Asked after the customer's lock,** which T1 takes first and a change takes with its booking's, so of an order and a
  change pressed at once the second sees what the first wrote. In New Order and the website's order it is one of the
  basket's facts (`orders/load-basket.ts`, `buying_unpaid`).

**Resend waiver email waits for the payment (S2).** A guest being added is on the booking before their place is paid for, and
a refused card takes the place away again, with every count of its emails. So while a payment is open on the booking
(`PAYMENT_OPEN_ON_BOOKING_SQL`, the staff page's own test) the account's booking read offers the email for none of its
guests, and the customer's press is refused `payment_open`: after the reasons that don't depend on it (their own place,
nothing to sign, finished, no email), before L-A10's limits. Staff's Send waiver email is as it was.

**Small things.**

- A cancel's booking id is put in small letters by its contract, a session's and an event's. One sent in capitals was
  cancelled, but its records were written under the capitals, where nothing looks for them.
- In Stripe a customer's own payment for a Payment needed booking is "Payment for booking (<id>)"; the desk's Settle is
  still "Payment to settle lapsed-membership booking (<id>)" (`bookings/settle.ts`, `settleDescription`).
- The booking panel's stepper stops at 20 of an add-on (`lib/book/book.ts`, `MOST_OF_AN_ADD_ON`): the most the Worker prices
  on one booking (`contracts/bag.ts`), and the most the bag keeps.

Tests: `orders/website-order.test.ts` ("W92lmn2": each change quoted and pressed, paying meanwhile, a second order on an
unpaid membership and on an unpaid pass, what isn't refused, the desk's New Order, add-ons, guest and Move, an order the
desk's own reader is taking), `orders/website-postgres.test.ts` ("W92lmn2", on real Postgres: each press held until the
checkout commits, the add-ons first, then 20 rounds free-running), `customer/booking-changes-add.test.ts` and
`customer/resends.test.ts` (the waiver email, beside each kind of open payment), `waivers/staff-waiver-email.test.ts` (staff's
still goes), `customer/cancels.test.ts` (capitals), `bookings/website-flow.test.ts` and `bookings/settle.test.ts` (the words in
Stripe), `lib/book/book.test.ts` (20, beside the contract and the bag).

## Close my account, and Download my data, dark (W92o, W92o2, W92o3; migrations 047 and 048)

Brief W92o, the Worker's part (backlog 21; the W92 account plan's W92o: Q-A7 to Q-A9, G3, G12, L-A8, L-A9, L-A12, R5; WQ242 to
WQ244), with W92o2's two rules: a membership has to have ended first (WQ253), and nothing in the seven days after a change of
email (WQ254); and W92o3's fixes from the W92o review (S1 to S6; WQ256). Contracts: `contracts/account-close.ts`, exported last.
Off until ORDER_SWITCH names `customer_close`, and nothing else: a close changes nothing in Stripe. Off: ACCOUNT_PATH_OFF, from
the gate, before a press key is claimed (`customer/account-switch.ts`).

| Route (`/api/v1/customer/…`) | What it is |
|---|---|
| GET `close` | what has to be sorted out first, the day it can be done after a change of email or, with neither, the pass sessions lost |
| POST `close/code` | emails a 6-digit code (Send code, and Resend code) |
| POST `close` | the close: the code, and what the page showed (Q18) |
| GET `export` | the latest copy of their data they asked for, when they can ask again, and the day they can after a change of email |
| POST `export` | emails them a copy |

**Never a deleted row.** Bookings, memberships and passes go with a deleted customer, and orders, payments and signed waivers
have to be kept. So the record is closed (047's four columns), and its name is taken away straight after. One statement in the
Worker deletes a customer, the undo of an unpaid guest order's own record (`orders/undo-order.ts`), and a test reads the source and the
saved schema to hold it to that one.

### What has to be sorted out first (`customer/close-blockers.ts`)

One list, asked by the page's read, before a code is sent, by the close itself under the customer's lock (R5), and before a
closed account's name is taken away. With anything on it nothing else is said. Nothing here asks Stripe.

| Kind | What it holds |
|---|---|
| `bookings`, `events` | still to come, by the account's own Upcoming test |
| `bookings_to_pay` | Payment needed, its session started or not |
| `orders` | something still to post or hand over (`account-orders.ts`, `GOODS_SQL`, the list's own test), whatever was refunded beside it |
| `store_credit` | any left |
| `memberships_to_pay` | a membership payment that failed |
| `owed_to_you` | money the club owes them (WQ243), on any order or booking; an event's is in its order's |
| `refund_open` | a refund claimed and not finished: it can still end as money owed. Or (W92o3, S4) a place they paid for at an event the club has called off: calling it off refunds nobody, and no list of money owed has it, until staff refund the booking |
| `payment_open` | a payment still being taken: an order not finished, or a change to a booking |
| `payment_to_check` | a payment of theirs that staff have to settle (W92o3, S5), from staff's own lists (`orders/stuck-list.ts`): one Stripe took after a membership ended, one for a new payment date or a failed renewal that got no clear answer (from the moment it starts, not 15 minutes on), and a subscription an undone order left at Stripe. "Please contact us first", with no figure: it may have been due |
| `membership` | each one that hasn't ended (WQ253): `renewing`, `ending` with the day it ends, or `past_end` |

**A membership is in the way until it has ended,** so nothing is ever taken after a close. It has ended when its row says cancelled,
or when its last day has gone by and it has no subscription, or Stripe was seen to have ended that (`memberships/still-live.ts`).
The day alone isn't enough: Stripe ends a cancelled one at its renewal moment, some hours into the day after the last, and one
whose end never got to Stripe goes on being charged. Nor is the row alone: one refunded at the desk says cancelled while Stripe may
still have its subscription (`orders/refund-subscription.ts`). With Stripe still holding its subscription, one whose end day has gone
by and one refunded are both `past_end`, which the page words "Please contact us first"; staff have each in their stuck list. One
whose payment failed has two rows, the payment and the membership: it has to be paid before it can be cancelled (W40).

### The seven days after a change of email (`customer/email-wait.ts`, WQ254)

The code and the copy go to the account's address, so somebody else at a sign-in left open could change that address to their own,
then do either. So for seven days the code, the close and the copy are refused (`email_changed`), and the two reads answer the day
that ends (`waitUntil`). It is read from the change's own audit row (`customer.email_changed`), which Change email writes and a
sign-in that mends the record (L-A16) writes too; a refused change starts none. London's days: changed on the 10th, at any time, it
ends as the 17th begins. It is said before anything to sort out, and before "one copy an hour"; and it is not on the list above, so
a closed account's name never waits for it.

### The close (`customer/close.ts`)

1. **The code** (`customer/close-code.ts`): ten minutes, five wrong tries, used once, only the newest. A guess is one statement
   on the code's own row, committed by itself: a wrong one counts whatever happens next, and guesses sent together take turns.
   The table holds a keyed hash. The digits come from LINK_SIGNING_SECRET and the code's id (`email/close-emails.ts`), so every
   try at the email sends the same six, and the database alone can't give them away. One a minute, five an hour.
2. **One transaction,** the customer's row FOR UPDATE first. The sign-in still theirs; nothing in the way; the passes they confirmed
   still the ones lost (else `figures_changed`, with them as they now stand); the code used; the record closed; an audit row
   (`customer.account_closed`, no address in it); `account_closed` owed to the address it had.
3. **After the commit,** and not able to fail the press: the sign-in removed (WQ242).

The record then: `closed_at`; the email in `closed_email`, with `closed-<id>@closed.invalid` in its place, so the real one is free
for a new account at once (L-A8); the sign-in in `closed_auth_user_id`; and the phone, date of birth, address, consents and saved
card gone.

- **At the same moment as something else of theirs,** whichever has the customer's lock first wins. A booking made at the desk
  first is on the list, and the close is refused; one made after goes on the closed record (staff can still sell to it). A
  website order that waited is refused (`orders/website-order.ts`): its owner is signed out, and could neither pay for it nor
  see it.
- **The same press sent again** once it has closed the account is answered CUSTOMER_NOT_LINKED (UNAUTHORISED once its token has
  run out, within the hour) before its stored answer is looked at. After no answer, the page reads CUSTOMER_NOT_LINKED as closed.

### Afterwards (`customer/closed-accounts.ts`)

Run by the 5-minute schedule (`server/scheduled.ts`), 20 accounts and 20 seconds at most, in random order. It asks no switch: an
account closed while the kind was on is finished after it is off.

- **The sign-in,** where the press couldn't remove it.
- **The name,** once nothing that would have to be sorted out first is there again (a booking or a membership staff put on the record
  since, say) and no email is owed to them: at the first run after the closing email has gone, so within minutes. If that email was
  given up, it waits while staff's list shows it, 7 days (W92o3, S2): it is all that tells the owner if somebody else closed the
  account, and the name and address are how staff can. Stripe first: every saved card off, then the name, email, phone and address
  (no clear answer leaves it for the next run; a refusal for good is kept on the audit row, `customer.account_anonymised`). Then one
  transaction: their own place on each booking and event, the address an order was posted to, special requests, the address on the
  emails sent to them, their own presses' stored answers, the record itself ("Closed account", `anonymised_at`), and everything of
  theirs that still holds the address the account closed with.
- **The addresses they had before that one,** 90 days after the close (W92o3, S3; `customer/old-addresses.ts`). Until then the audit
  rows that name them are the only trail if a stolen sign-in changed the address and then closed the account. Each is what a
  `customer.email_changed` row says the record's was changed from, and theirs until that row. In one transaction: the five kinds of
  audit row that keep one (an email changed, refused or cleared, a sign-in refused, Stripe's answer to one), each less its
  addresses; and what either step takes off for one address: a gift card they sent to themselves, a guest's place they gave their own
  address for (and the copy a removed guest's refund keeps), an email sent to it, and Stripe's words quoting it, as why an order was
  undone or a payment cancelled ("an address" in its place). One row says it is done (`customer.old_addresses_removed`, no address
  in it). Audit rows are changed here and nowhere else.
- **Kept:** their bookings, orders, payments and signed waivers, with no name; guests, who are other people; **reasons and notes that
  staff typed, whatever is in them** (WQ256: why a place or a booking was cancelled, notes on store credit, membership credits,
  payment dates and prices); an address somebody else gave for them (a place on another customer's booking, a gift card bought for
  them); and anything about whoever has had the same address since.

### Download my data (`customer/data-export.ts`, WQ244)

Once an hour, counted from the outbox's own rows, and not in the seven days after a change of email (above). Made as it is sent
(`email/compose.ts`) and kept nowhere: the row holds who asked and the address. Two files: `your-paddock-data.html`
(`lib/email/data-file.tsx`: no link, picture, font or script) and `your-paddock-data.json`. HTML and not a PDF: no PDF library is
installed. W92o3 (S6): the page writes its styles once, not on every line as an email has to, and the files are encoded in one step
(`server/email/resend.ts`). Before, 3,500 visits needed more than 256 MB, and a Worker has 128: it stopped part way. Now they need
about 40 (`customer/data-export-memory.test.ts`, in Cloudflare's own runtime: `testing/in-workerd.ts`).

What is in it is named field by field, from the account's own reads less their ids, and three statements for what no page shows
(the record; each order's promo code, address and card; the waivers they signed). Never a staff note or name (special requests and
cancel reasons are staff's: L-A1), an id of any kind, a gift card's code (L12), or anything of another customer's. Guests are
counted, not named. The file says what it leaves out.

### Migrations 047 (applied 11 Dec 2026) and 048 (written, not applied)

`supabase/migrations/047_close_account.sql`: the four columns with `customers_closed_check`, `account_close_codes`, the three email
kinds, and WQ242's `remove_closed_customer_login(login)`, which removes one Supabase sign-in, only a closed account's that no
customer is linked to, and which only `paddock_worker` may call. **Applied before W92o's Worker was pushed:** without it every
checkout by a signed-in customer fails, with `customer_close` on or off (`orders/website-order.ts` reads `closed_at` with the name
on their record), and the schedule's closed-accounts step fails every 5 minutes (a line of its own in the log; the rest of the run
goes on). A Worker from before W92o reads none of it. Its Down refuses while any account is closed, or any email of the three kinds
is there.

`supabase/migrations/048_customers_old_policies.sql` (W92o3): the two row level security policies `customers` has from before there
was a Worker ("Users can view own customer data", "Users can update own customer data") dropped. Nobody can use them today: no role
they would hold has a right to the table. Nothing in the Worker needs it, so it can go on before or after a push.

Tests, through the real routes with the switch on (`testing/close-account.ts`): `customer/close-quote.test.ts` (each thing to sort
out first, a membership until it has ended, the seven days), `customer/close.test.ts` (the close, each thing that can come up between
the page and the press, a membership and the seven days at both presses, the code, the passes confirmed, the presses again),
`customer/close-postgres.test.ts` (on real Postgres: the sign-in removed and not, and a desk booking, a website order, a membership
or a change of email at the same moment, two tabs, guesses together, two runs of the 90-day step), `customer/closed-accounts.test.ts`
(what it waits for, what it takes away, what it keeps, 90 days on no address of theirs in any table, that nothing deletes a
customer), `customer/data-export.test.ts` (the seven days, what is in it, and what must not be),
`customer/data-export-memory.test.ts` (3,500 visits in the Worker's memory), `customer/close-page.test.ts` (the website's own calls
and figures, `lib/account/writes.ts` and `lib/account/close.ts`, answered by these routes), `email/outbox.test.ts` and
`email/outbox-postgres.test.ts` (the two encodings, the seventh time, one at a time), `testing/migration-047.test.ts`,
`testing/migration-048.test.ts`, and the sweep's `w92o-` scenarios (`testing/sweep/closing-presses.ts`). What staff still have to
settle is `testing/close-unsettled.ts`'s.

## Membership payments and their receipts in the account (W94a, WQ255)

Brief W94a's first item: Stripe's own receipts go off at launch, so every membership payment Stripe takes is listed on the
account's Membership page, each opening a receipt. Contracts: `contracts/membership-payments.ts`, exported last. Two reads, in
`customer/membership-payments.ts`; nothing is written, here or in Stripe, so there is no switch and no migration.

| Route (`/api/v1/customer/…`) | What it is |
|---|---|
| GET `membership-payments` | every payment for the customer's memberships, newest first, each with where its receipt is |
| GET `membership-payments/:number` | one payment's receipt, by Stripe's number for its invoice ("TQVDRXF4-0032") |

**Only Stripe holds them.** Nothing here writes a renewal down: the webhook's `invoice.paid` only marks the membership paid
(`membership_mark_paid`), `stripe_webhook_events` keeps a notice's outcome and not its amount, card or period, and no audit row is
written. So they are read from Stripe each time, as the Membership page already reads a failed payment's next try. A table would
need a migration, a copy of every payment taken so far, and refund notices to keep it right; Stripe's figures are always current (a
refund made in Stripe's dashboard included).

**What is listed.** The first payment and a payment date change are orders: their lines, opening the order's own receipt. Then
every invoice of each membership's subscription that Stripe shows paid by a payment it took: a renewal (one Stripe's retry or a
press took later is the same invoice, one payment, dated the day it was taken), a plan change, anything else; and the first invoice
too when no paid order sold the membership (an older sale). Never a failed attempt (its invoice isn't paid), an invoice paid with
nothing taken (a coupon, the balance, W41's £0 one), or the first invoice an order took (the order's line is that payment). The card
is the payment's charge's; refunded is that charge's `amount_refunded`, as part or all (no figure: L-A1).

**Whose.** The token's customer, while the account is open (a closed account has none, and Stripe isn't asked), and only their
memberships an unpaid order didn't sell (WQ103). Stripe is asked only for those memberships' subscriptions, so a number is found
only among their own payments: another customer's is not found, in the same words as one that doesn't exist. A number of no
invoice number's shape is refused before anything is read. No Stripe id reaches an answer; Stripe not answering in time fails the
read (`PAYMENT_UNCONFIRMED`, the page offers Try again) rather than leave a payment out.

**The website.** The Membership page lists them under the membership cards, drawn as Store credit's History card
(`components/account/MembershipPayments.tsx`); a receipt is `/account/membership/receipts/<number>`, drawn on its own with the order
receipt's parts (`components/checkout/ReceiptParts.tsx`, `components/account/MembershipReceipt.tsx`). Figma draws neither.

Tests: `customer/membership-payments.test.ts` (on the live schema with the fake Stripe: every kind, a retried renewal, a plan change,
part and full refunds, another customer's receipt refused, a closed account's none, Stripe not answering, and the website's own two
asks, `lib/account/api.ts`, answered by these routes), `lib/account/membership-payments.test.ts` (the page's words and addresses)
and the stories `components/account/MembershipPayments.stories.tsx` and `MembershipReceipt.stories.tsx`.

## The moved emails' calendar file; the session's name in every booking email (W94a, WQ257)

**One calendar entry per booking.** Every calendar file of a booking is made by `lib/calendar/ics.ts` from the same facts
(`orders/order-view.ts`, `calendarFacts`): the order confirmation's attachment, the account's and a guest's waiver page's **Add to
calendar**, and now `booking_moved` and `guest_booking_moved`, which attach the booking as it is now (only while its session is to
come, as the confirmation does; `email/compose.ts`, `movedCalendar`). All carry the booking's own UID,
`booking-<booking id>@thepaddockwellnessclub.co.uk` (an event's `event-<id>@…`), so a calendar that has the entry moves it rather than
adding a second one. (Since W92z2 a guest's or attendee's own files carry their place's UID instead: the last section.)

**SEQUENCE.** RFC 5545 has a calendar keep the newer of two files with one UID by its SEQUENCE, which RFC 5546 says must be there
once it is above 0. A booking's is the count of its `booking.move` audit rows (`calendarRevisionSql`; written by every move,
`bookings/move.ts`, or `bookings/refunds.ts` once a cheaper move's refund is settled, and never taken out), so it only goes up and
needs no column; nothing else changes a booking's time (a session's start can't change while it has bookings). An event's is 0.
DTSTAMP is when the email was owed (the outbox row's `created_at`), as before. The files have no ORGANIZER, as Add to calendar's
never had (RFC 5546 lists one for PUBLISH; with it a calendar would show the entry as the club's invitation). The tests check the
spec; that a real calendar moves its entry is for the live test.

**The name.** Every booking email names its session (or event) as the order confirmation's booking card names it: Figma's Label 12,
GT America Medium 12px, uppercase (`lib/email/parts.tsx`, `NamedLines`): booking_confirmed, both moved emails, the three
cancellations through the generic format's `sections[].name`, and the guest waiver invite and signed copy, which Figma draws in
Copy 14 (Wayne's choice, 11 Dec 2026). The name is its own line, 16 under the section's label and 16 over the time. The plain text
is as it was (no casing there).

Tests: `lib/calendar/ics.test.ts` (each file checked against RFC 5545: lines, folding, escaping, one UID, a UTC DTSTAMP, SEQUENCE),
`customer/booking-changes-move.test.ts` (each moved email's file is Add to calendar's for the booking now, the confirmation's UID,
SEQUENCE 1 then 2), `email/session-names.test.ts` and an assertion in each booking email's own test (the name's style is the card
title's, read from the card: `testing/email-styles.ts`).

## The W92z audit's fixes (W92z2; WQ264; migration 050)

**No account with a password (S-presignup, WQ264).** Supabase's public key lets anyone call `signUp` with someone's email and a
password of their own. Supabase then emails "Confirm signup" to that address, and the old template's button confirmed the account
for whoever pressed it, leaving it with a password the caller knows. Two fixes, either enough alone. (a) "Confirm signup" carries
the code only: `lib/email/sign-in-code.tsx`, `ConfirmSignupEmail`, the sign-in email with no button (the HTML Supabase holds is
written by `sign-in-code.test.ts`; Magic Link keeps its button). (b) Supabase's Custom Access Token hook,
`public.custom_access_token_hook(jsonb)` (050; run by `supabase_auth_admin` alone, reads no table), refuses a token whose
`authentication_method` is `password`, and the refresh of a session a password made (`claims.amr`). Every way the site signs in
is `otp` (the emailed code, the Magic Link button through `/auth/confirm`, Change email's code) or `token_refresh` of one, so none
is refused. The hook does nothing until it is switched on in Supabase's dashboard (Authentication, Hooks), and while it is on the
function must stay (a missing one fails every sign-in). "Reset Password" is the club's words with no link and no code
(`lib/email/reset-password.tsx`).

**Rights (M-herd-rpc).** 050 takes EXECUTE on `refresh_herd_flags()` and `rls_auto_enable()` from PUBLIC, anon and authenticated
(the hourly job and the Worker keep theirs), and every right anon and authenticated held on tables in public (row level security
doesn't stop a TRUNCATE). A function a later migration makes in public is still everyone's to run unless that migration takes it
from PUBLIC: a per-schema default can only add to Postgres's own.

**What a customer route tells and takes.** An order that is gone tells how it ended only to the customer who placed it
(`orders/website-settle.ts`, `goneOrderEnding`: unless the gone order's `order.create` row is the asker's, the signed-in read
answers as for a made-up id). `POST card/setup` records the card-save it made (an audit row, `customer.card_setup`, with the
setup's id) before it answers the secret, and `POST card` reads that record first: Stripe is never asked about a card-save this
customer's own press didn't make (`customer/card.ts`). Every input under `app/api/v1/customer` is strict all the way down, so a
key the route doesn't name is a 400 (`server/customer-route-inputs.test.ts` fails on a loose one). A customer is signed in by the
Authorization header alone; Supabase's cookie alone is 401 (`server/auth/customer.test.ts`).

**A closed account's order.** The order read gives no email for a customer whose account is closed (`orders/order-view.ts`;
`customer.email` is null in the contract): never the record's made-up address, nor the one they had. The confirmation page then
leaves out "Sent to" and Save your details, the receipt its email line, and the order's emails the gift card's "Sent to" line
and the address after the name in the club's new-order email (`email/compose.ts`, `sentToLines`). When a closed record's old
address is forgotten, only rows from when that address became theirs are touched (`customer/old-addresses.ts`, `SINCE_SQL`):
whoever had it before keeps what they were sent.

**Who is signed in (M-popup).** `components/frame/SignInHost.tsx` notes who is signed in where it learns it (`check`, `logOut`),
before the state is set, so a press straight after a new login reads the new answer. Its outside calls are one prop (`calls`), as
Checkout's `auth` is; `SignInNewLogin.stories.tsx` runs a new login through the real host.

**A move's email (M-two-moves, M-end-only).** A moved email is built from the oldest change that person was never emailed about
(`email/compose.ts`, `moveTrail`): "It was" is the time they were last told, and the money is that of every move since
(`movesTogether`). An earlier row with a later one beside it ends `moved_again`; back at the time they were last told with no
money moved, nothing is sent (`moved_back`); with money paid or given back on the way, the booker is told the money in words of
its own. A row waits, uncounted (as a membership email does while Stripe has its change), while a later move is still being paid
for or refunded, and while an earlier row is with a sender at that moment. A booking's second and later moves keep their number on
the row (`details.move.revision`). An event whose finishing time alone changed is told that, with the end on both lines
(`details.eventMove.wasEnd`, `spanLine`). A desk move's rows are marked `by: 'desk'`, and a guest is then told the booking has
moved, not that the booker moved it.

**A calendar entry per place (M-cal-uid).** A guest or attendee whose address isn't the booker's has an entry of their own:
every file they are given (the waiver page and the signed copy, a moved email, a reminder, a cancel) carries
`place-<place id>@thepaddockwellnessclub.co.uk` (`lib/calendar/ics.ts`, `placeCalendarFacts`; `email/sql.ts`,
`OWN_CALENDAR_ENTRY`), so taking one guest off never removes another's entry at a shared address, and a guest added back is a new
entry. The booker's files, and those of a guest with no address or the booker's, keep the booking's UID. SEQUENCE is still the
booking's or event's revision, a cancel one more. Files sent before this carry the booking's UID and are not moved by the new ones.

**The desk takes a guest or some places off (N-emails 2 and 5).** The booker is emailed who and what came back
(`booking_guest_removed`, keyed by the place; `event_places_removed`, keyed by the event booking and the press's first place;
both in 050's check and written only once it names them, `KIND_LIVE`): from Remove Guest's own transaction when nothing goes to a
card, else from the refund that finishes it; never for a removal undone, a whole cancel, or the customer's own cancel online. The
removed guest's own row keeps the session they were taken off (`details.removed.session`), so a later move doesn't change what
their email says.

**Reminders (N-emails 6 and 7; N-screens 1).** A guest whose address is an open account's own with Booking reminders off gets no
guest reminder, asked when it is owed and again when it is sent (`email/reminders.ts`, `OWN_REMINDERS_OFF`). Booking reminders
ticked back on takes that address off "Don’t send me reminders" (`customer/account-details.ts`; it asks the database first
whether it may delete, which 050 grants, and the audit row says `optOutCleared`). No session reminder is queued while a cheaper move's
card refund is still to be recorded (its refund claim open: `email/sql.ts`, `MOVE_CLAIM_OPEN`): the booking is on its new session
before the move's own record is written, and a reminder then would go before the email that says it moved. The queue's conditions are named pieces
(`SESSION_OWED`, `EVENT_OWED`, `GUEST_OWED`, `ATTENDEE_OWED`) that the booking reads share (`guestRemindersToCome`): each place
of a customer's booking says `reminderToCome`, and the page's "We’ll remind Jim before your session." shows only when one is
still to come for every guest it names.

**Smaller.** The email-changed notice shows the new address masked to the old inbox (`email/masked-address.ts`:
"b***@example.com"). The signed waiver copy's plain text ends its line with the link (no full stop a mail app could take into
the address).

**The account pages by keyboard and screen reader (M-a11y 1 to 8; N-screens 5 and 6).** Screens only: no rule changed, and no
words on screen. An element a screen reader listens to is in the page, drawn, before its words arrive (`components/ui/said.ts`,
`THERE_WHEN_EMPTY`; a page's loading line through `components/ui/useWordsOnceThere.ts`), and a page's Fault is an alert. A popup
gives the page back in a layout effect's clean-up (`components/ui/usePopup.ts`), so the toast that follows it is heard. A toast's
words are said once, without "Close", by two always-there elements of its host (`components/components/feedback/Toast.tsx`), and a
toast stays until it is closed while the keyboard is in use. A field shows the keyboard's ring beside its designed focus state
(`app/globals.css`; Wayne, 14 Dec 2026); a key typed into a field is not keyboard use, but for Tab
(`components/frame/InputKind.tsx`). The phone's account menu goes at once for a pointer or a choice in its open list, and after a
key only on Enter or on leaving it; Log out only on Enter (`components/modules/account/AccountNav.tsx`). After a wrong code or a
code sent again the first box takes the focus; after Remove address, the Delivery address heading. Close is the first thing in
the Move and Add add-ons panels. "Update card (••••1234)" is said "Update card ending 1234" (`lib/account/words.ts`,
`saidWithoutDots`).

Tests: `testing/migration-050.test.ts` (on a real Postgres: the hook as Supabase calls it, every right before and after, the
Down), `lib/email/sign-in-code.test.ts`, `lib/email/reset-password.test.ts`, `orders/website-order.test.ts` (M-settle),
`customer/card.test.ts`, `server/customer-route-inputs.test.ts`, `server/auth/customer.test.ts`, `orders/order-view-closed.test.ts`,
`customer/closed-accounts.test.ts`, `email/move-emails.test.ts`, `email/place-calendar.test.ts`,
`email/taken-off-emails.test.ts`, `email/guest-reminders-off.test.ts`, `email/masked-address.test.ts`,
`customer/account-details.test.ts`, `customer/account-bookings.test.ts`, `lib/account/said.test.ts`,
`lib/design/tokens.test.ts`, and the stories `components/frame/SignInNewLogin.stories.tsx`,
`components/checkout/Confirmation.stories.tsx` (`ClosedAccount`), `components/ui/form-controls/FieldRing.stories.tsx`,
`components/components/feedback/Toast.stories.tsx`, `components/modules/account/AccountNav.stories.tsx` and the account pages'
own (`components/account/*.stories.tsx`).

## VAT on the receipts (W94b; WQ258, WQ258a, WQ263)

Both receipts (an order's, and a membership payment's from W94a) are full VAT receipts: the club's VAT number under its address
("VAT no. GB510107360") and, under the total, the VAT included ("Includes VAT at 20%: £7.50"). The number and the rate are
constants in `lib/vat.ts`, the one place both the receipts' words and the Worker read them (not a setting: a change there changes
every receipt, past sales' included). Every price includes VAT at 20%; a gift card sold carries none (it is due when the card is
spent). Nothing is written and nothing moves: two reads gained a figure, so there is no switch and no migration.

**The figure is the Worker's** (the site makes no sum): `vatIncluded` on the order read's totals (`contracts/order-view.ts`) and on
the membership receipt (`contracts/membership-payments.ts`), null when nothing on it carries VAT. One helper works it out for both,
`orders/vat.ts`: amount × rate / (100 + rate), a sixth at 20%, in whole pence, to the penny, half up, once on the receipt's whole
VAT-able amount (never line by line, which can differ by a penny). An order's VAT-able amount is Postgres's sum
(`ORDER_VATABLE_PENCE_SQL` in `orders/order-view.ts`): its lines and postage after the discount, plus what a change paid online took
in store credit or a gift card (as the subtotal counts it), less the gift cards it sold (a promo code never discounts one). A
membership payment's is Stripe's `total` for the invoice (after any discount, before the customer's Stripe balance paid any of it).

**What doesn't change it.** How it was paid (a card, store credit, a gift card spent, the Stripe balance); a refund since (the
receipt shows VAT as at the sale, and its refund line says so as before: no credit notes); a place paid with a membership or pass
credit has no price on that receipt, so it adds nothing (its VAT was on the membership or the pass). A receipt with nothing
VAT-able (a gift card alone, places on credits alone) says "No VAT on this receipt". The confirmation page, the account's order
page and the emails don't show it.

Tests: `orders/vat.test.ts` (the helper: half up, whole pence), `orders/order-vat.test.ts` (on the live schema, each figure checked by
hand: a plain booking, a discounted order, a gift card with other things, a gift card alone, rounding on the whole, store credit and
a gift card spent, credit places, a part refund), `customer/membership-payments.test.ts` (each receipt's VAT; the Stripe balance
paying part), `customer/booking-changes-add.test.ts` (a change paid online in parts), `lib/confirmation/confirmation.test.ts` and
`lib/account/membership-payments.test.ts` (the words), and the stories `components/checkout/Receipt.stories.tsx` and
`components/account/MembershipReceipt.stories.tsx`.

## The Contact page's messages (W102, migration 051)

`POST /api/v1/shop/contact`, public and with a press key. In order: the limit on the caller's address (`CHECKOUT_LIMITER`, counted
as `contact`), Turnstile (the widget's action is `contact`, so a token made for another form is refused), then
`contact/messages.ts`. One transaction saves the message (`contact_messages`) and owes its two emails, so a message its sender is
told was sent is one the club has; the emails are sent straight after and by the 5-minute schedule, and one given up is on the
staff stuck list. Any refusal reads the same on the page: "Sorry, your message didn't send" and the club's email address.

**The limit on an email address** is five messages a London day, as a guest's waiver email has, whatever capitals it is typed with:
anyone can type anyone's address, and each message emails that address. Presses for one address wait for each other (an advisory
lock), so six at once save five. There is no ten-minute wait between two: a second message is usually what they forgot.

**The emails.** `contact_message` goes to Site Settings' Email as Sanity had it when Send was pressed (`contact/club-email.ts`; with
none there, to `EMAIL_REPLY_TO`), with the sender as its reply-to and every field in it. `contact_message_received` goes to the
sender: that it arrived, and the subject they chose from the form's seven (`lib/contact/subjects.ts`). It never holds a word they
typed, so the form can't be used to send somebody else a message.

**Kept 12 months.** `purge_contact_messages()` runs nightly at 03:35 UTC as the database's own user and deletes older messages with
their two outbox rows. The Worker's role can read and add a message, never change or delete one. A message belongs to an email
address, not to a customer, so nothing on it names one; closing an account deletes those sent from its email (W103, below).

Tests: `contact/messages.test.ts`, `testing/migration-051.test.ts`, `lib/contact/*.test.ts` and the stories
`components/modules/content/ContactForm.stories.tsx`.

## Desk orders' emails, payment problem emails, a closed account's messages (W103; WQ313, WQ315; migration 052)

**An order made at the desk owes the emails a website order does** (`email/outbox.ts`, `queueOrderEmails`): the confirmation, each
guest's waiver invite, each digital gift card, the membership's welcome; never the staff's "new order to fulfil". Owed in the
transaction that marks the order paid: T1 (`orders/place-order.ts`) with nothing for Stripe to take (cash, store credit, a gift card,
credits), T2 (`orders/finalise-order.ts`) for a saved card and the reader. What goes to the customer is owed only while their record
has an email; a guest's waiver, and a gift card for somebody else, go all the same. The 5-minute schedule sends them. One statement
more in each transaction. The account holder's own place is sent nothing: staff record that waiver on the booking.

**A membership payment that fails** (`email/payment-emails.ts`, three kinds):

- `booking_payment_needed`: the credit bookings one failure flagged, in one email, each with its own pay-by time (`payment_due_by`:
  72 hours on, or the session's start when sooner). Written in the transaction that flags them, for the bookings stamped with that
  transaction's own `now()`, so one flagged before is never named again. The webhook, "Try the payment again now" and a reader flow
  undone on a past-due membership all come this way. `database.ts` runs it inside `membership_mark_payment_failed`'s transaction.
- `membership_payment_failed`: one for each invoice and try (`attempt_count`), so a notice sent twice owes one, and so does a press of
  "Try the payment again now" that fails (Stripe doesn't count it as a try).
- `membership_ended`: `customer.subscription.deleted` whose own reason is `payment_failed`, and only for a membership over here. A
  cancel anybody asked for is `cancellation_requested`, and owes only the email for the bookings it left to pay for (W105, below).

The last two are written after the membership's own change, each in a transaction of its own; a failure there fails the notice, and
Stripe sends it again. All three are made as they are sent: one no longer true (paid since, ended since, a later try failed since, no
booking left to pay for) ends with nothing sent. A member whose later try is paid is told nothing more: their bookings are confirmed
again, as the first email said they would be.

**Closing an account deletes its contact messages** with their two outbox rows, in the closing transaction
(`delete_closed_customer_contact_messages`, migration 052: a function that goes by `closed_email`, so the Worker still has no right to
delete a message or an email). Download my data lists them ("Messages you've sent us").

**In tests**, a scene that starts with a desk order has that order's emails in its outbox: read past them with
`NOT_THE_DESK_ORDERS_OWN` (`testing/desk-order-emails.ts`).

Tests: `email/desk-orders.test.ts`, `email/payment-emails.test.ts` (through the webhook route), `testing/migration-052.test.ts`,
`customer/close.test.ts`, `customer/data-export.test.ts`.

## The rest of the emails: what is owed by a date, by what has happened, and to the club (W104; WQ311, WQ312; migration 053)

Eighteen kinds, all the generic email (`lib/email/generic-email.tsx`), all through the outbox. Their words are drafts for Wayne and
the club (`DUE_WORDS` in `email/compose-due.ts`, `CLUB_WORDS` in `email/compose-club.ts`).

**Found by the 5-minute schedule, not written by each press** (`email/due-emails.ts`, `email/club-emails.ts`; `scheduled.ts`, after the
reminders and before the outbox is sent). What an email is about is already on record (an audit row, a date on the membership, the pass
or the gift card), so no press changed, and a run that was missed is made up by the next. Each key names what it is about, so it is
owed once however many runs see it. Nothing from before 053 was applied (`email_settings.emails_from`) or more than 7 days old is owed.
One statement for each kind, each in a try of its own; a fault is logged and leaves the others owed. Without 053 nothing is read.
Only the renewal's receipt (`membership_renewed`) is the webhook's (`email/payment-emails.ts`): `subscription_cycle` invoices with money
taken, once for an invoice.

| Kind | Owed | Once for |
| --- | --- | --- |
| `membership_renewal_soon` | a yearly membership, 7 days before it renews | each renewal |
| `card_expiring` | from the first of the month before the saved card's last, to a member with a payment to come | a card |
| `payment_date_changed` | the change is done | a change |
| `membership_price_changed` | Stripe has moved the member to the plan's new price; waits (`wait`) while a step is unsettled | a change |
| `herd_joined` | `is_herd` turned true (053 gave those already in it an ended row) | a membership |
| `refund_confirmation` | a part refund, Refund the rest, an add-on removed, an order's lines refunded | a refund |
| `store_credit_added` | staff added it by hand | a press |
| `order_ready` | `order.ready_to_collect` (below) | an order |
| `order_posted` | every line of a posted order ticked, and the last tick has stood 2 minutes | an order |
| `pass_expiring` / `pass_used_up` | 14 days before, with sessions left / the last session used and paid for | a pass's date / a pass |
| `gift_card_expiring` / `gift_card_extended` | 30 days before, with a balance / staff extended it or brought it back | a card's date / a press |
| `staff_daily_summary` | from 18:00 London's time, for the next day; a missed run still owes it until 09:00 | a day |
| `staff_alert` | a problem the staff app's lists already find, and (the one new check) Stripe's notices stopping | a problem, and once more a day later |
| `staff_new_booking` | a private hire or event booking, while `email_settings.new_booking_emails` is on | a booking |

Emails owed by a date wait for 09:00 in London. Each is asked again as it is sent: one no longer so ends with nothing sent.

**Where refunds are told of.** A cancel, a guest or an event's places taken off and a move each owe an email that says the money
already, so their refunds owe no `refund_confirmation`. Cash handed back owes none.

**A gift card's emails go to whoever holds it**: the person it was sent to, or else its buyer while their account is open. Their rows
name an order only when the holder is the buyer (`customer/closed-accounts.ts` finds a closed account's emails by its orders).

**Ready to collect** (`orders/ready-to-collect.ts`, `POST orders/:orderId/ready`): any active staff member, once for an order, no undo.
Its audit row is the record: the order detail's `collect` and the email both read it. **The club's setting** (`email/settings.ts`,
`GET` and `POST email-settings`): Manage pricing to change it; turned on again, it starts with the bookings made from then on. Both press
through the admin helpers, so `ADMIN_ACTIONS` gains `order.ready_to_collect` and `email_settings.set` (45 in all).

`email/compose-parts.ts` holds what the three composers share, moved out of `compose.ts`, which passes these kinds to them.

Tests: `email/due-emails.test.ts`, `email/club-emails.test.ts`, `email/payment-emails.test.ts`, `orders/ready-to-collect.test.ts`,
`testing/migration-053.test.ts`, `server/scheduled.test.ts`, and the staff app's side in `server/staff-app-helpers.test.ts`.

## Email follow-ups (W105; WQ317; no migration)

**A guest gets one reminder** (`email/reminders.ts`, `email/compose.ts`). One row for a place and its start (`guest_booking_reminder`), and
which email it is decided as it is sent: the waiver to sign while theirs is unsigned, or else the booking's. A guest who signs in between
gets the booking's; one who signs after it has gone gets nothing more. Nothing writes the kind `guest_waiver_reminder` any more (it stays in
the table's check); a row of it still waiting ends with nothing sent (`one_reminder`). So the waiver reminder is now behind
`booking_reminders` in ORDER_SWITCH, as every reminder is. W105b: the waiver reminder has its own subject, title and opening, then all
that a guest's booking reminder has: what to bring, the address, the calendar file and their "Don't send me reminders" link.

**"Today"**: a reminder sent on the day itself says so, by London's date as the email is made (subject, title and line).

**`booking_payment_needed` for a membership that ended** (`email/payment-emails.ts`, `queueBookingsOfEnded`; the row says
`toPay.because: 'ended'`, and the email says the membership has ended, or the day it ends when that is still to come). Once for each
flagging, from:

- Stripe's notice that the subscription ended, in the transaction that flags. Not when it ended for want of payment and is over:
  `membership_ended` lists those bookings itself. The webhook tells the database step so (`rpc`'s third argument, `unpaid`);
- the sweep of memberships with no subscription (`memberships/no-subscription.ts`), in the same transaction;
- a membership refunded in full, in R2 (`orders/refund-lines.ts`, `finishOrderClaimInTransaction`), from the bookings its claim says R1
  flagged: a refund Stripe refuses is undone and tells nobody;
- a Settle or Move given up after the membership ended while it was held (`orders/reader-flow.ts`, `membershipChangedMeanwhile`).

**A guest added at the desk** is owed the waiver invite a guest added online is (`email/change-emails.ts`, `queueDeskGuestInvite`; the same
key, one a place ever): in C1 when nothing is left for a card, in C2 once the saved card or the reader has paid, never for one undone. The
booker is sent nothing new. The 5-minute schedule sends it.

**The waiver reminder's own line** (W106) is a plain line, as the booking reminder's is: no label over it.

Tests: `email/reminders.test.ts`, `email/payment-emails.test.ts`, `memberships/no-subscription.test.ts`,
`orders/membership-refund.test.ts`, `bookings/website-flow.test.ts`, `bookings/add-guest.test.ts`, and the sweep's recordings.

## Klaviyo (W106; migration 054)

The club's marketing emails are Klaviyo's. Only the Worker talks to it (`server/klaviyo/client.ts`, plain fetch, the secret
`KLAVIYO_PRIVATE_KEY`); the site carries no Klaviyo script. `rules/klaviyo/run.ts` is the last part of the 5-minute schedule, in a
try of its own. Without the key, or without 054, nothing is sent, read or written, one line is logged (`klaviyo.not_set_up`), and
the footer's sign-up says it isn't open yet.

**Found by the schedule, not written by each press**, as W104's emails are: a tick is made in many places, and nothing that takes
money knows of Klaviyo. In order:

1. **An unsubscribe made in Klaviyo** (an email's link, or marked as spam) turns `customers.marketing_consent` off, with an audit row
   (`customer.marketing_consent`, `channel: 'klaviyo'`). Read by the run (`people.ts`): Klaviyo's webhooks come only with a dearer plan. One made
   before we last told Klaviyo they want news is no answer to that. A bounce changes nothing.
2. **Consent, birthday and address** (`people.ts`): each open customer beside `klaviyo_people`, what Klaviyo was last told. News on:
   the list, double opt-in. Off: no marketing at all. The birthday treat with a date of birth: `Birthday` and `Birthday treat` on the profile.
3. **What `klaviyo_outbox` owes** (`queue.ts`): footer sign-ups, closed accounts, orders, each row claimed first, tried again 5 minutes
   later, doubling. A sign-up or an order is given up after 7 days; a closed account's removal never is.
4. **A sign-up confirmed in Klaviyo** (W107, `people.ts`) turns `customers.marketing_consent` on in the open account with that address
   (any capitals), with an audit row (`customer.marketing_consent`, `channel: 'klaviyo'`, `how: 'confirmed'`). It reads who joined the club's
   list in the last 30 days, and counts only those Klaviyo says are subscribed by double opt-in and haven't left since: not somebody
   who is still to confirm, nor one staff added or imported. It never turns anything off, and never touches the birthday treat. A "no"
   since they confirmed stands: an audit row that says so, Klaviyo told no after it, or Klaviyo still to be told. Klaviyo isn't told it back.
5. **An account opened, or its address changed, long after that** (W108, `people.ts`): with its news off, Klaviyo is asked about that one
   address, once, by the run and never by the press, and it is ticked as in 4, with the same audit row and the same rule about a "no".
   A changed address is asked about as Klaviyo is told of the change (2); a new account last of all, with what is left of the run's 50,
   so an import holds nothing up. The account's `klaviyo_people` row is what says it was asked; a question Klaviyo didn't answer is
   asked again. Accounts from before 054 whose address hasn't changed since are never asked about.

**The footer's sign-up** (`newsletter.ts`, `POST /api/v1/shop/newsletter`): kept, then sent at once with 5 seconds to answer; Klaviyo away, the
run sends it. Five a London day for an address. Signing up changes no account's tick (anyone can type anyone's address);
confirming it does (4 and 5 above).

**A closed account** (`closed.ts`): the close writes every address down in its own transaction (`customer/close.ts`); the run
unsubscribes and suppresses each, then 15 minutes later asks Klaviyo to delete the profile, and clears the addresses.

**An order** (`orders.ts`): paid, placed since 054 and within 7 days, by a customer who wants news, asked again as it is sent: `Placed
Order`, `Ordered Product`, `Booked Session`, `Booked Event`. Not by a member of staff's address (any capitals, any `+tag`) or a made-up one
(`shared.ts`). No name, order number or guest's details. Each event has an id of its own, so sending an order again adds nothing.

Tests: `klaviyo/*.test.ts` (`klaviyo-postgres.test.ts`: two runs at once), `server/klaviyo/client.test.ts`, `customer/close.test.ts`,
`testing/migration-054.test.ts`, `server/scheduled.test.ts`, with `testing/fake-klaviyo.ts`. No test can reach the real Klaviyo.

## The import from Wix, and a membership waiting for a card (W110; migration 055)

**The import** is a tool, not a route: `scripts/import-wix/` (its README has how to run it, run it again and undo it). It writes as
the Worker's own role, in one transaction, and calls nobody. What the rules here must know of an imported row is on the row:
`customer_memberships.wix_order_id` and `credits_from`, `customer_session_passes.wix_order_id`, `bookings.wix_booking_id`,
`paid_elsewhere` ("Paid on Wix", what staff read) and `wix_overlap`. `import_rows` is the tool's own, read by nothing else.

**A paid booking from Wix has no order.** `price_paid` is what Wix took, when its file says, and £0 when it doesn't; a cancel gives
that back as store credit, never to a card. One not paid on Wix is `payment_needed` with no `payment_due_by`, so the lapse sweep
(W43) never cancels it: it waits for the desk.

**Waiting for a card** (`memberships/waiting-for-card.ts` has the whole rule; `waiting-sql.ts` is how the reads ask) is worked out,
never stored: a Wix order, no subscription, active or past due, no last day. It is used as any other until its renewal date.

| What happens | What is done |
|---|---|
| A card is saved by a press (the account's Add card, or the reader) before the renewal | One subscription, on trial until noon in London on the renewal date: nothing is taken before it |
| The same, after it | The month that was due is charged at once, and the day of the month is kept |
| No card by noon on the day, the Wix emails off | Nothing (W110b): it runs on as waiting for a card, with the payment showing as due |
| No card by noon on the day, the Wix emails on (or turned on since) | As a renewal that failed: past due, and its credit bookings after the paid days need paying for. No Stripe call. Its three days start here |
| Still none three days after that | It ends, its last day the one before the payment was due. Not while the Wix emails are off |
| The bank says no | The card stays saved; only another press tries again |
| Stripe refuses for another reason | Tried again each hour, and shown to staff |
| No clear answer | Reconcile sends the same request under the same key; after 23 hours it looks for the subscription first |

The record is audit rows (`membership.first_payment`), as `left.ts` keeps its steps. A card saved before the import, or at the
checkout, starts nothing: nobody has said this membership may be charged to it. `CARD_BEING_SET_UP_SQL` is always true or false,
never null, because it is asked with `NOT`.

**The emails** (`email/wix-emails.ts`, `compose-wix.ts`) are `wix_membership`, `wix_card_reminder` and `wix_pass`, written by the
5-minute schedule while `email_settings.wix_emails` is on. While it is off, every email about an imported membership or pass is held
where it is claimed (`WIX_HOLD_SQL`), not dropped. A new kind of email about a membership or a pass is held too, if its
`subject_id` is the membership or the pass.

**A gift card's code is compared by its key** (`lib/checkout/code-key.ts`, `GIFT_CARD_KEY_SQL`): capitals, with no spaces or dashes.
Wix's codes aren't in the club's format. A discount code is still compared as it is typed.

## The bookings members made on Wix with their membership (W136)

The import wrote them as paid bookings of £0. `scripts/wix-membership-bookings/` (its README has what it writes) puts them on the
member's credits, so a move, a cancel, Add Guest and Remove Guest treat them as any membership booking. Two things differ:

- **They name a credit month and no membership.** `redeemed_membership_id` is empty, so nothing that follows a membership's end
  (Payment needed, the lapse sweep) reaches a session paid for on Wix.
- **So a move finds the membership by the month** (`membershipOfCredit`, `bookings/move.ts`): it must be active and cover the new
  date (Q34), or the membership the member has now takes over (Q54). Once one is moved onto a newer membership, it names that one.

A booking whose member had no membership when the script ran has no prices on its places: the desk moves it for nothing, and the
website refuses (`places_unpriced`).

## What a session is called (W123; migration 058)

A session is called by its service type's name, and by its label when it has one: "Contrast Therapy - Women Only". The one place that
puts the two together is `sessions/session-name.ts` (`SESSION_NAME_SQL`): every read that shows or sends a session's name uses it, the
staff app's too, so no screen or email adds the label itself. `sessions/session-name.test.ts` fails if a file under `server/` reads a
service type's name any other way, but to sort by.

`sessions.label` is copied from `service_type_schedule_slots.label` by the nightly job. It is a name and nothing else: the price, the
band, credits, passes, capacity, the one-sauna rule, the type's picture and the import from Wix all go by the service type.

**Staff change it in the staff app (W147, WQ544;** `sessions/admin.ts`, "Labels"). A label is 1 to 40 characters with no space at
either end, or none, as 058's checks have it.

- **A weekly slot's** (Manage pricing) takes every session of the slot still to come with it: the same service type, weekday and time,
  not yet started by London's clock, booked or not. Sessions that have started keep theirs. The dialog shows the figures first, and
  lists any session labelled on its own, which the press replaces; the press is refused `changed_since` if they are no longer right.
  It holds every band's row, as a band-window save does, so the nightly job can't make a session with the old label meanwhile.
- **One session's** (any active staff member) is for that session only, until its slot's label is next changed.
- **A slot added** can take a label straight away. Like the slot, it reaches only the dates the nightly job makes from then on: a slot
  removed and added again leaves the sessions already on the calendar with the label they had.

## The order of add-ons (W124, WQ430; migration 059)

The client drags the add-ons into order in the Studio's Add-ons list. Each drag writes the document's `orderRank`, and the webhook
keeps it as `addons.sort_rank`. **Every list of add-ons is ordered by `catalog/addon-order.ts` (`ADDON_ORDER_SQL`)**, never by
category or by name: the booking panel's and the account's, the staff app's, the prep list, the club's morning email and its email
about a new private session. A rank is compared letter by letter (`COLLATE "C"`), as Sanity compares it, so the order never
depends on the database's language. An add-on with no rank comes last, by name.

Products are dragged the same way, for the shop's Featured order, but that order is read from Sanity by the website: no row keeps it.

## £0 plans: what is said of them (W142, W143)

A staff plan can take £0 a month and has no Sanity page. Nothing tells of a £0 payment, and the customer isn't offered what a staff
plan can't have:

- **An order refund that comes to £0 is refused as `nothing_to_refund`** (`orders/refund-lines.ts`), never `figures_changed`, which
  is only for figures that changed since staff were shown them. On an order that sold a membership the words say to end it with
  Cancel Membership. Nothing moves. W143b (Wayne): the refund figures block such a line with the same reason and words, so the
  staff dialog says why, but only when no other open line on the order has money to refund here (a £0 plan sold on its own).
  Beside paid lines nothing is blocked, and a £0 line ticked with them goes with them, as before.
- **The account read gives no `nextPayment` when the renewal takes £0** (`customer/account-memberships.ts`), so the Membership
  page has no "Next payment" row and the Dashboard no "Renews on" line. The Cancel membership popup leaves £0 payments out of its
  words (`lib/account/membership-cancel.ts`); the cancel still sends the quote's payments back as they came (R7).
- **"Your saved card is about to expire" goes only to a member whose next renewal takes money** (`PAYMENTS_TO_COME_SQL`,
  `email/due-emails.ts`; a renewal with no price kept still counts).
- **Change plan is offered only on a plan with a Sanity page** (`offers.changePlan`, `customer/account-memberships.ts`). Staff
  change a staff plan at the desk. W143b: the customer's own quote and press refuse it too (`plan_unavailable`,
  `hiddenPlanRefusal` in `memberships/plan-change.ts`), after the membership is found to be theirs; the desk's routes and
  the customer's undo are unchanged.
