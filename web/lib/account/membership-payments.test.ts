import { readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { DATE_CHANGE_ORDER_ID, JOINED_ORDER_ID, NO_PAYMENTS, PLAN_CHANGE_RECEIPT, RENEWAL_RECEIPT, SAMPLE_PAYMENTS, YEARLY_RECEIPT } from '@/components/account/sample-membership-payments'
import { membershipPaymentsOutputSchema, membershipReceiptOutputSchema, type MembershipReceiptOutput } from '@/contracts/membership-payments'

import { ACCOUNT_ASKS, ACCOUNT_READ_ADDRESS } from './api'
import { membershipReceiptView, paymentRows } from './membership-payments'
import { isReceiptPage, membershipReceiptAddress, sectionOf } from './sections'

// W94a (WQ255): what the Membership page's payments and a payment's receipt say (lib/account/membership-payments.ts),
// the two reads, and the receipt's address. Figma draws neither: the words are draft words for Wayne.

describe('W94a: the Membership page’s payments', () => {
  it('each payment: the plan and what it was for, the card and any refund under it, the day as Store credit’s History writes it, the figure, and its receipt', () => {
    expect(paymentRows(SAMPLE_PAYMENTS.payments).map(({ words, note, day, on, amount, receipt }) => [words, note, day, on, amount, receipt])).toEqual([
      ['Core - 4 Sessions - Plan change', 'Visa •••• 4242 - Refunded', '2026-11-20', '20/11/2026', '£14', { href: '/account/membership/receipts/TQVDRXF4-0034', orderId: null }],
      ['Core - 4 Sessions - Renewal', 'Visa •••• 4242', '2026-11-14', '14/11/2026', '£45', { href: '/account/membership/receipts/TQVDRXF4-0033', orderId: null }],
      ['Core - 4 Sessions - Payment date change', null, '2026-10-20', '20/10/2026', '£21.94', { href: `/checkout/confirmation/${DATE_CHANGE_ORDER_ID}/receipt`, orderId: DATE_CHANGE_ORDER_ID }],
      ['Core - 4 Sessions - Renewal', 'Apple Pay - Part refunded', '2026-10-12', '12/10/2026', '£45', { href: '/account/membership/receipts/TQVDRXF4-0032', orderId: null }],
      ['Core - 4 Sessions - First payment', 'Visa •••• 1234', '2026-09-12', '12/09/2026', '£45', { href: `/checkout/confirmation/${JOINED_ORDER_ID}/receipt`, orderId: JOINED_ORDER_ID }],
    ])
  })

  it('a payment of no other kind is a "Payment"; a card with no digits its brand; refunded with no card, the refund alone; every row its own key', () => {
    const [first] = SAMPLE_PAYMENTS.payments
    if (!first) throw new Error('no sample')
    const rows = paymentRows([
      { ...first, kind: 'other', card: { brand: 'amex', last4: null, wallet: null }, refund: 'none' },
      { ...first, card: null, refund: 'part' },
      { ...first, card: null, refund: 'none' },
    ])
    expect(rows.map((row) => [row.words, row.note])).toEqual([
      ['Core - 4 Sessions - Payment', 'Amex'],
      ['Core - 4 Sessions - Plan change', 'Part refunded'],
      ['Core - 4 Sessions - Plan change', null],
    ])
    expect(new Set(rows.map((row) => row.key)).size).toBe(3)
    expect(paymentRows(NO_PAYMENTS.payments)).toEqual([])
  })
})

describe('W94a: a membership payment’s receipt', () => {
  it('a monthly renewal: its number and day, who it was for, the plan with the month it paid for, "Monthly renewal", the total, the card', () => {
    expect(membershipReceiptView(RENEWAL_RECEIPT)).toEqual({
      reference: 'Receipt number: TQVDRXF4-0033',
      date: 'Date: 14 November 2026',
      firstName: 'Bob',
      email: 'bob@gmail.com',
      title: 'Core - 4 Sessions',
      meta: '12 November 2026 to 12 December 2026',
      row: { label: 'Monthly renewal', value: '£45' },
      total: { label: 'Total paid', value: '£45' },
      // W94b (WQ263): the Worker's figure, £45.00 / 6.
      vat: 'Includes VAT at 20%: £7.50',
      paidBy: 'Paid by Visa •••• 4242',
      refundNote: null,
    })
  })

  it('a plan change refunded since; a yearly renewal on Apple Pay, part refunded since (W94b: each with its VAT as at the payment, £14.00 / 6 and £540.00 / 6; WQ265: the VAT line always with its pence, “£90.00”, while the renewal’s own figures stay “£540”)', () => {
    expect(membershipReceiptView(PLAN_CHANGE_RECEIPT)).toMatchObject({ meta: '20 November 2026 to 12 December 2026', row: { label: 'Plan change', value: '£14' }, total: { value: '£14' }, vat: 'Includes VAT at 20%: £2.33', refundNote: 'This payment has since been refunded.' })
    expect(membershipReceiptView(YEARLY_RECEIPT)).toMatchObject({ title: 'All-Access', row: { label: 'Yearly renewal', value: '£540' }, vat: 'Includes VAT at 20%: £90.00', paidBy: 'Paid by Apple Pay', refundNote: 'Part of this payment has since been refunded.' })
  })

  it('a first payment Stripe took, with no card’s details and no period read; a renewal of a plan with no billing kept', () => {
    const plain: MembershipReceiptOutput = { ...RENEWAL_RECEIPT, kind: 'first', card: null, period: null }
    expect(membershipReceiptView(plain)).toMatchObject({ meta: null, row: { label: 'First payment' }, paidBy: 'Paid by card' })
    expect(membershipReceiptView({ ...RENEWAL_RECEIPT, billing: null }).row.label).toBe('Renewal')
    expect(membershipReceiptView({ ...RENEWAL_RECEIPT, kind: 'other' }).row.label).toBe('Payment')
  })
})

describe('W94a: the receipt’s page', () => {
  it('is the Membership section’s, at its number; drawn on its own (no menu) only at that address', () => {
    expect(membershipReceiptAddress('TQVDRXF4-0033')).toBe('/account/membership/receipts/TQVDRXF4-0033')
    expect(membershipReceiptAddress('a/b')).toBe('/account/membership/receipts/a%2Fb')
    expect(sectionOf('/account/membership/receipts/TQVDRXF4-0033')).toBe('membership')
    expect(['/account/membership/receipts/TQVDRXF4-0033', '/account/membership/receipts/X?y=1', '/account/membership/receipts/X#top'].map(isReceiptPage)).toEqual([true, true, true])
    expect(['/account/membership', '/account/membership/receipts', '/account/membership/receipts/', '/account/membership/receipts/X/y', '/account/orders/receipts/X', '/checkout/confirmation/x/receipt'].map(isReceiptPage)).toEqual([false, false, false, false, false, false])
  })

  it('is in the URL map', () => {
    const map = readFileSync(path.resolve(__dirname, '../../docs/url-map.md'), 'utf8')
    expect(map).toContain('| /account/membership/receipts/[number] | Membership receipt | Detail | 1 |')
  })
})

describe('W94a: the two reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }))

  it('ask this site with the login, never cached', async () => {
    expect([ACCOUNT_READ_ADDRESS.membershipPayments, ACCOUNT_READ_ADDRESS.membershipReceipt('a/b')]).toEqual(['/api/v1/customer/membership-payments', '/api/v1/customer/membership-payments/a%2Fb'])
    const asked = [
      [() => ACCOUNT_ASKS.membershipPayments('login-1'), SAMPLE_PAYMENTS, '/api/v1/customer/membership-payments'],
      [() => ACCOUNT_ASKS.membershipReceipt('login-1', 'TQVDRXF4-0033'), RENEWAL_RECEIPT, '/api/v1/customer/membership-payments/TQVDRXF4-0033'],
    ] as const
    for (const [read, answer, address] of asked) {
      const fetched = reply(200, { ok: true, data: answer })
      vi.stubGlobal('fetch', fetched)
      expect(await read()).toEqual({ kind: 'answer', answer })
      const [called, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
      expect([called, init.cache, init.headers]).toEqual([address, 'no-store', { authorization: 'Bearer login-1' }])
    }
  })

  it('read through their contracts (a Stripe id is a fault); not found in the Worker’s words; Stripe not read is a fault; signed out', async () => {
    const [first] = SAMPLE_PAYMENTS.payments
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { payments: [{ ...first, paymentIntent: 'pi_1' }] } }))
    expect(await ACCOUNT_ASKS.membershipPayments('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(200, { ok: true, data: { ...RENEWAL_RECEIPT, invoice: 'in_1' } }))
    expect(await ACCOUNT_ASKS.membershipReceipt('login-1', 'TQVDRXF4-0033')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'We couldn’t find that receipt.' } }))
    expect(await ACCOUNT_ASKS.membershipReceipt('login-1', 'someone-elses')).toEqual({ kind: 'not_found', message: 'We couldn’t find that receipt.' })
    vi.stubGlobal('fetch', reply(502, { ok: false, error: { code: 'PAYMENT_UNCONFIRMED', message: 'We couldn’t load your membership payments just now. Please try again in a few minutes.' } }))
    expect(await ACCOUNT_ASKS.membershipPayments('login-1')).toEqual({ kind: 'fault' })
    vi.stubGlobal('fetch', reply(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'x' } }))
    expect(await ACCOUNT_ASKS.membershipPayments('login-1')).toEqual({ kind: 'signed_out' })
  })

  it('the stories’ samples are answers the Worker could give, each through its own contract', () => {
    for (const answer of [SAMPLE_PAYMENTS, NO_PAYMENTS]) expect(membershipPaymentsOutputSchema.safeParse(answer).success).toBe(true)
    for (const answer of [RENEWAL_RECEIPT, PLAN_CHANGE_RECEIPT, YEARLY_RECEIPT]) expect(membershipReceiptOutputSchema.safeParse(answer).success).toBe(true)
  })
})
