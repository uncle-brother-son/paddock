// Brief W92e (the W92 account plan's lead call L-A2): the customer's own account changes on the website are off unless
// ORDER_SWITCH names `customer_details`: Personal info (POST details, POST address), Preferences (POST preferences) and
// the Resend buttons (a guest's waiver email, a gift card's). Off, each of those routes answers ACCOUNT_PATH_OFF in the
// customer's words from its gate, before its press key is claimed (route.ts, W89c2: nothing stored, the key unused, so
// the same press works once the kind is on) and before anything is read. The reads (GET details, GET preferences, the
// bookings and orders) never ask: the pages still show. As the other switches: an emergency stop, never a fallback.
//
// W92g (L-A2): the customer's own membership changes are off unless ORDER_SWITCH names `customer_memberships` and
// `membership_changes` (staff's kind for the same Stripe changes, W40): Cancel membership (its quote too) and Keep my
// membership. Off, each answers ACCOUNT_PATH_OFF from its gate in the same way, naming the kinds that are off; the
// Membership page and the Dashboard still read.
//
// W92h (L-A2): the customer's own card presses are off unless ORDER_SWITCH names `customer_cards` and `card_moves` (the
// desk's kind for the same rule, W42): Update card and Add card (the card-save's setup, and the save). Off, each answers
// ACCOUNT_PATH_OFF from its gate in the same way, naming the kinds that are off, with nothing asked of Stripe.
//
// W92i (L-A2): the customer's own payment of a failed renewal is off unless ORDER_SWITCH names `customer_payments` and
// `payment_retries` (the desk's kind for the same rule, W47r): the press, and its quote. Off, each answers
// ACCOUNT_PATH_OFF from its gate in the same way, naming the kinds that are off, with nothing read from Stripe and
// nothing taken. The card presses don't ask it: a card can still be saved while paying is switched off.
//
// W92j (L-A2; Q-A6): the customer's own Change email is off unless ORDER_SWITCH names `customer_email`: the check before
// a code is sent, the record given the sign-in's new address, and the mend of a record left behind its login at sign-in
// (L-A16). Off, the two routes answer ACCOUNT_PATH_OFF from their gates in the same way, with nothing read or written,
// and a sign-in leaves the record as it is (`customerEmailOn`, asked by the sign-in routes).
//
// W92k (L-A2): a customer's own change to a booking is off unless ORDER_SWITCH names `website_flows` and
// `booking_changes` (the desk's kind for the same changes). Asked twice by W92l to W92n: in each route's gate, as the
// others, and by the rule itself for every customer's press before anything is read (bookings/customer-change.ts), so a
// route that forgot its gate still takes nothing. Off, ACCOUNT_PATH_OFF in the customer's words, naming the kinds that are
// off. The finish of a payment already started never asks.
//
// W92o (L-A2; Q-A7, WQ244): closing an account (what it would do, the code, the close) and Download my data (its state, and
// the press) are off unless ORDER_SWITCH names `customer_close`, and nothing else (a close changes no membership: WQ253).
// Off, each answers ACCOUNT_PATH_OFF from its gate in the same way. The schedule finishes accounts already closed without
// asking.
//
// W96: a customer's own change of plan (its quote and undo too) is off unless ORDER_SWITCH names `customer_memberships` and
// `member_plan_changes` (the desk's kind for the same rule). Off, each answers ACCOUNT_PATH_OFF from its gate in the same way, and
// the Membership page offers no Change plan. A charge already held is still settled.
import 'server-only'
import type { ApiError } from '@/server/http/errors'
import { checkoutAllowed } from '@/server/http/rate-limit'
import { kindsOn } from '@/server/rules/orders/order-switch'
import { accountRefusal, ACCOUNT_WORDS } from './account-words'
import { BOOKING_PAYMENT_WORDS, bookingPaymentRefusal } from './booking-payment-words'
import { cardRefusal, CUSTOMER_CARD_WORDS } from './card-words'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from './close-words'
import { CUSTOMER_EMAIL_WORDS, emailRefusal } from './email-words'
import { CUSTOMER_MEMBERSHIP_WORDS } from './membership-words'
import { CUSTOMER_PAYMENT_WORDS, paymentRefusal } from './payment-words'
import { CUSTOMER_PLAN_CHANGE_WORDS, customerPlanChangeRefusal } from './plan-change-words'

