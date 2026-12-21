import { describe, expect, it } from 'vitest'
import { memberPlanChangePathOff } from '@/server/rules/memberships/membership-switch'
import { compareRecordings, LATER_ANSWER_FIELDS, LATER_COLUMNS, LATER_EVENT_ANSWER_FIELDS, LATER_LABEL_ROWS, LATER_MEMBERSHIP_FIELDS, LATER_NUMBERED_COLUMNS, type Recording, type Row, type TableChange } from './replay/compare'

// W86c2: the replay's two allowances for what W86c2 adds (migration 038's column, and an event's store credit refund
// naming its event booking), through compareRecordings itself. Each passes over only the one thing it names: anything
// else on the row, on another table, or in an answer, is still a difference. Here, not in replay/: that folder holds
// exactly the five files W65 kept (old-code-reach.test.ts).

const recording = (tables: Recording['tables'], results: unknown[] = []): Recording => ({ scenario: 'w86c2 allowances', results, stripeCalls: [], tables })
const added = (...rows: Row[]): TableChange => ({ added: rows, changed: [], removed: [], tied: 0 })
const changed = (...rows: Row[]): TableChange => ({ added: [], changed: rows, removed: [], tied: 0 })

describe("migration 038's column at the value it starts at (LATER_COLUMNS)", () => {
  it("names one column of one table, at £0; W89b (039): and a customer's text consent, at none; W90d4 (041): and an event's disclaimer switch, on; W92c2 (042): and the add-on credits' period and bonus, at none; W92d (043): and the saved card's expiry, at none, and booking reminders, on; W92o (047): and an account's close, at none; W110 (055): and what came from Wix, at none; W96 (056): and what a change of plan did to a credit period, at none; W123 (058): and a slot's and a session's label, at none", () => {
    expect(LATER_COLUMNS).toEqual({
      event_bookings: { refund_owed_amount: '0.00' },
      customers: {
        sms_consent_at: null,
        saved_card_exp_month: null,
        saved_card_exp_year: null,
        booking_reminders: true,
        closed_at: null,
        closed_email: null,
        closed_auth_user_id: null,
        anonymised_at: null,
      },
      events: { needs_disclaimer: true },
      customer_memberships: { addon_credits_period_id: null, wix_order_id: null, credits_from: null },
      customer_session_passes: { wix_order_id: null },
      bookings: { wix_booking_id: null, paid_elsewhere: null, wix_overlap: false },
      addon_order_lines: { addon_credits_period_id: null, bonus_credits_used: 0 },
      membership_credit_periods: { plan_allocated: null, plan_adjustment: null, addon_allocated: null, addon_adjustment: null },
      service_type_schedule_slots: { label: null },
      sessions: { label: null },
      addons: { sort_rank: null },
    })
  })

  it('W96 (056): a credit period the recording holds without a change of plan’s figures, at none: no difference; one a change of plan wrote to, a difference', () => {
    const period = { id: 'membership_credit_periods#1', credits_allocated: 4 }
    const none = { plan_allocated: null, plan_adjustment: null, addon_allocated: null, addon_adjustment: null }
    const before = recording({ membership_credit_periods: added(period) })
    expect(compareRecordings(before, recording({ membership_credit_periods: added({ ...period, ...none }) }))).toEqual([])
    for (const odd of [{ plan_allocated: 4 }, { plan_adjustment: 0 }, { addon_allocated: 1 }, { addon_adjustment: 1 }]) {
      expect(compareRecordings(before, recording({ membership_credit_periods: added({ ...period, ...none, ...odd }) })), JSON.stringify(odd)).toHaveLength(1)
    }
  })

  it('W110 (055): a booking, a pass and a membership the recording holds without where they came from, at none: no difference; one from Wix, a difference', () => {
    const before = recording({ bookings: added({ id: 'bookings#1' }), customer_session_passes: added({ id: 'customer_session_passes#1' }), customer_memberships: added({ id: 'customer_memberships#1' }) })
    const none = { wix_booking_id: null, paid_elsewhere: null, wix_overlap: false }
    const now = (booking: Row) => recording({ bookings: added({ id: 'bookings#1', ...booking }), customer_session_passes: added({ id: 'customer_session_passes#1', wix_order_id: null }), customer_memberships: added({ id: 'customer_memberships#1', wix_order_id: null, credits_from: null }) })
    expect(compareRecordings(before, now(none))).toEqual([])
    for (const odd of [{ wix_booking_id: 'w1' }, { paid_elsewhere: 'Wix' }, { wix_overlap: true }]) expect(compareRecordings(before, now({ ...none, ...odd })), JSON.stringify(odd)).toHaveLength(1)
  })

  it('W110: a membership staff are shown, waiting for no card: no difference; waiting for one, or another answer’s field, a difference', () => {
    const OFF = memberPlanChangePathOff('')?.message as string
    expect(LATER_MEMBERSHIP_FIELDS).toEqual({ waiting_for_card: null, plan_change_blocked: OFF })
    const row = { id: 'customer_memberships#1', is_herd: true, payment_date_change_blocked: null }
    const shown = (extra: Row = {}) => [recording({}, [[{ ...row, ...extra }]]), recording({}, [{ memberships: [{ ...row, ...extra }] }])] as const
    for (const i of [0, 1] as const) {
      expect(compareRecordings(shown()[i], shown({ waiting_for_card: null })[i])).toEqual([])
      expect(compareRecordings(shown()[i], shown({ waiting_for_card: { renewal: '2026-12-30' } })[i])).toHaveLength(1)
      // W96: Change plan, switched off as it was: no difference; offered, or refused for another reason, a difference.
      expect(compareRecordings(shown()[i], shown({ plan_change_blocked: OFF })[i])).toEqual([])
      for (const said of [null, 'A payment is failing on this membership']) expect(compareRecordings(shown()[i], shown({ plan_change_blocked: said })[i]), String(said)).toHaveLength(1)
    }
    expect(compareRecordings(recording({}, [[{ id: 'bookings#1' }]]), recording({}, [[{ id: 'bookings#1', waiting_for_card: null }]]))).toHaveLength(1)
    expect(compareRecordings(recording({}, [row]), recording({}, [{ ...row, waiting_for_card: null }]))).toHaveLength(1)
  })

  it('W92c2 (042): a credit line and a membership the recording holds without the new columns, at none: no difference; a period named or a bonus spent, a difference', () => {
    const line = { id: 'addon_order_lines#1', quantity: 1, redemption_source: 'membership_credit' }
    const before = recording({ addon_order_lines: added(line), customer_memberships: added({ id: 'customer_memberships#1' }) })
    const after = recording({
      addon_order_lines: added({ ...line, addon_credits_period_id: null, bonus_credits_used: 0 }),
      customer_memberships: added({ id: 'customer_memberships#1', addon_credits_period_id: null }),
    })
    expect(compareRecordings(before, after)).toEqual([])
    const spentBonus = recording({ addon_order_lines: added({ ...line, addon_credits_period_id: null, bonus_credits_used: 1 }), customer_memberships: added({ id: 'customer_memberships#1' }) })
    expect(compareRecordings(before, spentBonus)).toEqual([{ path: '.tables.addon_order_lines.added[0].bonus_credits_used', expected: undefined, actual: 1 }])
    const topped = recording({ addon_order_lines: added(line), customer_memberships: changed({ id: 'customer_memberships#1', addon_credits_period_id: [null, 'membership_credit_periods#2'] }) })
    expect(compareRecordings(recording({ addon_order_lines: added(line), customer_memberships: changed({ id: 'customer_memberships#1' }) }), topped)).toEqual([
      { path: '.tables.customer_memberships.changed[0].addon_credits_period_id', expected: undefined, actual: [null, 'membership_credit_periods#2'] },
    ])
    // The same name on another table is a difference.
    expect(compareRecordings(recording({ bookings: added({ id: 'bookings#1' }) }), recording({ bookings: added({ id: 'bookings#1', bonus_credits_used: 0 }) }))).toHaveLength(1)
  })

  it('W90d4 (041): an event the recording holds without its switch, now asking for the disclaimer: no difference; switched off, on a changed row or on another table, a difference', () => {
    const before = recording({ events: added({ id: 'events#1', name: 'Full Moon Sauna' }) })
    expect(compareRecordings(before, recording({ events: added({ id: 'events#1', name: 'Full Moon Sauna', needs_disclaimer: true }) }))).toEqual([])
    expect(compareRecordings(before, recording({ events: added({ id: 'events#1', name: 'Full Moon Sauna', needs_disclaimer: false }) }))).toEqual([
      { path: '.tables.events.added[0].needs_disclaimer', expected: undefined, actual: false },
    ])
    // A seed event whose switch a press turned off (a changed row's column is [before, after]).
    const sold = recording({ events: changed({ id: 'seed:event', places_booked: [0, 2] }) })
    expect(compareRecordings(sold, recording({ events: changed({ id: 'seed:event', places_booked: [0, 2], needs_disclaimer: [true, false] }) }))).toEqual([
      { path: '.tables.events.changed[0].needs_disclaimer', expected: undefined, actual: [true, false] },
    ])
    expect(compareRecordings(recording({ event_bookings: added({ id: 'event_bookings#1' }) }), recording({ event_bookings: added({ id: 'event_bookings#1', needs_disclaimer: true }) }))).toHaveLength(1)
  })

  it('W92d (043): a customer the recording holds without a card expiry or reminders, now with none and reminders on: no difference; a card saved with its expiry, or reminders off, a difference', () => {
    const before = recording({ customers: added({ id: 'customers#1', email: 'a@example.test' }) })
    const now = { id: 'customers#1', email: 'a@example.test', saved_card_exp_month: null, saved_card_exp_year: null, booking_reminders: true }
    expect(compareRecordings(before, recording({ customers: added(now) }))).toEqual([])
    expect(compareRecordings(before, recording({ customers: added({ ...now, booking_reminders: false }) }))).toEqual([
      { path: '.tables.customers.added[0].booking_reminders', expected: undefined, actual: false },
    ])
    // A seed customer a press saved a card to (a changed row's column is [before, after]): its expiry is a difference.
    const saved = recording({ customers: changed({ id: 'seed:customer', saved_payment_method_id: ['pm_seed', 'pm_reader_saved'] }) })
    expect(
      compareRecordings(saved, recording({ customers: changed({ id: 'seed:customer', saved_payment_method_id: ['pm_seed', 'pm_reader_saved'], saved_card_exp_month: [null, 12], saved_card_exp_year: [null, 2030] }) }))
    ).toEqual([
      { path: '.tables.customers.changed[0].saved_card_exp_month', expected: undefined, actual: [null, 12] },
      { path: '.tables.customers.changed[0].saved_card_exp_year', expected: undefined, actual: [null, 2030] },
    ])
  })

  it('W92o (047): a customer the recording holds without the close, whose account is open: no difference; one closed, or with an address kept aside, a difference', () => {
    const before = recording({ customers: added({ id: 'customers#1', email: 'a@example.test' }) })
    const open = { id: 'customers#1', email: 'a@example.test', closed_at: null, closed_email: null, closed_auth_user_id: null, anonymised_at: null }
    expect(compareRecordings(before, recording({ customers: added(open) }))).toEqual([])
    expect(compareRecordings(before, recording({ customers: added({ ...open, closed_at: '<set>', closed_email: 'a@example.test' }) }))).toEqual([
      { path: '.tables.customers.added[0].closed_at', expected: undefined, actual: '<set>' },
      { path: '.tables.customers.added[0].closed_email', expected: undefined, actual: 'a@example.test' },
    ])
    // A seed customer whose account a press closed (a changed row's column is [before, after]).
    const known = recording({ customers: changed({ id: 'seed:customer', phone: ['07700 900123', null] }) })
    expect(compareRecordings(known, recording({ customers: changed({ id: 'seed:customer', phone: ['07700 900123', null], closed_at: [null, '<set>'] }) }))).toEqual([
      { path: '.tables.customers.changed[0].closed_at', expected: undefined, actual: [null, '<set>'] },
    ])
  })

  it('W89b (039): a customer the recording holds without text consent, now with none: no difference; with a time, a difference', () => {
    const before = recording({ customers: added({ id: 'customers#1', email: 'a@example.test' }) })
    expect(compareRecordings(before, recording({ customers: added({ id: 'customers#1', email: 'a@example.test', sms_consent_at: null }) }))).toEqual([])
    const consented = recording({ customers: added({ id: 'customers#1', email: 'a@example.test', sms_consent_at: '2026-11-10T09:00:00.000Z' }) })
    expect(compareRecordings(before, consented)).toEqual([{ path: '.tables.customers.added[0].sms_consent_at', expected: undefined, actual: '2026-11-10T09:00:00.000Z' }])
  })

  it('an event booking a recording from before 038 holds without it, owing nothing of its own: no difference', () => {
    const before = recording({ event_bookings: added({ id: 'event_bookings#1', places_booked: 2 }) })
    const after = recording({ event_bookings: added({ id: 'event_bookings#1', places_booked: 2, refund_owed_amount: '0.00' }) })
    expect(compareRecordings(before, after)).toEqual([])
  })

  it('one left owing £20 is a difference', () => {
    const before = recording({ event_bookings: added({ id: 'event_bookings#1' }) })
    const after = recording({ event_bookings: added({ id: 'event_bookings#1', refund_owed_amount: '20.00' }) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.event_bookings.added[0].refund_owed_amount', expected: undefined, actual: '20.00' }])
  })

  it("a seed event booking whose figure a press changed is a difference (a changed row's column is [before, after])", () => {
    const before = recording({ event_bookings: changed({ id: 'seed:event_booking', places_booked: [2, 1] }) })
    const after = recording({ event_bookings: changed({ id: 'seed:event_booking', places_booked: [2, 1], refund_owed_amount: ['0.00', '20.00'] }) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.event_bookings.changed[0].refund_owed_amount', expected: undefined, actual: ['0.00', '20.00'] }])
  })

  it('the same name on another table is a difference', () => {
    const before = recording({ bookings: added({ id: 'bookings#1' }) })
    const after = recording({ bookings: added({ id: 'bookings#1', refund_owed_amount: '0.00' }) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.bookings.added[0].refund_owed_amount', expected: undefined, actual: '0.00' }])
  })

  it('a recording that holds the column (made after 038) is compared as any column: £20 recorded, £0 now, is a difference', () => {
    const before = recording({ event_bookings: added({ id: 'event_bookings#1', refund_owed_amount: '20.00' }) })
    const after = recording({ event_bookings: added({ id: 'event_bookings#1', refund_owed_amount: '0.00' }) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.event_bookings.added[0].refund_owed_amount', expected: '20.00', actual: '0.00' }])
  })

  it('in an answer it is a difference (table rows only)', () => {
    const before = recording({}, [{ eventBookingId: 'event_bookings#1' }])
    const after = recording({}, [{ eventBookingId: 'event_bookings#1', refund_owed_amount: '0.00' }])
    expect(compareRecordings(before, after)).toEqual([{ path: '.results[0].refund_owed_amount', expected: undefined, actual: '0.00' }])
  })
})

describe('an event store credit refund naming its event booking (eventRefundNowNamesItsBooking)', () => {
  const credit = (row: Row): Row => ({ id: 'store_credit_transactions#1', amount: '50.00', order_id: 'orders#1', booking_id: null, ...row })

  it('a refund row the recording holds with none, now naming an event booking the run wrote: no difference', () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: null })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: 'event_bookings#2' })) })
    expect(compareRecordings(before, after)).toEqual([])
  })

  it('on a row that is not a refund it is a difference', () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'redemption', event_booking_id: null })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'redemption', event_booking_id: 'event_bookings#1' })) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.store_credit_transactions.added[0].event_booking_id', expected: null, actual: 'event_bookings#1' }])
  })

  it('a row that is a refund in the recording only is a difference, on both columns', () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: null })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'redemption', event_booking_id: 'event_bookings#1' })) })
    expect(compareRecordings(before, after)).toEqual([
      { path: '.tables.store_credit_transactions.added[0].reason', expected: 'refund', actual: 'redemption' },
      { path: '.tables.store_credit_transactions.added[0].event_booking_id', expected: null, actual: 'event_bookings#1' },
    ])
  })

  it('another event booking than the one recorded is a difference', () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: 'event_bookings#1' })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: 'event_bookings#2' })) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.store_credit_transactions.added[0].event_booking_id', expected: 'event_bookings#1', actual: 'event_bookings#2' }])
  })

  it('none now, where the recording named one, is a difference', () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: 'event_bookings#1' })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: null })) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.store_credit_transactions.added[0].event_booking_id', expected: 'event_bookings#1', actual: null }])
  })

  it("a value that is not an event booking the run wrote (an id the labeller didn't know) is a difference", () => {
    const before = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: null })) })
    const after = recording({ store_credit_transactions: added(credit({ reason: 'refund', event_booking_id: '10000000-0000-4000-8000-0000000086e1' })) })
    expect(compareRecordings(before, after)).toEqual([
      { path: '.tables.store_credit_transactions.added[0].event_booking_id', expected: null, actual: '10000000-0000-4000-8000-0000000086e1' },
    ])
  })

  it("the same column on another table (an order line now naming an event booking) is a difference", () => {
    const before = recording({ order_line_items: added({ id: 'order_line_items#1', item_type: 'event', reason: 'refund', event_booking_id: null }) })
    const after = recording({ order_line_items: added({ id: 'order_line_items#1', item_type: 'event', reason: 'refund', event_booking_id: 'event_bookings#1' }) })
    expect(compareRecordings(before, after)).toEqual([{ path: '.tables.order_line_items.added[0].event_booking_id', expected: null, actual: 'event_bookings#1' }])
  })
})

