import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { finishesWithoutWaitingOn, holdingAfter, outcomeOf, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { fixtures, insert } from '@/server/rules/testing/database'
import { waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { sendWaiverEmailByHand } from '@/server/rules/waivers/staff-waiver-email'
import { saveCustomerPreferences } from './account-details'
import { sendGiftCardAgain } from './gift-card-email'
import { RESEND_LIMITS, sentLately } from './resend-limits'

// Brief W92e (the W92 account plan's lead call L-A10; risk R11; the customer edit rule): what the new rules' locks are
// for, on real Postgres 17.6, each press on its own connection (PGlite is one session and can't show one press waiting
// for another). Two presses at once on one place (or one card) take turns on that row, so the second counts the first's
// email and the limit holds; two Preferences saves at once take turns on the customer's row, so a consent turned on
// once is audited once. Each race is held until Postgres itself reports the second press as blocked by the first, so
// none can pass by timing, and each has a control: the same count (or read) without the lock doesn't wait, and can't
// see the first press's row, so without the lock the second press would have sent (or audited) again.

let pg: RealPostgres
let first: Db
let second: Db
let sauna = ''
let band = ''
let n = 0

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  sauna = await fixtures.serviceType(first, { name: 'Sauna' })
  band = await fixtures.band(first)
})
afterAll(() => pg.stop())

const ALEX = 'alex@example.com'
const isOutboxInsert = (sql: string) => sql.startsWith('INSERT INTO email_outbox')

/** A customer of its own, and their session booking on a day of its own in 2031: their own place, and Alex's, unsigned, with an email. */
async function sessionBooking(): Promise<{ customerId: string; alex: string }> {
  n += 1
  const day = new Date(Date.UTC(2031, 4, n)).toISOString().slice(0, 10)
  const customerId = await fixtures.customer(first)
  const session = await fixtures.session(first, { service_type_id: sauna, band_id: band, start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const id = await fixtures.booking(first, { session_id: session, customer_id: customerId, party_size: 2, status: 'confirmed', price_paid: '40.00', redemption_source: 'paid', start_time: `${day} 10:00:00+00`, end_time: `${day} 11:00:00+00` })
  const guest = (name: string, type: string, email: string | null, second: number) =>
    insert(first, 'booking_guests', { booking_id: id, guest_type: type, guest_name: name, guest_email: email, unit_price: '20.00', pay_by: 'paid', waiver_accepted: false, created_at: `2031-01-01 09:00:0${second}+00` })
  await guest('Sam Test', 'account_holder', null, 0)
  const alex = await guest('Alex Guest', 'additional_guest', ALEX, 1)
  return { customerId, alex }
}

/** A customer of its own with a paid order of a digital gift card to Alex, its email already sent twice today. */
async function giftCardSentTwice(): Promise<{ customerId: string; orderId: string; giftCardId: string }> {
  n += 1
  const customerId = await fixtures.customer(first)
  const orderId = await insert(first, 'orders', { customer_id: customerId, order_total: '60.00', payment_status: 'paid', payment_method: 'card', order_source: 'online' })
  const giftCardId = await insert(first, 'gift_cards', {
    code: `W92E-RACE-${n}`,
    type: 'monetary',
    origin: 'customer_purchase',
    original_value: '60.00',
    remaining_balance: '60.00',
    purchaser_id: customerId,
    recipient_email: ALEX,
    expiry_date: '2031-12-31',
  })
  await insert(first, 'order_line_items', { order_id: orderId, item_type: 'gift_card', gift_card_id: giftCardId, unit_price: '60.00', line_total: '60.00' })
  for (const key of [`gift_card:${giftCardId}`, `gift_card:${giftCardId}:earlier-press-0001`]) await insert(first, 'email_outbox', { key, kind: 'gift_card', order_id: orderId, subject_id: giftCardId, recipient: ALEX })
  return { customerId, orderId, giftCardId }
}

const customerPress = (customerId: string) => ({ channel: 'customer' as const, customerId, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() })
const outboxOf = async (subjectId: string) => (await first.query<{ key: string }>('SELECT key FROM email_outbox WHERE subject_id = $1 ORDER BY created_at, key', [subjectId])).map((row) => row.key)
const auditOf = async (entityId: string) => (await first.query<{ action: string }>('SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY at, ctid', [entityId])).map((row) => row.action)

describe("Resend waiver email: two presses at once on one guest (L-A10's 10 minutes)", () => {
  it("the second waits for the first on the guest's row, then counts the first's email and is refused: one email, one audit row", async () => {
    const booking = await sessionBooking()
    const held = holdingAfter(first, isOutboxInsert)
    const firstPress = customerPress(booking.customerId)
    const pressedFirst = outcomeOf(sendWaiverEmailByHand(held.db, { kind: 'guest', rowId: booking.alex }, firstPress))
    const holder = await held.holding
    const pressedSecond = outcomeOf(sendWaiverEmailByHand(second, { kind: 'guest', rowId: booking.alex }, customerPress(booking.customerId)))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['booking_guests'])
    held.release()
    expect(await pressedFirst).toMatchObject({ answered: { answer: { outcome: 'sent' } } })
    expect(await pressedSecond).toEqual({ refused: 'sent_recently' })
    expect(await outboxOf(booking.alex)).toEqual([`guest_waiver:${booking.alex}:${firstPress.pressKey}`])
    expect(await auditOf(booking.alex)).toEqual(['booking.guest_waiver_emailed'])
  })

  it("control: the limit's count without the guest's row held doesn't wait, and can't see the first press's email (so the second would have sent)", async () => {
    const booking = await sessionBooking()
    const held = holdingAfter(first, isOutboxInsert)
    const pressedFirst = outcomeOf(sendWaiverEmailByHand(held.db, { kind: 'guest', rowId: booking.alex }, customerPress(booking.customerId)))
    const holder = await held.holding
    const alone = await finishesWithoutWaitingOn(pg, holder, second.transaction((tx) => sentLately(tx, 'guest_waiver', booking.alex, 'another-press-key', RESEND_LIMITS.waiverEveryMinutes)))
    expect(alone).toEqual({ finished: { recent: 0, today: 0 } })
    held.release()
    expect(await pressedFirst).toMatchObject({ answered: { answer: { outcome: 'sent' } } })
  })
})

describe("Resend gift card: two presses at once on one card (L-A10's 3 a day)", () => {
  it("with two sent today, the second waits for the first on the card's row, then counts three and is refused: one more email, one audit row", async () => {
    const card = await giftCardSentTwice()
    const held = holdingAfter(first, isOutboxInsert)
    const firstPress = { customerId: card.customerId, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() }
    const pressedFirst = outcomeOf(sendGiftCardAgain(held.db, card, firstPress))
    const holder = await held.holding
    const pressedSecond = outcomeOf(sendGiftCardAgain(second, card, { customerId: card.customerId, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() }))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['gift_cards'])
    held.release()
    expect(await pressedFirst).toMatchObject({ answered: { answer: { status: 'sent' } } })
    expect(await pressedSecond).toEqual({ refused: 'daily_limit' })
    expect(await outboxOf(card.giftCardId)).toHaveLength(RESEND_LIMITS.giftCardPerDay)
    expect(await auditOf(card.giftCardId)).toEqual(['gift_card.emailed'])
  })

  it("control: the count without the card's row held doesn't wait, and sees two (so the second would have sent a fourth)", async () => {
    const card = await giftCardSentTwice()
    const held = holdingAfter(first, isOutboxInsert)
    const pressedFirst = outcomeOf(sendGiftCardAgain(held.db, card, { customerId: card.customerId, requestId: crypto.randomUUID(), pressKey: crypto.randomUUID() }))
    const holder = await held.holding
    const alone = await finishesWithoutWaitingOn(pg, holder, second.transaction((tx) => sentLately(tx, 'gift_card', card.giftCardId, 'another-press-key', 0)))
    expect(alone).toEqual({ finished: { recent: 0, today: 2 } })
    held.release()
    expect(await pressedFirst).toMatchObject({ answered: { answer: { status: 'sent' } } })
  })
})

