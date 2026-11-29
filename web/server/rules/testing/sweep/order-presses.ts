import type { ApiFailure, BasketQuoteOutput, OrderRefusalDetails, PlaceOrderInput, PlaceOrderOutput } from '@/contracts'
import { POST as cancelRoute } from '@/app/api/v1/staff/orders/[orderId]/cancel/route'
import { POST as finaliseRoute } from '@/app/api/v1/staff/orders/[orderId]/finalise/route'
import { POST as ordersRoute } from '@/app/api/v1/staff/orders/route'
import { POST as quoteRoute } from '@/app/api/v1/staff/quotes/basket/route'
import type { Db, Queryable } from '@/server/db'
import { addonPriceFor, variantPriceFor, type CatalogPrices, type VariantPrices } from '@/server/rules/orders/catalog-price'
import type { FakeStripe } from '@/server/stripe/fake'
import { replayStripe, stripeCallsTakeASecond } from '../replay/stripe-binding'
import { holdSwitch, pressSwitch } from './booking-presses'
import { REPLAY_USER, type ReplaySide } from './run'

/**
 * The new side of W06's replay: createOrder's params go to POST /api/v1/staff/orders, and its answer
 * comes back in createOrder's shape, as the staff app's wrapper will give it to the screen at W14. A
 * test file using this mocks @/server/db/connection to the replay database and sets STAFF_API_KEY.
 *
 * W64 (H-plan 3.3 step 3): moved here unchanged from `replay/order-side.ts` (which re-exports it), so the all-Worker
 * sweep and the Worker's own rule tests can place an order through the Worker with nothing of the old code loaded.
 */

/**
 * createOrder's params as the route takes them, in the form the staff app's New Order sends from W86d
 * (CheckoutDialog `basketParams()`): the booking, event and gift card bought as lists of at most one, every list sent
 * even when empty, and the gift card used as `payment.giftCards`. A list the caller sent is kept as sent. The cash
 * figure on the tick becomes `confirmed.toCollect`.
 */
export function orderInput(params: Record<string, unknown>): PlaceOrderInput {
  // The Stripe key for a membership: nothing to do with an order the Worker builds now.
  const { payment, booking, event, giftCard, ...rest } = params as Record<string, unknown> & { payment?: Record<string, unknown> }
  const basket = Object.fromEntries(Object.entries(rest).filter(([name]) => name !== 'membershipIdempotencyKey'))
  const { confirmedCashAmount, giftCard: giftCardUsed, ...parts } = payment ?? {}
  const listOf = (single: unknown, list: unknown): unknown[] => (Array.isArray(list) ? list : single ? [single] : [])
  const used = listOf(giftCardUsed, parts['giftCards'])
  return {
    ...(basket as PlaceOrderInput),
    bookings: listOf(booking, basket['bookings']) as PlaceOrderInput['bookings'],
    events: listOf(event, basket['events']) as PlaceOrderInput['events'],
    giftCards: listOf(giftCard, basket['giftCards']) as PlaceOrderInput['giftCards'],
    payment: { ...parts, ...(used.length > 0 ? { giftCards: used } : {}) } as PlaceOrderInput['payment'],
    ...(typeof confirmedCashAmount === 'number' ? { confirmed: { toCollect: confirmedCashAmount } } : {}),
  }
}

/**
 * W86d (WQ113): New Order's price boxes count a membership bought in the order (CheckoutDialog `memberPrices`), so a
 * product or add-on line that follows its system price moves to what a member pays, as the screen's `repriceLine`
 * moves it; a price staff typed stays (its reason kept only while it still differs). A customer who already is a
 * member was recorded at the member price, so only a basket with a membership in it can change.
 */
