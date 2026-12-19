// Brief W92lmn (the W92 account plan's W92l to W92n; WQ195, WQ240, WQ241; L-A3 to L-A5, L-A19, R7, R9): the signed-in
// customer's own changes to a booking they have, as the website's routes call them: add-ons, a guest, a move, and paying for
// one that is Payment needed. The rules are the desk's own on the customer channel (bookings/add-guest.ts, move.ts and
// settle.ts, with bookings/customer-change.ts's checks): whose booking, when it can be changed, the prices, the claims, the
// payment's record. This file only turns what the website
// sends into what a rule takes, shapes the answers, and puts every refusal into the customer's words (change-words.ts):
//  - an add-on is named by its Sanity id (the website holds no database ids);
//  - which of their add-on credits are used is the Worker's choice, the checkout's own (orders/price-basket.ts,
//    `chooseAddonCredits`): nobody sends a membership. A press sends how many it was shown, and any other number now is
//    refused, so a credit is never spent, or a price never charged, that they didn't see;
//  - a move sends back what it was shown to give: the store credit for a cheaper session, and what becomes of the session
//    credit their place was booked with;
//  - how it is paid (change-pay.ts), the figures always with it, so a change that now costs something else is refused.
//
// A quote is refused exactly as its press would be, so the page never offers to pay for a change that can't be made.
import 'server-only'
import type {
  BookingAddOnChoice,
  BookingAddonLine,
  BookingAddOnsInput,
  BookingAddOnsQuote,
  BookingAddOnsQuoteInput,
  BookingChangeOutput,
  BookingGuestInput,
  BookingGuestQuote,
  BookingGuestQuoteInput,
  BookingMoveInput,
  BookingMoveQuote,
  BookingMoveQuoteInput,
  BookingSettleInput,
  BookingSettleQuote,
  BookingSettleQuoteInput,
  CheckoutFieldReason,
  CustomerContext,
} from '@/contracts'
import { bookingPaymentRefusalReasonSchema } from '@/contracts'
import type { Db, Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { checkoutAllowed, type CheckoutCount } from '@/server/http/rate-limit'
import { addGuestToBooking, quoteAddGuestForCustomer, type AddGuestOptions } from '@/server/rules/bookings/add-guest'
import { moveBooking, quoteMoveForCustomer } from '@/server/rules/bookings/move'
import { quoteSettleForCustomer, settleBooking } from '@/server/rules/bookings/settle'
import type { WebsiteAnswer } from '@/server/rules/bookings/website-flow'
import { ownAddonMembershipSql } from '@/server/rules/credits/addon-credits'
import { EMAIL, type CodeLimiter } from '@/server/rules/orders/checkout-quote'
import { fieldWords } from '@/server/rules/orders/checkout-words'
import type { BasketOwnAddonMembershipFacts } from '@/server/rules/orders/load-basket'
import { chooseAddonCredits } from '@/server/rules/orders/price-basket'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import type { StripeClient } from '@/server/stripe/client'
import { websiteFlowsGate } from './account-switch'
import { forCustomer } from './cancels'
import { amountOf, changePaySent, changeRefusal, quoteChangePay, type ChangePaySent } from './change-pay'
import { ADD_ONS_REFUSAL_WORDS, CUSTOMER_CHANGE_WORDS, GUEST_REFUSAL_WORDS, MOVE_REFUSAL_WORDS, SETTLE_REFUSAL_WORDS } from './change-words'

/** What a press's route hands over beside its input. The customer is the token's. */
export interface ChangePress {
  customer: CustomerContext
  requestId: string
  startedAt: number
  /** ORDER_SWITCH as the request runs: the rule asks it again (customer-change.ts). */
  switchValue: string | undefined
  /** The count a wrong gift card code goes on (server/http/rate-limit.ts). */
  limiter: CodeLimiter | null
  stripe: () => StripeClient
}

/** A change's answer, and the keys of the emails it wrote when nothing was left for a card: its route sends them once it has committed. */
export interface CustomerChangeDone {
  answer: BookingChangeOutput
  emails: string[]
}

/**
 * A change press's gate, run before its key is claimed: the switch, then the press counted under its own name. Past ten
 * in a minute, RATE_LIMITED with nothing read, held or asked of Stripe, and the key unused.
 */
export const changePressGate =
  (what: CheckoutCount) =>
  async (request: Request): Promise<void> => {
    await websiteFlowsGate()
    if (!(await checkoutAllowed(request, what))) throw changeRefusal('RATE_LIMITED', 'too_many_tries', CUSTOMER_CHANGE_WORDS.tooManyTries)
  }

type Words = Readonly<Record<string, string>>

/** Refusals already in the customer's words, with what the page reads of them (booking-payment-words.ts). */
const PAYMENT_REASONS: ReadonlySet<string> = new Set(bookingPaymentRefusalReasonSchema.options)

/** A change's refusal as the customer is told it: the payment's own as they are, any other in `words`. */
function changeToldAs(err: unknown, words: Words): unknown {
  if (!(err instanceof ApiError)) return err
  const reason = (err.details as { reason?: string } | undefined)?.reason
  return reason !== undefined && PAYMENT_REASONS.has(reason) ? err : forCustomer(err, words, undefined, CUSTOMER_CHANGE_WORDS.fallback)
}

async function told<T>(words: Words, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    throw changeToldAs(err, words)
  }
}