describe("Preferences: two saves at once turning Email news on (the customer edit rule's lock)", () => {
  // Both pages showed Email news off (W92e2: `seen`), and each turns it on.
  const on = { emailNews: true, textMessages: false, bookingReminders: true, seen: { emailNews: false, textMessages: false, birthdayTreat: null, bookingReminders: true } }

  it("the second waits for the first on the customer's row, then finds it on already and writes nothing: one consent, one audit row", async () => {
    const customerId = await fixtures.customer(first, { marketing_consent: false })
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE customers SET marketing_consent'))
    const savedFirst = outcomeOf(saveCustomerPreferences(held.db, customerId, on, crypto.randomUUID()))
    const holder = await held.holding
    const savedSecond = outcomeOf(saveCustomerPreferences(second, customerId, on, crypto.randomUUID()))
    const waiter = await sessionBlockedBy(pg, holder)
    expect(await waitingOn(pg, waiter)).toEqual(['customers'])
    held.release()
    expect(await savedFirst).toMatchObject({ answered: { emailNews: true } })
    expect(await savedSecond).toMatchObject({ answered: { emailNews: true } })
    expect(await auditOf(customerId)).toEqual(['customer.marketing_consent'])
  })

  it("control: the customer's row read without the lock doesn't wait, and reads Email news off (so the second would have audited a second change)", async () => {
    const customerId = await fixtures.customer(first, { marketing_consent: false })
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE customers SET marketing_consent'))
    const savedFirst = outcomeOf(saveCustomerPreferences(held.db, customerId, on, crypto.randomUUID()))
    const holder = await held.holding
    const alone = await finishesWithoutWaitingOn(pg, holder, second.query<{ marketing_consent: boolean }>('SELECT marketing_consent FROM customers WHERE id = $1::uuid', [customerId]))
    expect(alone === 'waited' ? alone : alone.finished.map((row) => row.marketing_consent)).toEqual([false])
    held.release()
    expect(await savedFirst).toMatchObject({ answered: { emailNews: true } })
  })
})