describe("W89b (migration 039, WQ133): an order's number, which recordings made before 039 don't hold (LATER_NUMBERED_COLUMNS)", () => {
  const order = (row: Row): Row => ({ id: 'orders#1', order_total: '20.00', ...row })

  it('names one column of one table', () => {
    expect(LATER_NUMBERED_COLUMNS).toEqual({ orders: ['order_number'] })
  })

  it('an order added, the recording without its number, now numbered 10001 (as the driver gives it, text) or more: no difference', () => {
    const before = recording({ orders: added(order({})) })
    expect(compareRecordings(before, recording({ orders: added(order({ order_number: '10001' })) }))).toEqual([])
    expect(compareRecordings(before, recording({ orders: added(order({ order_number: 10437 })) }))).toEqual([])
  })

  it('a number below 10001, not a whole number, or none, is a difference', () => {
    const before = recording({ orders: added(order({})) })
    for (const odd of ['10000', '1.5', null, 'PAD-10001']) {
      expect(compareRecordings(before, recording({ orders: added(order({ order_number: odd })) }))).toEqual([{ path: '.tables.orders.added[0].order_number', expected: undefined, actual: odd }])
    }
  })

  it('on a changed order, another table or in an answer it is a difference; a recording that holds it is compared as any column', () => {
    expect(compareRecordings(recording({ orders: changed({ id: 'seed:order' }) }), recording({ orders: changed({ id: 'seed:order', order_number: ['10001', '10002'] }) }))).toHaveLength(1)
    expect(compareRecordings(recording({ bookings: added({ id: 'bookings#1' }) }), recording({ bookings: added({ id: 'bookings#1', order_number: '10001' }) }))).toHaveLength(1)
    expect(compareRecordings(recording({}, [{ orderId: 'orders#1' }]), recording({}, [{ orderId: 'orders#1', order_number: '10001' }]))).toHaveLength(1)
    expect(compareRecordings(recording({ orders: added(order({ order_number: '10001' })) }), recording({ orders: added(order({ order_number: '10002' })) }))).toEqual([
      { path: '.tables.orders.added[0].order_number', expected: '10001', actual: '10002' },
    ])
  })
})

