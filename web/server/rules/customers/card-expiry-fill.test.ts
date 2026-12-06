import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fixtures, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { FakeStripe, fakeStripeErrors } from '@/server/stripe/fake'
import { CARD_EXPIRY_FILL_LIMIT, cardExpiryFillOn, fillCardExpiries } from './card-expiry-fill'

// Brief W92d (migration 043; the W92 account plan's lead call L-A15): the expiries of cards saved before 043, read from
// Stripe a few customers at a time by the scheduled run, behind its own switch kind `card_expiry_fill` (off by default).
// What must hold: off, nothing is read, asked or written; on, up to 5 customers a run, each read once from Stripe, and
// only the two expiry columns written, only while their saved card is still the one read and still has none; a card
// Stripe can't read, or that has no expiry, is left for a later run and never holds up the rest; no audit row.

let database: TestDatabase
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
})
afterAll(() => database.stop())

const db = () => database.db
const ON = 'card_expiry_fill'

type CardRow = { card: string | null; month: number | null; year: number | null }
const cardOf = async (customerId: string): Promise<CardRow | undefined> =>
  (await db().query<CardRow>('SELECT saved_payment_method_id AS card, saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1', [customerId]))[0]
/** The whole row as text, but for the two expiry columns and updated_at (the customers table's own trigger stamps it). */
const restOf = async (customerId: string) =>
  (await db().query<{ row: Record<string, unknown> }>("SELECT to_jsonb(c) - 'saved_card_exp_month' - 'saved_card_exp_year' - 'updated_at' AS row FROM customers c WHERE id = $1", [customerId]))[0]?.row