/** What every press answers: the payment for the browser to confirm, or none, the change being made. */
function doneOf(bookingId: string, done: WebsiteAnswer): CustomerChangeDone {
  const payment = done.websitePayment
  return {
    answer: {
      bookingId,
      payment: payment
        ? { pendingId: payment.pendingId, paymentIntentId: payment.paymentIntentId, clientSecret: payment.clientSecret, amount: payment.amount.toFixed(2), savedCard: payment.savedCard }
        : null,
    },
    emails: done.emails ?? [],
  }
}

/** What every rule is told of a customer's press: who they are, and how their card's part is paid. */
const ruleOptions = (press: ChangePress, pay: ChangePaySent): Omit<AddGuestOptions, 'canManagePricing'> => ({
  actor: { type: 'customer', id: press.customer.customerId },
  requestId: press.requestId,
  switchValue: press.switchValue,
  startedAt: press.startedAt,
  stripe: press.stripe,
  ...(pay.payWith ? { payWith: pay.payWith } : {}),
})

// ---------------------------------------------------------------------------------------------------------------------
// Add-ons (W92l)

/**
 * The add-ons chosen, and what decides their credits: whether the booking is the customer's and they attend it, and
 * their own Herd membership. `$1`: the booking; `$2`: the customer; `$3`: the Sanity ids.
 */
const CHOSEN_SQL = `
SELECT (SELECT COALESCE(jsonb_agg(jsonb_build_object('sanity', a.sanity_addon_id, 'id', a.id, 'name', a.name)), '[]'::jsonb)
          FROM addons a WHERE a.sanity_addon_id = ANY($3::text[])) AS add_ons,
       EXISTS (SELECT 1 FROM bookings b WHERE b.id = $1::uuid AND b.customer_id = $2::uuid) AS theirs,
       EXISTS (SELECT 1 FROM booking_guests bg WHERE bg.booking_id = $1::uuid AND bg.guest_type = 'account_holder') AS attends,
       ${ownAddonMembershipSql({ customer: '$2::uuid', today: "(now() AT TIME ZONE 'Europe/London')::date" })} AS own`

interface ChosenRow {
  add_ons: Array<{ sanity: string; id: string; name: string }>
  theirs: boolean
  attends: boolean
  own: BasketOwnAddonMembershipFacts | null
}

interface ChosenAddOns {
  /** As the rule takes them, each with how it is paid, in the order chosen. */
  lines: BookingAddonLine[]
  names: string[]
  /** The add-on credits they use together. */
  credits: number
}

/** The add-ons as the rule takes them, or why they can't be: the rule's own refusals, for `told` to word. */
async function chosenAddOns(db: Queryable, bookingId: string, customerId: string, choices: readonly BookingAddOnChoice[]): Promise<ChosenAddOns> {
  const [row] = await db.query<ChosenRow>(CHOSEN_SQL, [bookingId, customerId, [...new Set(choices.map((choice) => choice.addOn))]])
  if (!row?.theirs) throw changeRefusal('NOT_FOUND', 'booking_not_found', CUSTOMER_CHANGE_WORDS.bookingNotFound)
  const named = choices.map((choice) => {
    const addOn = row.add_ons.find((found) => found.sanity === choice.addOn)
    if (!addOn) throw changeRefusal('VALIDATION', 'addon_unavailable', CUSTOMER_CHANGE_WORDS.addOnUnavailable)
    return { ...addOn, quantity: choice.quantity }
  })
  // The checkout's own choice (WQ112, WQ201, W92c2a): their Herd credits for a whole line or none of it, in the order
  // chosen, and only for a booking they attend.
  const [lines = []] = chooseAddonCredits(
    [{ addons: named.map((addOn) => ({ addonId: addOn.id, quantity: addOn.quantity, redemptionSource: 'auto' as const })), accountHolderAttending: row.attends }],
    row.own,
    true,
    null
  )
  return {
    lines: lines.map((line) => ({ addonId: line.addonId, quantity: line.quantity, redemptionSource: line.redemptionSource, membershipId: line.membershipId ?? null })),
    names: named.map((addOn) => addOn.name),
    credits: lines.reduce((sum, line) => (line.redemptionSource === 'membership_credit' ? sum + line.quantity : sum), 0),
  }
}