describe("W89e (WQ133, brief item 4): the staff Orders list's rows gained the order's number (LATER_ANSWER_FIELDS)", () => {
  const row = (extra: Row = {}): Row => ({ id: 'orders#1', computed_status: 'complete', payment_status: 'paid', ...extra })
  const list = (...rows: Row[]): Recording => recording({}, [[...rows]])

  // W91a (brief item 2): and a promo code's uses, for the Promo Codes page, and a gift card's uses, for its history
  // (the second and third reads named here). W91b (brief item 1): and an event booking on the attendee list (the fourth).
  it('names one answer field, of four reads', () => {
    expect(LATER_ANSWER_FIELDS).toEqual({
      order_number:
        "the staff Orders list (orders.list), a promo code's uses (promo.redemptions), a gift card's uses (getGiftCardRedemptions) and an event booking on the attendee list (events.attendees, and a place cancel's booking)",
    })
  })

  it("a list row the recording holds without its number, now PAD-10001 or more: no difference", () => {
    expect(compareRecordings(list(row()), list(row({ order_number: 'PAD-10001' })))).toEqual([])
    expect(compareRecordings(list(row(), row({ id: 'orders#2' })), list(row({ order_number: 'PAD-10002' }), row({ id: 'orders#2', order_number: 'PAD-10437' })))).toEqual([])
  })

  it('anything else is a difference: a plain number, under 10001, not PAD-, another field, a row that is no order list\'s, an answer that is no list', () => {
    for (const odd of ['10001', 10001, 'PAD-10000', 'PAD-1.5', 'pad-10001', null]) {
      expect(compareRecordings(list(row()), list(row({ order_number: odd }))), String(odd)).toEqual([{ path: '.results[0][0].order_number', expected: undefined, actual: odd }])
    }
    expect(compareRecordings(list(row()), list(row({ orderNumber: 'PAD-10001' })))).toHaveLength(1)
    expect(compareRecordings(list({ id: 'orders#1' }), list({ id: 'orders#1', order_number: 'PAD-10001' }))).toHaveLength(1)
    expect(compareRecordings(recording({}, [row()]), recording({}, [row({ order_number: 'PAD-10001' })]))).toHaveLength(1)
    // A recording that holds it is compared as any field.
    expect(compareRecordings(list(row({ order_number: 'PAD-10001' })), list(row({ order_number: 'PAD-10002' })))).toEqual([
      { path: '.results[0][0].order_number', expected: 'PAD-10001', actual: 'PAD-10002' },
    ])
  })

  describe("W91a (brief item 2): a promo code's uses gained it too (w48-promo-codes-read.json)", () => {
    const use = (extra: Row = {}): Row => ({ id: 'promo_code_redemptions#1', order_id: 'orders#1', discount_amount: '2.00', order_created_at: '<time>', customer_first_name: 'Sam', ...extra })

    it('a use the recording holds without its number, now PAD-10001 or more: no difference', () => {
      expect(compareRecordings(list(use()), list(use({ order_number: 'PAD-10001' })))).toEqual([])
    })

    it("anything else is a difference: not PAD-, under 10001, a row missing one of the use's fields, another field", () => {
      for (const odd of ['10001', 'PAD-9999', null]) expect(compareRecordings(list(use()), list(use({ order_number: odd }))), String(odd)).toHaveLength(1)
      for (const missing of ['order_created_at', 'customer_first_name', 'discount_amount']) {
        const without: Row = Object.fromEntries(Object.entries(use()).filter(([name]) => name !== missing))
        expect(compareRecordings(list(without), list({ ...without, order_number: 'PAD-10001' })), missing).toHaveLength(1)
      }
      expect(compareRecordings(list(use()), list(use({ orderNumber: 'PAD-10001' })))).toHaveLength(1)
      expect(compareRecordings(list(use({ order_number: 'PAD-10001' })), list(use({ order_number: 'PAD-10002' })))).toHaveLength(1)
    })
  })

  describe("W91a (brief item 2): a gift card's uses gained it too (w36-gift-card-redemptions.json)", () => {
    // The recording's own use row, as w36-gift-card-redemptions.json holds it.
    const use = (extra: Row = {}): Row => ({
      id: 'gift_card_redemptions#1',
      gift_card_id: '10000000-0000-4000-8000-000000000009',
      order_id: 'orders#1',
      booking_id: null,
      event_booking_id: null,
      amount_used: '5.00',
      redeemed_at: '<time>',
      ...extra,
    })

    it('a use the recording holds without its number, now PAD-10001 or more: no difference', () => {
      expect(compareRecordings(list(use()), list(use({ order_number: 'PAD-10001' })))).toEqual([])
    })

    it("anything else is a difference: null (a use with no order), not PAD-, under 10001, a row missing one of the use's fields, another field", () => {
      for (const odd of [null, '10001', 'PAD-9999']) {
        expect(compareRecordings(list(use()), list(use({ order_number: odd }))), String(odd)).toEqual([{ path: '.results[0][0].order_number', expected: undefined, actual: odd }])
      }
      for (const missing of ['gift_card_id', 'amount_used', 'redeemed_at']) {
        const without: Row = Object.fromEntries(Object.entries(use()).filter(([name]) => name !== missing))
        expect(compareRecordings(list(without), list({ ...without, order_number: 'PAD-10001' })), missing).toHaveLength(1)
      }
      expect(compareRecordings(list(use()), list(use({ orderNumber: 'PAD-10001' })))).toHaveLength(1)
      expect(compareRecordings(list(use({ order_number: 'PAD-10001' })), list(use({ order_number: 'PAD-10002' })))).toHaveLength(1)
    })
  })

  describe('W91b (brief item 1): an event booking on the attendee list gained it too (w48-event-attendees-read.json, the w27 place cancels)', () => {
    // The recordings' own booking, as w27-event-cancel-one-place-to-card.json holds it (its attendees left empty here).
    const booking = (extra: Row = {}): Row => ({
      id: 'event_bookings#1',
      customer_id: 'seed:customer',
      customer_first_name: 'Sam',
      customer_last_name: 'Seed',
      customer_email: 'sam@example.com',
      customer_phone: null,
      status: 'confirmed',
      places: 2,
      price_paid: '30.00',
      ordered_at: '<time>',
      cancelled_at: null,
      cancel_reason: null,
      order_id: 'orders#1',
      refund_owed_amount: '0.00',
      attendees: [],
      ...extra,
    })
    const cancelled = (shown: Row): Recording => recording({}, [{ success: true }, { ok: true, booking: shown }])
    const listed = (...shown: Row[]): Recording => recording({}, [{ event: null, checkInWindow: 'open', bookings: shown }])

    it("a booking the recording holds without its number, now PAD-10001 or more, or null where neither side names an order: no difference", () => {
      expect(compareRecordings(cancelled(booking()), cancelled(booking({ order_number: 'PAD-10001' })))).toEqual([])
      expect(compareRecordings(listed(booking(), booking({ id: 'event_bookings#2' })), listed(booking({ order_number: 'PAD-10001' }), booking({ id: 'event_bookings#2', order_number: 'PAD-10437' })))).toEqual([])
      expect(compareRecordings(cancelled(booking({ order_id: null })), cancelled(booking({ order_id: null, order_number: null })))).toEqual([])
      // The place cancel's answer as its key's record keeps it (api_idempotency's response).
      const kept = (shown: Row): Recording => recording({ api_idempotency: added({ id: 'api_idempotency#1', response: { ok: true, data: { ok: true, booking: shown } } }) })
      expect(compareRecordings(kept(booking()), kept(booking({ order_number: 'PAD-10001' })))).toEqual([])
      expect(compareRecordings(kept(booking()), kept(booking({ order_number: 'PAD-9999' })))).toEqual([
        { path: '.tables.api_idempotency.added[0].response.data.booking.order_number', expected: undefined, actual: 'PAD-9999' },
      ])
      // Not on another table, nor deeper in a stored response.
      expect(compareRecordings(recording({ event_bookings: added(booking()) }), recording({ event_bookings: added(booking({ order_number: 'PAD-10001' })) }))).toHaveLength(1)
      const deeper = (shown: Row): Recording => recording({ api_idempotency: added({ id: 'api_idempotency#1', response: { data: { result: { booking: shown } } } }) })
      expect(compareRecordings(deeper(booking()), deeper(booking({ order_number: 'PAD-10001' })))).toHaveLength(1)
    })

    it("anything else is a difference: not PAD-, under 10001, null beside an order, a number with no order, a row missing one of the booking's fields, deeper in the answer, another field", () => {
      for (const odd of [null, '10001', 'PAD-9999', 10001]) {
        expect(compareRecordings(cancelled(booking()), cancelled(booking({ order_number: odd }))), String(odd)).toEqual([{ path: '.results[1].booking.order_number', expected: undefined, actual: odd }])
      }
      expect(compareRecordings(cancelled(booking({ order_id: null })), cancelled(booking({ order_id: null, order_number: 'PAD-10001' })))).toHaveLength(1)
      for (const missing of ['ordered_at', 'customer_phone', 'attendees']) {
        const without: Row = Object.fromEntries(Object.entries(booking()).filter(([name]) => name !== missing))
        expect(compareRecordings(cancelled(without), cancelled({ ...without, order_number: 'PAD-10001' })), missing).toHaveLength(1)
      }
      expect(compareRecordings(recording({}, [{ result: { booking: booking() } }]), recording({}, [{ result: { booking: booking({ order_number: 'PAD-10001' }) } }]))).toHaveLength(1)
      expect(compareRecordings(cancelled(booking()), cancelled(booking({ orderNumber: 'PAD-10001' })))).toHaveLength(1)
      // A recording that holds it is compared as any field.
      expect(compareRecordings(cancelled(booking({ order_number: 'PAD-10001' })), cancelled(booking({ order_number: 'PAD-10002' })))).toEqual([
        { path: '.results[1].booking.order_number', expected: 'PAD-10001', actual: 'PAD-10002' },
      ])
    })
  })
})