export async function withTheMemberPricesShown(db: Queryable, input: PlaceOrderInput): Promise<PlaceOrderInput> {
  if (!input.membershipPlanId) return input
  const attached = (input.bookings ?? []).flatMap((one) => one.addons ?? [])
  const addonIds = [...attached, ...(input.standaloneAddons ?? [])].map((line) => line.addonId)
  const variantIds = (input.products ?? []).map((line) => line.productVariantId)
  if (addonIds.length === 0 && variantIds.length === 0) return input
  const addons = await db.query<CatalogPrices & { id: string }>(
    'SELECT id, member_price::text AS member_price, sale_price::text AS sale_price, base_price::text AS base_price FROM addons WHERE id = ANY($1::uuid[])',
    [addonIds]
  )
  const variants = await db.query<VariantPrices & { id: string }>(
    `SELECT pv.id, p.member_price::text AS member_price, p.sale_price::text AS sale_price, p.base_price::text AS base_price,
            pv.price_override::text AS price_override
     FROM product_variants pv JOIN products p ON p.id = pv.product_id WHERE pv.id = ANY($1::uuid[])`,
    [variantIds]
  )
  const addonLine = <Line extends AddonLine>(line: Line): Line => {
    const row = addons.find((one) => one.id === line.addonId)
    return repriced(line, row ? addonPriceFor(row, true) : null)
  }
  return {
    ...input,
    ...(input.bookings ? { bookings: input.bookings.map((one) => (one.addons ? { ...one, addons: one.addons.map(addonLine) } : one)) } : {}),
    ...(input.standaloneAddons ? { standaloneAddons: input.standaloneAddons.map(addonLine) } : {}),
    ...(input.products
      ? {
          products: input.products.map((line) => {
            const row = variants.find((one) => one.id === line.productVariantId)
            return repriced(line, row ? variantPriceFor(row, true) : null)
          }),
        }
      : {}),
  }
}

type AddonLine = NonNullable<PlaceOrderInput['standaloneAddons']>[number]

/** The staff app's `repriceLine` (frontend/utils/quoteReadiness.ts), on the Worker's own catalogue price. */
function repriced<Line extends { unitPrice?: number | null; systemUnitPrice?: number | null; priceOverrideReason?: string | null }>(line: Line, price: string | null): Line {
  if (price === null || line.systemUnitPrice === undefined || line.systemUnitPrice === null) return line
  const systemPrice = Number(price)
  const cents = (amount: number) => Math.round(amount * 100)
  if (cents(line.systemUnitPrice) === cents(systemPrice)) return line
  const followsSystem = cents(line.unitPrice ?? 0) === cents(line.systemUnitPrice)
  const unitPrice = followsSystem ? systemPrice : (line.unitPrice ?? 0)
  const { priceOverrideReason, ...rest } = line
  const keepReason = priceOverrideReason !== undefined && priceOverrideReason !== null && cents(unitPrice) !== cents(systemPrice)
  return { ...rest, unitPrice, systemUnitPrice: systemPrice, ...(keepReason ? { priceOverrideReason } : {}) } as Line
}

/** A refusal in createOrder's shape, from the error's details. */
export function oldRefusal(details: OrderRefusalDetails): Record<string, unknown> {
  return {
    success: false,
    stage: details.stage,
    reason: details.reason,
    ...(details.message !== undefined ? { message: details.message } : {}),
    ...(details.bookingFailureReason !== undefined ? { bookingFailureReason: details.bookingFailureReason } : {}),
    ...(details.productVariantId !== undefined ? { productVariantId: details.productVariantId } : {}),
    ...(details.amountDueTotal !== undefined ? { amountDueTotal: details.amountDueTotal } : {}),
  }
}