/** POST /api/v1/customer/bookings/:bookingId/addons/quote. */
export async function quoteCustomerAddOns(db: Db, bookingId: string, input: BookingAddOnsQuoteInput, customer: CustomerContext, limiter: CodeLimiter | null): Promise<BookingAddOnsQuote> {
  return told(ADD_ONS_REFUSAL_WORDS, async () => {
    const chosen = await chosenAddOns(db, bookingId, customer.customerId, input.addOns)
    const quote = await quoteAddGuestForCustomer(db, bookingId, customer.customerId, { addons: chosen.lines })
    return {
      bookingId,
      addOns: input.addOns.map((choice, i) => {
        const line = quote.addons[i]
        if (!line) throw new Error(`Add-on ${i + 1} of the quote has no price.`)
        return {
          addOn: choice.addOn,
          name: chosen.names[i] ?? '',
          quantity: line.quantity,
          price: line.onCredits ? '0.00' : (line.unitPrice * line.quantity).toFixed(2),
          credits: line.onCredits ? line.quantity : 0,
        }
      }),
      credits: chosen.credits,
      pay: await quoteChangePay(db, customer.customerId, quote.amountDue, input.pay, limiter),
    }
  })
}

/** POST /api/v1/customer/bookings/:bookingId/addons. */
export async function addCustomerAddOns(db: Db, bookingId: string, input: BookingAddOnsInput, press: ChangePress): Promise<CustomerChangeDone> {
  const pay = await changePaySent(db, input.pay, press.limiter)
  return told(ADD_ONS_REFUSAL_WORDS, async () => {
    const chosen = await chosenAddOns(db, bookingId, press.customer.customerId, input.addOns)
    if (chosen.credits !== input.credits) {
      // A booking that can't be changed at all says that first: a payment waiting on it may be what holds their credits.
      await quoteAddGuestForCustomer(db, bookingId, press.customer.customerId, { addons: chosen.lines })
      throw changeRefusal('CONFLICT', 'credits_changed', CUSTOMER_CHANGE_WORDS.addOnCreditsChanged)
    }
    return doneOf(bookingId, await addGuestToBooking(db, bookingId, { addons: chosen.lines, payment: pay.payment, figures: pay.figures }, { ...ruleOptions(press, pay), canManagePricing: false }))
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// A guest (WQ195)

/** A guest's price is the same whoever they are: the quote is asked before their details are typed. */
const ANY_GUEST = { guestName: 'Guest' }

/** POST /api/v1/customer/bookings/:bookingId/guests/quote. */
export async function quoteCustomerGuest(db: Db, bookingId: string, input: BookingGuestQuoteInput, customer: CustomerContext, limiter: CodeLimiter | null): Promise<BookingGuestQuote> {
  return told(GUEST_REFUSAL_WORDS, async () => {
    const { amountDue } = await quoteAddGuestForCustomer(db, bookingId, customer.customerId, ANY_GUEST)
    return { bookingId, price: amountDue.toFixed(2), pay: await quoteChangePay(db, customer.customerId, amountDue, input.pay, limiter) }
  })
}

/** The guest's details as the checkout asks them (orders/checkout-quote.ts, `checkoutFields`), each refused by its own field in its own words. */
function guestDetails(input: BookingGuestInput): { name: string; email: string } {
  const asked = (field: 'name' | 'email' | 'over18', reason: CheckoutFieldReason) => changeRefusal('VALIDATION', reason, fieldWords(reason, field), field)
  const name = input.name.trim()
  const email = input.email.trim()
  if (name === '') throw asked('name', 'required')
  if (email === '') throw asked('email', 'required')
  if (!EMAIL.test(email)) throw asked('email', 'invalid')
  if (!input.over18) throw asked('over18', 'not_confirmed')
  return { name, email }
}

/** POST /api/v1/customer/bookings/:bookingId/guests. */
export async function addCustomerGuest(db: Db, bookingId: string, input: BookingGuestInput, press: ChangePress): Promise<CustomerChangeDone> {
  const guest = guestDetails(input)
  const pay = await changePaySent(db, input.pay, press.limiter)
  return told(GUEST_REFUSAL_WORDS, async () =>
    doneOf(
      bookingId,
      await addGuestToBooking(
        db,
        bookingId,
        { guestName: guest.name, guestEmail: guest.email, guestsOver18Confirmed: true, payment: pay.payment, figures: pay.figures },
        { ...ruleOptions(press, pay), canManagePricing: false }
      )
    )
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// A move (W92m)

/** The session chosen, as the booking panel names it. `$1`: the session. */
const MOVE_TO_SQL = `SELECT ${SESSION_NAME_SQL} AS name, sb.name AS band, ${londonIso('s.start_time')} AS starts_at, (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes
  FROM sessions s JOIN service_types st ON st.id = s.service_type_id LEFT JOIN session_bands sb ON sb.id = s.band_id WHERE s.id = $1::uuid`

/** POST /api/v1/customer/bookings/:bookingId/move/quote. */
export async function quoteCustomerMove(db: Db, bookingId: string, input: BookingMoveQuoteInput, customer: CustomerContext, limiter: CodeLimiter | null): Promise<BookingMoveQuote> {
  return told(MOVE_REFUSAL_WORDS, async () => {
    const { amountDue, credit } = await quoteMoveForCustomer(db, bookingId, customer.customerId, input.session)
    const [to] = await db.query<{ name: string; band: string | null; starts_at: string; minutes: number }>(MOVE_TO_SQL, [input.session])
    if (!to) throw new Error(`The session ${input.session} of a move's quote is gone.`)
    return {
      bookingId,
      to: { session: input.session, startsAt: to.starts_at, minutes: to.minutes, name: to.name, band: to.band },
      storeCreditBack: Math.max(0, -amountDue).toFixed(2),
      credit,
      pay: await quoteChangePay(db, customer.customerId, Math.max(0, amountDue), input.pay, limiter),
    }
  })
}

/**
 * POST /api/v1/customer/bookings/:bookingId/move. What it was shown to give back goes to the rule as an amount due below
 * zero, as the desk's dialog sends one: the same figure, checked the same way.
 */
export async function moveCustomerBooking(db: Db, bookingId: string, input: BookingMoveInput, press: ChangePress): Promise<CustomerChangeDone> {
  const back = amountOf(input.storeCreditBack)
  const due = amountOf(input.pay.confirmed.amountDue)
  // A move is paid for or gives something back, never both, so a press that says both was never shown.
  if (back === null || (back > 0 && due !== 0)) throw changeRefusal('CONFLICT', 'amount_changed', CUSTOMER_CHANGE_WORDS.amountChanged)
  const pay = await changePaySent(db, input.pay, press.limiter)
  return told(MOVE_REFUSAL_WORDS, async () =>
    doneOf(
      bookingId,
      await moveBooking(
        db,
        bookingId,
        { newSessionId: input.session, confirmed: true, payment: pay.payment, figures: { amountDue: pay.figures.amountDue - back, toCollect: pay.figures.toCollect } },
        { ...ruleOptions(press, pay), canIssueRefunds: false, creditShown: input.credit }
      )
    )
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Paying for a Payment needed booking (W92n)

/** POST /api/v1/customer/bookings/:bookingId/settle/quote. */
export async function quoteCustomerSettle(db: Db, bookingId: string, input: BookingSettleQuoteInput, customer: CustomerContext, limiter: CodeLimiter | null): Promise<BookingSettleQuote> {
  return told(SETTLE_REFUSAL_WORDS, async () => {
    const { amountDue } = await quoteSettleForCustomer(db, bookingId, customer.customerId)
    return { bookingId, price: amountDue.toFixed(2), pay: await quoteChangePay(db, customer.customerId, amountDue, input.pay, limiter) }
  })
}

/** POST /api/v1/customer/bookings/:bookingId/settle. */
export async function settleCustomerBooking(db: Db, bookingId: string, input: BookingSettleInput, press: ChangePress): Promise<CustomerChangeDone> {
  const pay = await changePaySent(db, input.pay, press.limiter)
  return told(SETTLE_REFUSAL_WORDS, async () => doneOf(bookingId, await settleBooking(db, bookingId, { payment: pay.payment, figures: pay.figures }, ruleOptions(press, pay))))
}