describe("W90d4 (WQ178, brief item 1): the event attendee list's event says whether it asks for the disclaimer (LATER_EVENT_ANSWER_FIELDS)", () => {
  const event = (extra: Row = {}): Row => ({ id: 'events#1', name: 'Full Moon Sauna', has_extra_waiver: true, refund_cutoff_at: null, ...extra })
  const answer = (shown: Row, more: Row = {}): Recording => recording({}, [{ success: true }, { event: shown, checkInWindow: 'open', bookings: [], ...more }])

  it('names one answer field, of two reads (W90d5: the events list too)', () => {
    expect(LATER_EVENT_ANSWER_FIELDS).toEqual({ needs_disclaimer: "the event attendee list's event (events.attendees) and each row of the events list (events.list)" })
  })

  it("the list's event the recording holds without it, now asking for the disclaimer: no difference", () => {
    expect(compareRecordings(answer(event()), answer(event({ needs_disclaimer: true })))).toEqual([])
  })

  it('anything else is a difference: switched off, not a yes or no, another field, an object that is not that event, beside the event, on a booking', () => {
    for (const odd of [false, 'true', null, 1]) {
      expect(compareRecordings(answer(event()), answer(event({ needs_disclaimer: odd }))), String(odd)).toEqual([{ path: '.results[1].event.needs_disclaimer', expected: undefined, actual: odd }])
    }
    expect(compareRecordings(answer(event()), answer(event({ needsDisclaimer: true })))).toHaveLength(1)
    // An `event` with no extra-waiver flag or refund cut-off is some other answer's (a place cancel's, an order's).
    expect(compareRecordings(answer({ id: 'events#1' }), answer({ id: 'events#1', needs_disclaimer: true }))).toHaveLength(1)
    expect(compareRecordings(answer(event()), answer(event(), { needs_disclaimer: true }))).toHaveLength(1)
    expect(compareRecordings(recording({}, [{ bookings: [event()] }]), recording({}, [{ bookings: [event({ needs_disclaimer: true })] }]))).toHaveLength(1)
    // A recording that holds it is compared as any field.
    expect(compareRecordings(answer(event({ needs_disclaimer: true })), answer(event({ needs_disclaimer: false })))).toEqual([
      { path: '.results[1].event.needs_disclaimer', expected: true, actual: false },
    ])
  })
})