/** ACCOUNT_PATH_OFF when `customer_details` is off, else null. */
export function customerDetailsPathOff(switchValue: string | undefined | null): ApiError | null {
  if (kindsOn(switchValue).has('customer_details')) return null
  return accountRefusal('ACCOUNT_PATH_OFF', 'switched_off', ACCOUNT_WORDS.switchedOff, { kinds: ['customer_details'] })
}

/** The routes' gate: throws the refusal when the kind is off. ORDER_SWITCH is read as the request runs (the other switches' way). */
export async function customerDetailsGate(): Promise<void> {
  const off = customerDetailsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W92g: the kinds the website's membership presses need: their own, and staff's for the same Stripe changes. */
export const CUSTOMER_MEMBERSHIP_KINDS = ['customer_memberships', 'membership_changes'] as const

/** ACCOUNT_PATH_OFF when either is off (`kinds`: the ones off, in that order), else null. */
export function customerMembershipsPathOff(switchValue: string | undefined | null): ApiError | null {
  const on = kindsOn(switchValue)
  const off = CUSTOMER_MEMBERSHIP_KINDS.filter((kind) => !on.has(kind))
  if (off.length === 0) return null
  return accountRefusal('ACCOUNT_PATH_OFF', 'switched_off', CUSTOMER_MEMBERSHIP_WORDS.switchedOff, { kinds: off })
}

/** W92g: the membership routes' gate (the quote's too), as `customerDetailsGate`. */
export async function customerMembershipsGate(): Promise<void> {
  const off = customerMembershipsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W96: the kinds a customer's own change of plan needs: their membership presses', and the desk's for the same rule. */
export const CUSTOMER_PLAN_CHANGE_KINDS = ['customer_memberships', 'member_plan_changes'] as const

/** ACCOUNT_PATH_OFF when either is off (`kinds`: the ones off, in that order), else null. */
export function customerPlanChangesPathOff(switchValue: string | undefined | null): ApiError | null {
  const on = kindsOn(switchValue)
  const off = CUSTOMER_PLAN_CHANGE_KINDS.filter((kind) => !on.has(kind))
  if (off.length === 0) return null
  return customerPlanChangeRefusal('ACCOUNT_PATH_OFF', 'switched_off', { message: CUSTOMER_PLAN_CHANGE_WORDS.switchedOff, kinds: off })
}

/** W96: the quote's gate, as `customerDetailsGate`. */
export async function customerPlanChangesGate(): Promise<void> {
  const off = customerPlanChangesPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W96: the press's and the undo's: the switch first, then the press counted. */
export async function customerPlanChangePressGate(request: Request): Promise<void> {
  await customerPlanChangesGate()
  if (!(await checkoutAllowed(request, 'plan_change'))) throw customerPlanChangeRefusal('RATE_LIMITED', 'too_many_tries', { message: CUSTOMER_PLAN_CHANGE_WORDS.tooManyTries })
}

/** W92h: the kinds the website's card presses need: their own, and the desk's for the same rule and card steps. */
export const CUSTOMER_CARD_KINDS = ['customer_cards', 'card_moves'] as const

/** ACCOUNT_PATH_OFF when either is off (`kinds`: the ones off, in that order), else null. */
export function customerCardsPathOff(switchValue: string | undefined | null): ApiError | null {
  const on = kindsOn(switchValue)
  const off = CUSTOMER_CARD_KINDS.filter((kind) => !on.has(kind))
  if (off.length === 0) return null
  return cardRefusal('ACCOUNT_PATH_OFF', 'switched_off', CUSTOMER_CARD_WORDS.switchedOff, { kinds: off })
}

/** W92h: the two card routes' switch check, as `customerDetailsGate`. W92i2: each route's gate asks it first, then counts its press (the route files). */
export async function customerCardsGate(): Promise<void> {
  const off = customerCardsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W92i: the kinds the website's payment of a failed renewal needs: its own, and the desk's for the same rule and record. */
export const CUSTOMER_PAYMENT_KINDS = ['customer_payments', 'payment_retries'] as const

/** ACCOUNT_PATH_OFF when either is off (`kinds`: the ones off, in that order), else null. */
export function customerPaymentsPathOff(switchValue: string | undefined | null): ApiError | null {
  const on = kindsOn(switchValue)
  const off = CUSTOMER_PAYMENT_KINDS.filter((kind) => !on.has(kind))
  if (off.length === 0) return null
  return paymentRefusal('ACCOUNT_PATH_OFF', 'switched_off', CUSTOMER_PAYMENT_WORDS.switchedOff, { kinds: off })
}

/** W92i: the switch check of the payment press and of its quote, as `customerDetailsGate`: the quote's whole gate. W92i2: the press's gate asks it first, then counts the press (its route file). */
export async function customerPaymentsGate(): Promise<void> {
  const off = customerPaymentsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W92j: ACCOUNT_PATH_OFF when `customer_email` is off, else null. */
export function customerEmailPathOff(switchValue: string | undefined | null): ApiError | null {
  if (kindsOn(switchValue).has('customer_email')) return null
  return emailRefusal('ACCOUNT_PATH_OFF', 'switched_off', CUSTOMER_EMAIL_WORDS.switchedOff, { kinds: ['customer_email'] })
}

/** W92j: the switch check of Change email's two routes, as `customerDetailsGate`: each route's gate asks it first, then counts its press (the route files). */
export async function customerEmailGate(): Promise<void> {
  const off = customerEmailPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W92j (L-A16): whether a sign-in may mend a record left behind its login. ORDER_SWITCH is read as the request runs. */
export const customerEmailOn = (): boolean => customerEmailPathOff(process.env.ORDER_SWITCH) === null

/** W92k: the kinds a customer's own booking change needs: the browser payment's, and the desk's for the same changes. */
export const WEBSITE_FLOW_KINDS = ['website_flows', 'booking_changes'] as const

/** ACCOUNT_PATH_OFF when either is off (`kinds`: the ones off, in that order), else null. No switch value counts as off. */
export function websiteFlowsPathOff(switchValue: string | undefined | null): ApiError | null {
  const on = kindsOn(switchValue)
  const off = WEBSITE_FLOW_KINDS.filter((kind) => !on.has(kind))
  if (off.length === 0) return null
  return bookingPaymentRefusal('ACCOUNT_PATH_OFF', 'switched_off', BOOKING_PAYMENT_WORDS.switchedOff, { kinds: off })
}

/** W92lmn: the switch check of a booking change's quote and of its press, as `customerDetailsGate`: the quote's whole gate. Each press's gate asks it first, then counts the press (customer/booking-changes.ts, `changePressGate`). */
export async function websiteFlowsGate(): Promise<void> {
  const off = websiteFlowsPathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}

/** W92o: ACCOUNT_PATH_OFF when `customer_close` is off, else null. */
export function accountClosePathOff(switchValue: string | undefined | null): ApiError | null {
  if (kindsOn(switchValue).has('customer_close')) return null
  return closeRefusal('ACCOUNT_PATH_OFF', 'switched_off', ACCOUNT_CLOSE_WORDS.switchedOff, { kinds: ['customer_close'] })
}

/** W92o: the switch check of Close my account's three routes and Download my data's two, as `customerDetailsGate`. Each press's gate asks it first, then counts the press (the route files). */
export async function accountCloseGate(): Promise<void> {
  const off = accountClosePathOff(process.env.ORDER_SWITCH)
  if (off) throw off
}
