import type { MembershipPaymentsOutput, MembershipReceiptOutput } from '@/contracts/membership-payments'

// W94a (WQ255): the stories' membership payments and receipts. Figma draws none: these are answers the Worker could give
// (lib/account/membership-payments.test.ts holds each to its contract), for Figma's member Bob on Core - 4 Sessions.

/** The orders that took a payment themselves: the membership's sale, and a payment date change. */
export const JOINED_ORDER_ID = '6f0c2b8e-94a0-4a10-8000-000000000001'
export const DATE_CHANGE_ORDER_ID = '6f0c2b8e-94a0-4a10-8000-000000000002'

const VISA = { brand: 'visa', last4: '4242', wallet: null }

/** Every kind, newest first: a plan change refunded since, a renewal a retry took, a payment date change, a renewal on Apple Pay part refunded since, and the first payment the order took. */
export const SAMPLE_PAYMENTS: MembershipPaymentsOutput = {
  payments: [
    { kind: 'plan_change', paidOn: '2026-11-20', name: 'Core - 4 Sessions', amount: '14.00', card: VISA, refund: 'full', receipt: { kind: 'membership', number: 'TQVDRXF4-0034' } },
    { kind: 'renewal', paidOn: '2026-11-14', name: 'Core - 4 Sessions', amount: '45.00', card: VISA, refund: 'none', receipt: { kind: 'membership', number: 'TQVDRXF4-0033' } },
    { kind: 'payment_date_change', paidOn: '2026-10-20', name: 'Core - 4 Sessions', amount: '21.94', card: null, refund: 'none', receipt: { kind: 'order', orderId: DATE_CHANGE_ORDER_ID } },
    { kind: 'renewal', paidOn: '2026-10-12', name: 'Core - 4 Sessions', amount: '45.00', card: { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' }, refund: 'part', receipt: { kind: 'membership', number: 'TQVDRXF4-0032' } },
    { kind: 'first', paidOn: '2026-09-12', name: 'Core - 4 Sessions', amount: '45.00', card: { brand: 'visa', last4: '1234', wallet: null }, refund: 'none', receipt: { kind: 'order', orderId: JOINED_ORDER_ID } },
  ],
}

/** No payments yet (a membership whose sale is still being paid), and the existing Membership stories' answer. */
export const NO_PAYMENTS: MembershipPaymentsOutput = { payments: [] }

/** The renewal Stripe's retry took on 14 November, for the month from 12 November. */
export const RENEWAL_RECEIPT: MembershipReceiptOutput = {
  number: 'TQVDRXF4-0033',
  kind: 'renewal',
  paidOn: '2026-11-14',
  name: 'Core - 4 Sessions',
  billing: 'monthly',
  period: { from: '2026-11-12', until: '2026-12-12' },
  amount: '45.00',
  card: VISA,
  refund: 'none',
  customer: { firstName: 'Bob', email: 'bob@gmail.com' },
  // W94b (WQ263): the Worker's VAT, £45.00 / 6.
  vatIncluded: '7.50',
}

/** The plan change on 20 November, refunded in full since: the rest of the month it paid for. */
export const PLAN_CHANGE_RECEIPT: MembershipReceiptOutput = {
  ...RENEWAL_RECEIPT,
  number: 'TQVDRXF4-0034',
  kind: 'plan_change',
  paidOn: '2026-11-20',
  period: { from: '2026-11-20', until: '2026-12-12' },
  amount: '14.00',
  refund: 'full',
  vatIncluded: '2.33',
}

/** A yearly renewal on Apple Pay, part refunded since. */
export const YEARLY_RECEIPT: MembershipReceiptOutput = {
  ...RENEWAL_RECEIPT,
  number: 'TQVDRXF4-0040',
  name: 'All-Access',
  billing: 'yearly',
  period: { from: '2026-11-12', until: '2027-11-12' },
  amount: '540.00',
  card: { brand: 'mastercard', last4: '4444', wallet: 'apple_pay' },
  refund: 'part',
  vatIncluded: '90.00',
}