describe('W147: a weekly slot and a calendar session say their label (LATER_LABEL_ROWS)', () => {
  const slot = (extra: Row = {}): Row => ({ id: 'service_type_schedule_slots#1', service_type_id: 'service_types#1', day_of_week: 2, start_time: '19:00:00', ...extra })
  const session = (extra: Row = {}): Row => ({ id: 'sessions#1', service_type_name: 'Sauna', confirmed_booking_count: 0, band_overridden: false, ...extra })
  /** The slot where it is answered (added; on the timetable) and kept (the press's key, the audit row, before and after); then the calendar's session. */
  const places: Array<[string, (extra?: Row) => Recording]> = [
    ['a slot added', (extra) => recording({}, [slot(extra)])],
    ['the timetable', (extra) => recording({}, [[{ id: 'service_types#1', schedule_slots: [slot(extra)] }]])],
    ["the press's kept answer", (extra) => recording({ api_idempotency: added({ key: 'k', response: { data: slot(extra) } }) })],
    ['its audit row, after', (extra) => recording({ audit_log: added({ id: 'audit_log#1', details: { before: null, after: slot(extra) } }) })],
    ['its audit row, before', (extra) => recording({ audit_log: added({ id: 'audit_log#1', details: { before: slot(extra), after: null } }) })],
    ['the calendar', (extra) => recording({}, [{ sessions: [session(extra)], madeUpTo: null }])],
  ]

  it('is for these two rows and no others', () => {
    expect(LATER_LABEL_ROWS).toEqual({ slot: ['service_type_id', 'day_of_week', 'start_time'], session: ['service_type_name', 'confirmed_booking_count', 'band_overridden'] })
  })

  it.each(places)('%s: at none, no difference; with a label, or a recording that holds one, a difference', (_where, at) => {
    expect(compareRecordings(at(), at({ label: null }))).toEqual([])
    expect(compareRecordings(at(), at({ label: 'Silent' }))).toHaveLength(1)
    expect(compareRecordings(at({ label: 'Silent' }), at({ label: null }))).toHaveLength(1)
  })

  it('any other row with a label it did not have is a difference, a session anywhere but the calendar too', () => {
    expect(compareRecordings(recording({}, [{ id: 'orders#1' }]), recording({}, [{ id: 'orders#1', label: null }]))).toHaveLength(1)
    expect(compareRecordings(recording({}, [session()]), recording({}, [session({ label: null })]))).toHaveLength(1)
    expect(compareRecordings(recording({}, [{ sessions: [{ id: 'sessions#1' }] }]), recording({}, [{ sessions: [{ id: 'sessions#1', label: null }] }]))).toHaveLength(1)
  })
})