/** The route's answer in createOrder's shape. Anything that isn't a refusal or an order comes back as the error. */
export function oldResult(body: { ok: true; data: PlaceOrderOutput } | ApiFailure): Record<string, unknown> {
  if (body.ok && body.data.status === 'pending_reader') {
    // W11: createOrder's reader branch answered only the order, the method and what the reader collects.
    const { orderId, payment, pendingReaderPayment } = body.data
    return { success: true, orderId, cardCharged: payment.cardCharged, paymentMethodUsed: payment.method, ...(pendingReaderPayment ? { pendingReaderPayment } : {}) }
  }
  if (body.ok) {
    const { orderId, bookingId, eventBookingId, sessionPassId, giftCardId, giftCardCode, payment, membershipId, membershipSubscription } = body.data
    return {
      success: true,
      orderId,
      ...(bookingId ? { bookingId } : {}),
      ...(eventBookingId ? { eventBookingId } : {}),
      ...(giftCardId ? { giftCardId } : {}),
      ...(giftCardCode ? { giftCardCode } : {}),
      ...(membershipId ? { membershipId } : {}),
      ...(sessionPassId ? { sessionPassId } : {}),
      cardCharged: payment.cardCharged,
      cardAmount: payment.collected,
      // W09: createOrder named the gift card and store credit taken only when there were any.
      ...(payment.giftCardApplied > 0 ? { giftCardRedeemedAmount: payment.giftCardApplied } : {}),
      ...(payment.storeCreditApplied > 0 ? { storeCreditRedeemedAmount: payment.storeCreditApplied } : {}),
      paymentMethodUsed: payment.method,
      // W13: createOrder's membership fields, after the method.
      ...(membershipSubscription
        ? {
            membershipSubscriptionId: membershipSubscription.subscriptionId,
            membershipAmountPaid: membershipSubscription.amountPaid,
            ...(membershipSubscription.invoiceId ? { membershipInvoiceId: membershipSubscription.invoiceId } : {}),
          }
        : {}),
    }
  }
  const details = body.error.details as Partial<OrderRefusalDetails> | undefined
  if (details?.reason && details.stage) return oldRefusal(details as OrderRefusalDetails)
  return { success: false, error: { code: body.error.code, message: body.error.message } }
}

export interface OrderAnswer {
  status: number
  body: { ok: true; data: PlaceOrderOutput } | ApiFailure
}

/**
 * W68 (H5): `work` with the switch kind `card_moves` on, as live has it: an order's T2 saves the reader's card, and the
 * saved-card route takes a save. With it off both refuse (customers/saved-card.test.ts, the kind's own tests).
 */
export async function withCardMoves<T>(work: () => Promise<T>): Promise<T> {
  const putBack = holdSwitch('card_moves')
  try {
    return await work()
  } finally {
    putBack()
  }
}

/** W14: every kind of order the Worker takes, as ORDER_SWITCH lists them once W15 has switched them all on. */
export const ALL_KINDS_ON = 'no_stripe,saved_card,reader,membership'

export async function postOrder(
  input: unknown,
  { key = crypto.randomUUID(), email = REPLAY_USER.email, orderSwitch = ALL_KINDS_ON }: { key?: string; email?: string; orderSwitch?: string } = {}
): Promise<OrderAnswer> {
  // W14: the switch for this one call, put back after it, so the next call in the same test sees its own. W64a item
  // 8: the all-Worker side's live switch while it presses.
  // W70a (W68a noticed 3): put back once the last open press ends (holdSwitch).
  const putBack = holdSwitch(pressSwitch.live ?? orderSwitch)
  try {
    return await sendOrder(input, key, email)
  } finally {
    putBack()
  }
}