const auditRows = async () => Number((await db().query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log'))[0]?.n ?? 0)
const reads = (stripe: FakeStripe) => stripe.calls.map((call) => [call.method, (call.params as { id?: string }).id])

/** A customer with the saved card `card` and no expiry (as every card saved before 043). */
const savedBefore043 = (card: string) => fixtures.customer(db(), { saved_payment_method_id: card, saved_card_last4: '4242', saved_card_brand: 'visa' })

beforeEach(async () => {
  // Each test starts with no saved card left to fill: the ones an earlier test left are given theirs (W92e2: their last
  // four too).
  await db().query('UPDATE customers SET saved_card_exp_month = 1, saved_card_exp_year = 2030 WHERE saved_payment_method_id IS NOT NULL AND saved_card_exp_month IS NULL')
  await db().query("UPDATE customers SET saved_card_last4 = '4242' WHERE saved_payment_method_id IS NOT NULL AND NULLIF(btrim(saved_card_last4), '') IS NULL")
})

describe('the switch kind `card_expiry_fill`', () => {
  it('off (unset, empty, or every other kind named): nothing read, Stripe asked nothing, nothing written; the run says it did not run', async () => {
    const jo = await savedBefore043('pm_jo_before_043')
    const stripe = new FakeStripe()
    stripe.addCard('pm_jo_before_043', { last4: '4242', brand: 'visa', exp_month: 3, exp_year: 2027 })
    for (const value of [null, '', '  ', 'no_stripe,saved_card,reader,membership,lapse_sweep,card_moves,website_orders', 'card_expiry', 'card-expiry-fill']) {
      expect(cardExpiryFillOn(value), String(value)).toBe(false)
      expect(await fillCardExpiries(db(), stripe, { orderSwitch: value })).toEqual({ ran: false, items: [], left: 0 })
    }
    expect(stripe.calls).toEqual([])
    expect(await cardOf(jo)).toEqual({ card: 'pm_jo_before_043', month: null, year: null })
    // Named among others, in any case, it is on.
    expect(cardExpiryFillOn('no_stripe, Card_Expiry_Fill ,lapse_sweep')).toBe(true)
  })
})

describe('the fill (card_expiry_fill on)', () => {
  it("fills a saved card's expiry from one Stripe read; only the two expiry columns change (updated_at by the table's trigger); no audit row; then nothing is left", async () => {
    const jo = await savedBefore043('pm_jo_visa')
    const before = await restOf(jo)
    const audits = await auditRows()
    const stripe = new FakeStripe()
    stripe.addCard('pm_jo_visa', { last4: '4242', brand: 'visa', exp_month: 3, exp_year: 2027 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(run).toEqual({ ran: true, items: [{ customerId: jo, outcome: 'filled' }], left: 0 })
    expect(await cardOf(jo)).toEqual({ card: 'pm_jo_visa', month: 3, year: 2027 })
    expect(await restOf(jo)).toEqual(before)
    expect(await auditRows()).toBe(audits)
    // One read, and nothing sent.
    expect(reads(stripe)).toEqual([['paymentMethods.retrieve', 'pm_jo_visa']])
    // The next run finds nothing to fill, and asks Stripe nothing.
    expect(await fillCardExpiries(db(), stripe, { orderSwitch: ON })).toEqual({ ran: true, items: [], left: 0 })
    expect(stripe.calls).toHaveLength(1)
  })

  it('five customers a run at most; the rest are left for the next run, which fills them', async () => {
    const stripe = new FakeStripe()
    const ids: string[] = []
    for (let n = 1; n <= 7; n += 1) {
      ids.push(await savedBefore043(`pm_seven_${n}`))
      stripe.addCard(`pm_seven_${n}`, { last4: '4242', brand: 'visa', exp_month: n, exp_year: 2028 })
    }
    expect(CARD_EXPIRY_FILL_LIMIT).toBe(5)
    const first = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect([first.items.length, first.items.every((item) => item.outcome === 'filled'), first.left]).toEqual([5, true, 2])
    expect(stripe.calls).toHaveLength(5)
    const second = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect([second.items.length, second.items.every((item) => item.outcome === 'filled'), second.left]).toEqual([2, true, 0])
    // Each customer read once, with their own card's expiry.
    expect(new Set([...first.items, ...second.items].map((item) => item.customerId))).toEqual(new Set(ids))
    for (const [n, id] of ids.entries()) expect(await cardOf(id)).toEqual({ card: `pm_seven_${n + 1}`, month: n + 1, year: 2028 })
  })

  it("never reads a customer with no saved card, or one whose card already has its expiry (saved from 043 on), and never writes over it", async () => {
    const noCard = await fixtures.customer(db())
    // From 043 on a save writes the last four with the expiry (W92e2: a card with no last four is read for it).
    const saved = await fixtures.customer(db(), { saved_payment_method_id: 'pm_saved_after_043', saved_card_exp_month: 11, saved_card_exp_year: 2031, saved_card_last4: '4242', saved_card_brand: 'visa' })
    const stripe = new FakeStripe()
    stripe.addCard('pm_saved_after_043', { last4: '4242', brand: 'visa', exp_month: 1, exp_year: 2029 })
    expect(await fillCardExpiries(db(), stripe, { orderSwitch: ON })).toEqual({ ran: true, items: [], left: 0 })
    expect(stripe.calls).toEqual([])
    expect(await cardOf(noCard)).toEqual({ card: null, month: null, year: null })
    expect(await cardOf(saved)).toEqual({ card: 'pm_saved_after_043', month: 11, year: 2031 })
  })

  it("a card Stripe can't read, or one with no expiry (or one 043's CHECK wouldn't hold), writes nothing, is named, and never holds up the rest; it is read again by a later run", async () => {
    const gone = await savedBefore043('pm_gone_from_stripe')
    const none = await savedBefore043('pm_no_expiry')
    const odd = await savedBefore043('pm_two_digit_year')
    const good = await savedBefore043('pm_good')
    const stripe = new FakeStripe()
    // pm_gone_from_stripe: Stripe has no such payment method.
    stripe.addCard('pm_no_expiry', { last4: '4242', brand: 'visa' })
    stripe.addCard('pm_two_digit_year', { last4: '4242', brand: 'visa', exp_month: 3, exp_year: 27 })
    stripe.addCard('pm_good', { last4: '4242', brand: 'visa', exp_month: 12, exp_year: 2030 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    const byCustomer = new Map(run.items.map((item) => [item.customerId, item]))
    expect(byCustomer.get(gone)).toEqual({ customerId: gone, outcome: 'failed', error: expect.stringContaining("No such payment_method: 'pm_gone_from_stripe'") })
    expect(byCustomer.get(none)).toEqual({ customerId: none, outcome: 'no_expiry' })
    expect(byCustomer.get(odd)).toEqual({ customerId: odd, outcome: 'no_expiry' })
    expect(byCustomer.get(good)).toEqual({ customerId: good, outcome: 'filled' })
    expect(run.left).toBe(3)
    for (const id of [gone, none, odd]) expect((await cardOf(id))?.month, id).toBeNull()
    expect(await cardOf(good)).toEqual({ card: 'pm_good', month: 12, year: 2030 })
    // A later run reads the three again (Stripe may answer then), and only them.
    stripe.addCard('pm_gone_from_stripe', { last4: '4242', brand: 'visa', exp_month: 6, exp_year: 2029 })
    const again = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Set(again.items.map((item) => item.customerId))).toEqual(new Set([gone, none, odd]))
    expect(await cardOf(gone)).toEqual({ card: 'pm_gone_from_stripe', month: 6, year: 2029 })
    expect(again.left).toBe(2)
  })

  it('a Stripe fault (no answer) on one customer is named and the others are still filled', async () => {
    const first = await savedBefore043('pm_fault_a')
    const second = await savedBefore043('pm_fault_b')
    const stripe = new FakeStripe()
    stripe.addCard('pm_fault_a', { last4: '4242', brand: 'visa', exp_month: 2, exp_year: 2027 })
    stripe.addCard('pm_fault_b', { last4: '4242', brand: 'visa', exp_month: 2, exp_year: 2027 })
    stripe.failNext('paymentMethods.retrieve', { kind: 'error', error: fakeStripeErrors.server() })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(run.items.map((item) => item.outcome).sort()).toEqual(['failed', 'filled'])
    const filled = run.items.find((item) => item.outcome === 'filled')?.customerId as string
    const failed = run.items.find((item) => item.outcome === 'failed')?.customerId as string
    expect(new Set([filled, failed])).toEqual(new Set([first, second]))
    expect((await cardOf(filled))?.month).toBe(2)
    expect((await cardOf(failed))?.month).toBeNull()
    expect(run.left).toBe(1)
  })

  it('a card saved while the fill was reading Stripe is left as the save wrote it: another card, or the same card with its own expiry (`changed`)', async () => {
    const swapped = await savedBefore043('pm_old_card')
    const sameCard = await savedBefore043('pm_same_card')
    const stripe = new FakeStripe()
    stripe.addCard('pm_old_card', { last4: '4242', brand: 'visa', exp_month: 1, exp_year: 2027 })
    stripe.addCard('pm_same_card', { last4: '4242', brand: 'visa', exp_month: 1, exp_year: 2027 })
    // A save lands during each read: Replace card (a new card, no expiry from its tap), and the same card saved again with its expiry.
    const retrieve = stripe.paymentMethods.retrieve.bind(stripe.paymentMethods)
    stripe.paymentMethods.retrieve = (async (id: string) => {
      const answer = await retrieve(id)
      if (id === 'pm_old_card') await db().query("UPDATE customers SET saved_payment_method_id = 'pm_new_card', saved_card_exp_month = NULL, saved_card_exp_year = NULL WHERE id = $1", [swapped])
      if (id === 'pm_same_card') await db().query('UPDATE customers SET saved_card_exp_month = 9, saved_card_exp_year = 2032 WHERE id = $1', [sameCard])
      return answer
    }) as typeof stripe.paymentMethods.retrieve
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Map(run.items.map((item) => [item.customerId, item.outcome]))).toEqual(
      new Map([
        [swapped, 'changed'],
        [sameCard, 'changed'],
      ])
    )
    // The old card's expiry is never put on the new card; the save's own expiry is kept.
    expect(await cardOf(swapped)).toEqual({ card: 'pm_new_card', month: null, year: null })
    expect(await cardOf(sameCard)).toEqual({ card: 'pm_same_card', month: 9, year: 2032 })
    // The new card is due now, and a later run reads that one.
    expect(run.left).toBe(1)
  })

  it('no card is read once the fill has taken its time budget; the ones not reached are still due', async () => {
    const ids = [await savedBefore043('pm_budget_1'), await savedBefore043('pm_budget_2'), await savedBefore043('pm_budget_3')]
    const stripe = new FakeStripe()
    for (const n of [1, 2, 3]) stripe.addCard(`pm_budget_${n}`, { last4: '4242', brand: 'visa', exp_month: n, exp_year: 2027 })
    // Each read takes 10 s on this clock; the budget is 15 s: two are read, the third isn't started.
    let clock = 0
    const retrieve = stripe.paymentMethods.retrieve.bind(stripe.paymentMethods)
    stripe.paymentMethods.retrieve = (async (id: string) => ((clock += 10_000), retrieve(id))) as typeof stripe.paymentMethods.retrieve
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON, budgetMs: 15_000, now: () => clock })
    expect(run.items).toHaveLength(2)
    expect(run.left).toBe(1)
    expect(stripe.calls).toHaveLength(2)
    const notReached = ids.filter((id) => !run.items.some((item) => item.customerId === id))
    expect(notReached).toHaveLength(1)
    expect((await cardOf(notReached[0] as string))?.month).toBeNull()
  })

  it('reads its switch only from what the run hands it (never process.env), and asks Stripe only to read a payment method', () => {
    const source = readFileSync(path.join(__dirname, 'card-expiry-fill.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/process\.env/)
    expect(code.match(/stripe\.[a-zA-Z.]+/g)).toEqual(['stripe.paymentMethods.retrieve'])
    // Its one write: the two expiry columns where the row has none, guarded by the card read; WQ204: the last four and
    // brand beside them, each only where the row has none; W92e2: still lacking the expiry, or a last four Stripe gave.
    expect(code.match(/UPDATE customers SET [^\n]+/g)).toEqual([
      'UPDATE customers SET saved_card_exp_month = CASE WHEN saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL THEN $3::integer ELSE saved_card_exp_month END,',
    ])
    expect(code).toContain('saved_card_exp_year = CASE WHEN saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL THEN $4::integer ELSE saved_card_exp_year END,')
    expect(code).toContain("saved_card_last4 = CASE WHEN NULLIF(btrim(saved_card_last4), '') IS NULL AND $5::text IS NOT NULL THEN $5::text ELSE saved_card_last4 END,")
    expect(code).toContain("saved_card_brand = CASE WHEN NULLIF(btrim(saved_card_brand), '') IS NULL AND $6::text IS NOT NULL THEN $6::text ELSE saved_card_brand END")
    expect(code).toContain('WHERE id = $1::uuid AND saved_payment_method_id = $2::text')
    expect(code).toContain("AND ((saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL) OR (NULLIF(btrim(saved_card_last4), '') IS NULL AND $5::text IS NOT NULL))")
    expect(code).not.toMatch(/INSERT INTO|DELETE FROM|audit/i)
  })
})

describe('WQ204: the last four and brand from the same read (W92d follow-up)', () => {
  type Shown = { last4: string | null; brand: string | null; month: number | null }
  const shownOf = async (customerId: string): Promise<Shown | undefined> =>
    (await db().query<Shown>('SELECT saved_card_last4 AS last4, saved_card_brand AS brand, saved_card_exp_month AS month FROM customers WHERE id = $1', [customerId]))[0]

  it('a saved card with no last four or brand (none, or blank) is given both from the one Stripe read, with its expiry; no other Stripe call; no audit row', async () => {
    const none = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_none' })
    const blank = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_blank', saved_card_last4: '', saved_card_brand: '  ' })
    // Each row as text, but for the four columns the fill may write and updated_at (the customers table's own trigger).
    const others = async (id: string) =>
      (await db().query<{ row: Record<string, unknown> }>("SELECT to_jsonb(c) - 'saved_card_exp_month' - 'saved_card_exp_year' - 'updated_at' - 'saved_card_last4' - 'saved_card_brand' AS row FROM customers c WHERE id = $1", [id]))[0]?.row
    const before = { none: await others(none), blank: await others(blank) }
    const audits = await auditRows()
    const stripe = new FakeStripe()
    stripe.addCard('pm_wq204_none', { last4: '4444', brand: 'mastercard', exp_month: 5, exp_year: 2029 })
    stripe.addCard('pm_wq204_blank', { last4: '0005', brand: 'amex', exp_month: 6, exp_year: 2030 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Map(run.items.map((item) => [item.customerId, item.outcome]))).toEqual(
      new Map([
        [none, 'filled'],
        [blank, 'filled'],
      ])
    )
    expect(await shownOf(none)).toEqual({ last4: '4444', brand: 'mastercard', month: 5 })
    expect(await shownOf(blank)).toEqual({ last4: '0005', brand: 'amex', month: 6 })
    // One read each, and nothing else asked of Stripe.
    expect(reads(stripe).sort()).toEqual([
      ['paymentMethods.retrieve', 'pm_wq204_blank'],
      ['paymentMethods.retrieve', 'pm_wq204_none'],
    ])
    expect(await auditRows()).toBe(audits)
    // Nothing else on either row changed.
    expect(await others(none)).toEqual(before.none)
    expect(await others(blank)).toEqual(before.blank)
  })

  it('never over a last four or brand the row holds, even when Stripe says another; one held and one missing: only the missing one is written', async () => {
    const both = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_both', saved_card_last4: '4242', saved_card_brand: 'visa' })
    const lastOnly = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_last_only', saved_card_last4: '1111' })
    const brandOnly = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_brand_only', saved_card_brand: 'visa' })
    const stripe = new FakeStripe()
    for (const id of ['pm_wq204_both', 'pm_wq204_last_only', 'pm_wq204_brand_only']) stripe.addCard(id, { last4: '9999', brand: 'discover', exp_month: 7, exp_year: 2031 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(run.items.every((item) => item.outcome === 'filled')).toBe(true)
    expect(await shownOf(both)).toEqual({ last4: '4242', brand: 'visa', month: 7 })
    expect(await shownOf(lastOnly)).toEqual({ last4: '1111', brand: 'discover', month: 7 })
    expect(await shownOf(brandOnly)).toEqual({ last4: '9999', brand: 'visa', month: 7 })
    expect(stripe.calls).toHaveLength(3)
  })

  it('a card with no expiry writes nothing, its missing last four and brand included; a card Stripe gives no last four or brand leaves them as they were', async () => {
    const noExpiry = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_no_expiry' })
    const nothingGiven = await fixtures.customer(db(), { saved_payment_method_id: 'pm_wq204_nothing_given' })
    const stripe = new FakeStripe()
    stripe.addCard('pm_wq204_no_expiry', { last4: '4444', brand: 'mastercard' })
    stripe.addCard('pm_wq204_nothing_given', { last4: ' ', brand: '', exp_month: 8, exp_year: 2032 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Map(run.items.map((item) => [item.customerId, item.outcome]))).toEqual(
      new Map([
        [noExpiry, 'no_expiry'],
        [nothingGiven, 'filled'],
      ])
    )
    expect(await shownOf(noExpiry)).toEqual({ last4: null, brand: null, month: null })
    expect(await shownOf(nothingGiven)).toEqual({ last4: null, brand: null, month: 8 })
  })
})

describe("W92e2 (the W92e report's 8.4): a card with its expiry but no last four", () => {
  type Shown = { last4: string | null; brand: string | null; month: number | null; year: number | null }
  const shownOf = async (customerId: string): Promise<Shown | undefined> =>
    (await db().query<Shown>('SELECT saved_card_last4 AS last4, saved_card_brand AS brand, saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1', [customerId]))[0]

  it('is picked too, and given its last four and brand from the one read (where none, null or blank), its own expiry kept even when Stripe says another; no audit row; then nothing is left', async () => {
    const none = await fixtures.customer(db(), { saved_payment_method_id: 'pm_w92e2_none', saved_card_exp_month: 4, saved_card_exp_year: 2028 })
    const blank = await fixtures.customer(db(), { saved_payment_method_id: 'pm_w92e2_blank', saved_card_exp_month: 5, saved_card_exp_year: 2029, saved_card_last4: ' ', saved_card_brand: 'amex' })
    const audits = await auditRows()
    const stripe = new FakeStripe()
    stripe.addCard('pm_w92e2_none', { last4: '4444', brand: 'mastercard', exp_month: 12, exp_year: 2035 })
    stripe.addCard('pm_w92e2_blank', { last4: '0005', brand: 'visa', exp_month: 12, exp_year: 2035 })
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Map(run.items.map((item) => [item.customerId, item.outcome]))).toEqual(
      new Map([
        [none, 'filled'],
        [blank, 'filled'],
      ])
    )
    expect(run.left).toBe(0)
    expect(await shownOf(none)).toEqual({ last4: '4444', brand: 'mastercard', month: 4, year: 2028 })
    expect(await shownOf(blank)).toEqual({ last4: '0005', brand: 'amex', month: 5, year: 2029 })
    expect(reads(stripe).sort()).toEqual([
      ['paymentMethods.retrieve', 'pm_w92e2_blank'],
      ['paymentMethods.retrieve', 'pm_w92e2_none'],
    ])
    expect(await auditRows()).toBe(audits)
    expect(await fillCardExpiries(db(), stripe, { orderSwitch: ON })).toEqual({ ran: true, items: [], left: 0 })
  })

  it('Stripe giving no last four for it writes nothing (`no_last_four`, whatever expiry Stripe gives), and it is read again by a later run; a last four given meanwhile is kept (`changed`)', async () => {
    const quiet = await fixtures.customer(db(), { saved_payment_method_id: 'pm_w92e2_quiet', saved_card_exp_month: 6, saved_card_exp_year: 2030 })
    const raced = await fixtures.customer(db(), { saved_payment_method_id: 'pm_w92e2_raced', saved_card_exp_month: 7, saved_card_exp_year: 2031 })
    const stripe = new FakeStripe()
    stripe.addCard('pm_w92e2_quiet', { last4: '', brand: 'visa' })
    stripe.addCard('pm_w92e2_raced', { last4: '1234', brand: 'visa', exp_month: 7, exp_year: 2031 })
    // A save of the same card lands during its read, with its own last four.
    const retrieve = stripe.paymentMethods.retrieve.bind(stripe.paymentMethods)
    stripe.paymentMethods.retrieve = (async (id: string) => {
      const answer = await retrieve(id)
      if (id === 'pm_w92e2_raced') await db().query("UPDATE customers SET saved_card_last4 = '9876' WHERE id = $1", [raced])
      return answer
    }) as typeof stripe.paymentMethods.retrieve
    const run = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(new Map(run.items.map((item) => [item.customerId, item.outcome]))).toEqual(
      new Map([
        [quiet, 'no_last_four'],
        [raced, 'changed'],
      ])
    )
    expect(await shownOf(quiet)).toEqual({ last4: null, brand: null, month: 6, year: 2030 })
    expect(await shownOf(raced)).toEqual({ last4: '9876', brand: null, month: 7, year: 2031 })
    expect(run.left).toBe(1)
    const again = await fillCardExpiries(db(), stripe, { orderSwitch: ON })
    expect(again.items).toEqual([{ customerId: quiet, outcome: 'no_last_four' }])
  })
})