describe('W90d5 (brief item 4): each row of the events list says it too (LATER_EVENT_ANSWER_FIELDS)', () => {
  const row = (extra: Row = {}): Row => ({ id: 'events#1', name: 'Full Moon Sauna', has_extra_waiver: false, refund_cutoff_at: null, places_booked: 0, ...extra })
  const list = (...rows: Row[]): Recording => recording({}, [[...rows]])

  it('a list row the recording holds without it, now asking for the disclaimer: no difference', () => {
    expect(compareRecordings(list(row()), list(row({ needs_disclaimer: true })))).toEqual([])
    expect(compareRecordings(list(row(), row({ id: 'events#2' })), list(row({ needs_disclaimer: true }), row({ id: 'events#2', needs_disclaimer: true })))).toEqual([])
  })

  it("anything else is a difference: switched off, not a yes or no, a row that is no events list's, an answer that is no list", () => {
    for (const odd of [false, 'true', null, 1]) {
      expect(compareRecordings(list(row()), list(row({ needs_disclaimer: odd }))), String(odd)).toEqual([{ path: '.results[0][0].needs_disclaimer', expected: undefined, actual: odd }])
    }
    // A list row with no places booked, or no extra-waiver flag, is some other list's (products, add-ons, orders).
    const noPlaces: Row = { id: 'events#1', name: 'Full Moon Sauna', has_extra_waiver: false, refund_cutoff_at: null }
    expect(compareRecordings(list(noPlaces), list({ ...noPlaces, needs_disclaimer: true }))).toHaveLength(1)
    expect(compareRecordings(list({ id: 'products#1', places_booked: 0 }), list({ id: 'products#1', places_booked: 0, needs_disclaimer: true }))).toHaveLength(1)
    expect(compareRecordings(recording({}, [row()]), recording({}, [row({ needs_disclaimer: true })]))).toHaveLength(1)
    // A recording that holds it is compared as any field.
    expect(compareRecordings(list(row({ needs_disclaimer: true })), list(row({ needs_disclaimer: false })))).toEqual([{ path: '.results[0][0].needs_disclaimer', expected: true, actual: false }])
  })
})