async function sendOrder(input: unknown, key: string, email: string): Promise<OrderAnswer> {
  const response = await ordersRoute(
    new Request('https://worker.test/api/v1/staff/orders', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.STAFF_API_KEY}`,
        'x-staff-email': email,
        'idempotency-key': key,
        'content-type': 'application/json',
      },
      body: JSON.stringify(input),
    })
  )
  return { status: response.status, body: (await response.json()) as OrderAnswer['body'] }
}

/**
 * W10: the card figure staff confirm, as the screen will send it from W14: the basket quote's
 * `toCollect.card`. The old createOrder's params never had one, and the order route keeps the
 * confirmed-amount rule for the card (a missing figure counts as nothing confirmed). W11: the reader's
 * single tap likewise, the quote's `toCollect.reader`.
 */
export async function withQuotedCardFigure(input: PlaceOrderInput): Promise<PlaceOrderInput> {
  const method = input.payment?.method
  if ((method !== 'card' && method !== 'reader') || typeof input.confirmed?.toCollect === 'number') return input
  const basket: Partial<PlaceOrderInput> = { ...input }
  delete basket.confirmed
  const response = await quoteRoute(
    new Request('https://worker.test/api/v1/staff/quotes/basket', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.STAFF_API_KEY}`, 'x-staff-email': REPLAY_USER.email, 'content-type': 'application/json' },
      body: JSON.stringify(basket),
    })
  )
  const body = (await response.json()) as { ok: boolean; data?: BasketQuoteOutput }
  if (!body.ok || !body.data) return input
  const totals = body.data.totals
  return {
    ...input,
    confirmed: {
      ...input.confirmed,
      toCollect: method === 'reader' ? totals.toCollect.reader : totals.toCollect.card,
      // W13: a membership on the card: the first invoice staff saw, as W14's screen will send it.
      ...(input.membershipPlanId && method === 'card' ? { firstInvoice: totals.firstInvoice } : {}),
    },
  }
}

/** W11: POST /api/v1/staff/orders/:orderId/finalise or /cancel, as the staff app's wrappers will call them at W14. */
export async function postReaderStep(step: 'finalise' | 'cancel', orderId: string, { key = crypto.randomUUID(), email = REPLAY_USER.email } = {}): Promise<OrderAnswer> {
  const route = step === 'finalise' ? finaliseRoute : cancelRoute
  const response = await route(
    new Request(`https://worker.test/api/v1/staff/orders/${orderId}/${step}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.STAFF_API_KEY}`,
        'x-staff-email': email,
        'idempotency-key': key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ orderId }) }
  )
  return { status: response.status, body: (await response.json()) as OrderAnswer['body'] }
}

/** The reader step's answer as the old function gave it: the data itself, or the error when there is no data. */
function oldReaderStepResult(answer: OrderAnswer): unknown {
  const body = answer.body as { ok: true; data: unknown } | ApiFailure
  return body.ok ? body.data : { error: { code: body.error.code, message: body.error.message } }
}

/**
 * Replays createOrder through the new route. `answers` keeps each raw answer, for what staff see.
 * `adjust` changes what is sent where a decision changes it (press-forms.ts, NEW_SIDE_CONFIRMS).
 * W10: the run's FakeStripe is the one the route charges (stripe-binding.ts), and a card order sends
 * the quote's card figure as confirmed.
 */
export function newOrderSide(answers: OrderAnswer[] = [], adjust: (input: PlaceOrderInput) => PlaceOrderInput = (input) => input): (db: Db, stripe: FakeStripe) => ReplaySide {
  return (db, stripe) => {
    replayStripe.current = stripe
    // W13: a subscription and a refund take time too (as W10's charges do).
    stripeCallsTakeASecond(stripe)
    return {
      name: 'new',
      async call(action, params) {
        // W11: the reader's finalise and cancel, on the order the route placed.
        if (action === 'finaliseReaderOrder' || action === 'cancelReaderOrder') {
          const { orderId } = params as { orderId: string }
          const answer = await postReaderStep(action === 'finaliseReaderOrder' ? 'finalise' : 'cancel', orderId)
          answers.push(answer)
          return oldReaderStepResult(answer)
        }
        if (action !== 'createOrder') throw new Error(`The order route builds createOrder, finaliseReaderOrder and cancelReaderOrder only, not ${action}.`)
        const answer = await postOrder(adjust(await withQuotedCardFigure(await withTheMemberPricesShown(db, orderInput(params as Record<string, unknown>)))))
        answers.push(answer)
        return oldResult(answer.body)
      },
    }
  }
}
