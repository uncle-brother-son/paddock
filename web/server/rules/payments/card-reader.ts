// New in W131 (WQ477): the card reader driven from here, over the internet, with Stripe's API (its "server-driven
// integration"; docs read 20 Dec 2026). The Terminal SDK in the staff app talked to the reader over the club's own
// network, which Retool's frame stops the browser from reaching, so no card could be taken. Only how the card is
// collected changed: the PaymentIntent is still made with its order or booking change, under that record's key
// (orders/reader-intent.ts, bookings/flow.ts), the SetupIntent by payments/terminal.ts, and what happened is still
// recorded by the finalise, cancel and saved-card routes, which read Stripe for themselves.
//
// What Stripe really does (checked in test mode, 20 Dec 2026), which the rules below rest on:
// - A PaymentIntent is charged once: sent to a reader again after it was paid, it is refused (`intent_invalid_state`).
// - Sent again under the same key, Stripe answers the first answer and asks the reader nothing.
// - `cancel_action` is refused (`terminal_reader_busy`) only while the card is being processed. After a payment has gone
//   through it answers 200, so its 200 alone never means "nothing was taken": the intent is read again.
// - A reader takes a new payment in place of one still waiting for its card, and then shows only the new one. So a
//   cancel first reads what the reader is asking for, and leaves another desk's payment alone. W134 (WQ484): and a start
//   is refused while the reader asks for another card, read from the reader itself, so two computers can't cross.
// - A payment cancelled at Stripe while the reader asks for its card: the reader goes on asking until it is told to stop
//   (or a card is tapped, which fails). So a reader asking for a payment that has ended is not busy.
import 'server-only'
import Stripe from 'stripe'
import type { CancelOnReaderOutput, CardReadersOutput, ReaderActionInput, ReaderBusyOutput, ReaderProgressOutput, StartOnReaderOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import { isWorkerFlow, readFlow } from '@/server/rules/orders/reader-flow'
import type { StripeClient } from '@/server/stripe/client'
import { NoTimeLeft, sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'
import { NO_TERMINAL_LOCATION_MESSAGE } from './terminal'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The Stripe step of a record's one send to a reader: `<orderId>:reader-process`, as every other Stripe key is built. */
export const READER_PROCESS_STEP = 'reader-process'

/** The card Stripe's simulated reader is given on a test key. */
export const TEST_CARD = '4242424242424242'

export const READER_WORDS = {
  unreachable: "The card reader isn't answering: check it's on and connected to Wi-Fi.",
  busy: 'The card reader is busy with another payment or an update. Wait a moment, then try again.',
  inUse: 'The card reader is busy with another payment.',
  notHere: "That card reader isn't one of the club's. Press Connect Reader and pick it again.",
  notWaiting: 'This payment is no longer waiting for a card.',
  otherCustomer: 'This card save was started for another customer, so the reader was not asked for a card.',
  alreadySent: 'This payment was already sent to a card reader.',
  startNoAnswer: "Stripe didn't answer, so the card reader may not have been asked for the card.",
  tooLate: 'Cannot cancel now — the card is already being processed. Wait for it to finish.',
  alreadyTaken: 'Too late to cancel: the card has already gone through.',
  cancelUnreachable: "The card reader isn't answering, so it couldn't be told to stop.",
  cancelNoAnswer: "Stripe didn't answer, so the card reader may still be asking for the card. Press Cancel again.",
  stopNoAnswer: "Stripe didn't answer, so the card reader may still be asking for the card. Press Stop the reader again.",
  stopUnreachable: "The card reader isn't answering, so it couldn't be told to stop. What it was waiting for has been cancelled.",
  cancelRefused: (why: string): string => `The card reader couldn't be told to stop: ${why}`,
  startRefused: (why: string): string => `The card reader couldn't be asked for the card: ${why}`,
  declined: (why: string | null): string => `The card was declined${why ? `: ${why}` : '.'}`,
  failed: (why: string | null): string => `The card reader couldn't take the card${why ? `: ${why}` : '.'}`,
} as const

type Reader = Stripe.Terminal.Reader
type Intent = { kind: 'payment'; intent: Stripe.PaymentIntent } | { kind: 'setup'; intent: Stripe.SetupIntent }
/** An intent at Stripe, by its kind and id. */
type IntentName = { kind: 'payment' | 'setup'; intentId: string }

/**
 * W134: how long a card save left waiting (its tab closed) keeps the reader. A payment left waiting is ended by the
 * 15-minute check, which reads the order; a card save has no record here for it to read, so after the same 15 minutes the
 * next start goes ahead. Without this a closed tab would keep the reader for good.
 */
export const CARD_SAVE_LEFT_MINUTES = 15

/** The intent a press is about, found from its own record: the staff app never names a PaymentIntent. */
type Target =
  | { kind: 'payment'; recordId: string; intentId: string; saveCard: boolean; waiting: boolean }
  | { kind: 'setup'; recordId: string; intentId: string; customerId: string }
  /** Its order or change is gone (undone), or never had an intent: there is nothing to collect. */
  | { kind: 'none' }
/** A payment or card save there is something to say to a reader about. */
export type ReaderTarget = Exclude<Target, { kind: 'none' }>

const ORDER_SQL = "SELECT payment_status, reader_payment FROM orders WHERE id = $1::uuid AND reader_payment->>'method' = 'reader'"

async function findTarget(db: Db, input: ReaderActionInput): Promise<Target> {
  if (input.setupIntentId) return { kind: 'setup', recordId: input.setupIntentId, intentId: input.setupIntentId, customerId: input.customerId ?? '' }
  if (input.orderId) {
    if (!UUID.test(input.orderId)) return { kind: 'none' }
    const [order] = await db.query<{ payment_status: string; reader_payment: { payment_intent_id?: unknown; save_card?: unknown; compensation?: unknown } }>(ORDER_SQL, [input.orderId])
    const record = order?.reader_payment
    if (!record || typeof record.payment_intent_id !== 'string') return { kind: 'none' }
    return {
      kind: 'payment',
      recordId: input.orderId,
      intentId: record.payment_intent_id,
      saveCard: record.save_card === true,
      waiting: order?.payment_status === 'pending' && !record.compensation,
    }
  }
  const pendingId = input.pendingId ?? ''
  const flow = UUID.test(pendingId) ? await readFlow(db, pendingId) : null
  if (!flow || !isWorkerFlow(flow.snapshot) || !flow.payment_intent_id) return { kind: 'none' }
  return { kind: 'payment', recordId: pendingId, intentId: flow.payment_intent_id, saveCard: false, waiting: flow.status === 'pending' }
}

const locationOf = (settingLocationId: string | undefined): string => {
  const locationId = settingLocationId?.trim()
  if (!locationId) throw new ApiError('INTERNAL', NO_TERMINAL_LOCATION_MESSAGE, { logDetail: 'TERMINAL_LOCATION_ID is not set' })
  return locationId
}

export const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === 'string' ? value : (value?.id ?? null))
const isReader = (reader: Reader | Stripe.Terminal.DeletedReader): reader is Reader => !('deleted' in reader && reader.deleted)
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The payment or card save a reader's action is about, or null when it is about neither. */
function askedFor(action: Stripe.Terminal.Reader.Action): IntentName | null {
  const payment = idOf(action.process_payment_intent?.payment_intent)
  if (payment) return { kind: 'payment', intentId: payment }
  const setup = idOf(action.process_setup_intent?.setup_intent)
  return setup ? { kind: 'setup', intentId: setup } : null
}

/** What the reader is asking for a card for right now, or null when it isn't asking. */
export const askingFor = (reader: Reader): IntentName | null => (reader.action?.status === 'in_progress' ? askedFor(reader.action) : null)

/** Nothing can be taken for it any more. */
const hasEnded = (intent: Intent['intent']): boolean => intent.status === 'succeeded' || intent.status === 'canceled'

/** W135: one of the club's readers, as Stripe has it now; null when it isn't one, or Stripe doesn't know it. */
export async function readClubReader(stripe: StripeClient, readerId: string, settingLocationId: string | undefined, options: Stripe.RequestOptions): Promise<Reader | null> {
  const location = locationOf(settingLocationId)
  try {
    const found = await stripe.terminal.readers.retrieve(readerId, undefined, options)
    return isReader(found) && idOf(found.location) === location ? found : null
  } catch (err) {
    if (readStripeFailure(err).code === 'resource_missing') return null
    throw err
  }
}

/**
 * W135 (WQ495): whether the reader is asking for a card, whoever started it: what shows staff "Stop the reader". One asking
 * for an intent that has ended isn't busy, as for a start; one whose intent can't be read is. Unlike a start, a card save
 * left over 15 minutes ago counts: the reader is still asking for it.
 */
export async function readerBusy(stripe: StripeClient, readerId: string, settingLocationId: string | undefined = process.env.TERMINAL_LOCATION_ID): Promise<ReaderBusyOutput> {
  const reader = await readClubReader(stripe, readerId, settingLocationId, {})
  const asked = reader && askingFor(reader)
  if (!asked) return { busy: false }
  try {
    return { busy: !hasEnded((await readIntent(stripe, asked, {})).intent) }
  } catch {
    return { busy: true }
  }
}

/** What the reader is doing for this intent, or null when it is doing nothing, or something else. */
function actionFor(reader: Reader | Stripe.Terminal.DeletedReader, intentId: string): Stripe.Terminal.Reader.Action | null {
  const action = isReader(reader) ? reader.action : null
  return action && askedFor(action)?.intentId === intentId ? action : null
}

async function readIntent(stripe: StripeClient, target: IntentName, options: Stripe.RequestOptions): Promise<Intent> {
  return target.kind === 'payment'
    ? { kind: 'payment', intent: await stripe.paymentIntents.retrieve(target.intentId, undefined, options) }
    : { kind: 'setup', intent: await stripe.setupIntents.retrieve(target.intentId, undefined, options) }
}

/** A card save has no record of its own, so whose it is comes from Stripe (FB17: the save checks it again). */
async function isCustomersSave(db: Db, customerId: string, setupIntent: Stripe.SetupIntent): Promise<boolean> {
  const [customer] = UUID.test(customerId) ? await db.query<{ stripe_customer_id: string | null }>('SELECT stripe_customer_id FROM customers WHERE id = $1::uuid', [customerId]) : []
  return Boolean(customer?.stripe_customer_id) && idOf(setupIntent.customer) === customer?.stripe_customer_id
}

/**
 * W134 (WQ484): whether the reader is asking for someone else's card, from any computer: the reader's own state at
 * Stripe, never this app's memory. One asking for an intent that has ended is free (nothing can be taken for it), and so
 * is one whose card save was left over CARD_SAVE_LEFT_MINUTES ago. An intent that can't be read counts as still waiting.
 */
async function asksForAnother(stripe: StripeClient, reader: Reader, intentId: string, options: Stripe.RequestOptions): Promise<boolean> {
  const asked = askingFor(reader)
  if (!asked || asked.intentId === intentId) return false
  try {
    const { kind, intent } = await readIntent(stripe, asked, options)
    if (hasEnded(intent)) return false
    return !(kind === 'setup' && intent.status !== 'processing' && intent.created * 1000 < Date.now() - CARD_SAVE_LEFT_MINUTES * 60_000)
  } catch {
    return true
  }
}

/** The club's readers, for staff to pick from: those at TERMINAL_LOCATION_ID, whether on or off. */
export async function listCardReaders(stripe: StripeClient, settingLocationId: string | undefined = process.env.TERMINAL_LOCATION_ID): Promise<CardReadersOutput> {
  const location = locationOf(settingLocationId)
  try {
    const found = await stripe.terminal.readers.list({ location, limit: 100 })
    return {
      readers: found.data.map((reader) => ({
        id: reader.id,
        label: reader.label || reader.serial_number || reader.id,
        // A reader Stripe gives no status for is offered: a start says if it isn't answering.
        status: reader.status === 'offline' ? ('offline' as const) : ('online' as const),
      })),
    }
  } catch (err) {
    throw new ApiError('INTERNAL', `Failed to find the card readers: ${messageOf(err)}`, { logDetail: messageOf(err) })
  }
}

/**
 * Stripe's test-mode tap. Only ever on a test key and on one of Stripe's simulated readers: a live key, or one that
 * doesn't say, sends nothing, so a real reader always waits for the customer's own card. True when a card was presented.
 */
export async function presentTestCard(stripe: StripeClient, reader: Reader, cardNumber: string): Promise<boolean> {
  if (stripe.keyLivemode !== false || reader.livemode || !reader.device_type.startsWith('simulated_')) return false
  await stripe.testHelpers.terminal.readers.presentPaymentMethod(reader.id, { type: 'card_present', card_present: { number: cardNumber } })
  return true
}

export interface StartOptions {
  settingLocationId?: string | undefined
  timing?: StripeTiming
  /** The card a simulated reader is given on a test key; null for none (a test that cancels). Nothing on a live key. */
  testCard?: string | null
}

/**
 * Asks the chosen reader for the card. The intent is the one its order or booking change already has, and it must still
 * be waiting; the reader must be one at the club's location, and (W134) not asking for another payment's or card save's
 * card, which would be replaced without a word at its desk. One send per record, under `<record>:reader-process`,
 * sent once more with the same key when Stripe gives no clear answer: a press repeated, or two at once, reach the same
 * intent and the same key, and Stripe charges an intent once. Takes nothing itself: only the customer's card does.
 * Answers as data, so the screen can undo the order; nothing is undone here.
 */
export async function startOnReader(db: Db, stripe: StripeClient, input: ReaderActionInput, options: StartOptions = {}): Promise<StartOnReaderOutput> {
  const location = locationOf('settingLocationId' in options ? options.settingLocationId : process.env.TERMINAL_LOCATION_ID)
  const target = await findTarget(db, input)
  if (target.kind === 'none' || (target.kind === 'payment' && !target.waiting)) return { started: false, reason: 'not_waiting', message: READER_WORDS.notWaiting }

  const send = () => sendOptions(options.timing)
  let reader: Reader
  try {
    const found = await stripe.terminal.readers.retrieve(input.readerId, undefined, send())
    if (!isReader(found) || idOf(found.location) !== location) return { started: false, reason: 'reader_not_here', message: READER_WORDS.notHere }
    reader = found
    if (target.kind === 'setup') {
      const setupIntent = await stripe.setupIntents.retrieve(target.intentId, undefined, send())
      if (!(await isCustomersSave(db, target.customerId, setupIntent))) return { started: false, reason: 'other_customer', message: READER_WORDS.otherCustomer }
    }
    if (await asksForAnother(stripe, reader, target.intentId, send())) return { started: false, reason: 'reader_busy', message: READER_WORDS.inUse }
  } catch (err) {
    // Only reads so far: the reader was asked nothing.
    if (readStripeFailure(err).code === 'resource_missing') return { started: false, reason: 'reader_not_here', message: READER_WORDS.notHere }
    return { started: false, reason: 'refused', message: READER_WORDS.startRefused(messageOf(err)) }
  }

  const key = stripeIdempotencyKey(target.recordId, READER_PROCESS_STEP)
  for (let attempt = 1; ; attempt += 1) {
    try {
      const request = sendOptions(options.timing, { idempotencyKey: key })
      if (target.kind === 'payment') {
        // `allow_redisplay` as the SDK's collect sent it: without it Stripe leaves no card to charge again.
        const saving = target.saveCard ? { process_config: { allow_redisplay: 'always' as const } } : {}
        await stripe.terminal.readers.processPaymentIntent(reader.id, { payment_intent: target.intentId, ...saving }, request)
      } else {
        await stripe.terminal.readers.processSetupIntent(reader.id, { setup_intent: target.intentId, allow_redisplay: 'always' }, request)
      }
      break
    } catch (err) {
      if (err instanceof NoTimeLeft && attempt === 1) return { started: false, reason: 'refused', message: READER_WORDS.startRefused("Stripe was too slow to answer, so it wasn't asked.") }
      const failure = readStripeFailure(err)
      if (failure.code === 'terminal_reader_offline' || failure.code === 'terminal_reader_timeout') return { started: false, reason: 'reader_unreachable', message: READER_WORDS.unreachable }
      if (failure.code === 'terminal_reader_busy') return { started: false, reason: 'reader_busy', message: READER_WORDS.busy }
      if (failure.code === 'intent_invalid_state') return { started: false, reason: 'not_waiting', message: READER_WORDS.notWaiting }
      if (err instanceof Stripe.errors.StripeIdempotencyError) return { started: false, reason: 'refused', message: READER_WORDS.alreadySent }
      if (failure.outcome === 'definite') return { started: false, reason: 'refused', message: READER_WORDS.startRefused(failure.message) }
      if (attempt === 2 || err instanceof NoTimeLeft) return { started: false, reason: 'no_answer', message: READER_WORDS.startNoAnswer }
    }
  }

  const testCard = options.testCard === undefined ? TEST_CARD : options.testCard
  if (testCard !== null) {
    // Test mode only (the guard is in presentTestCard). A tap that fails leaves the reader waiting, as a real one would.
    await presentTestCard(stripe, reader, testCard).catch((err: unknown) => console.error('The simulated reader was not given its test card:', messageOf(err)))
  }
  return { started: true }
}

/** Why it failed, in words for staff. A decline's reason is Stripe's own sentence, which is written for the cardholder. */
function failureWords(action: Stripe.Terminal.Reader.Action, found: Intent): string {
  const intentError = found.kind === 'payment' ? found.intent.last_payment_error : found.intent.last_setup_error
  const why = action.api_error?.message ?? action.failure_message ?? intentError?.message ?? null
  const declined = action.failure_code === 'card_declined' || action.api_error?.type === 'card_error' || intentError?.type === 'card_error'
  return declined ? READER_WORDS.declined(why) : READER_WORDS.failed(why)
}

/**
 * How it is going, for the screen to ask every second or so. Success is the intent's own, never the reader's word for
 * it; the screen then finalises, which reads Stripe again. An order already settled another way (reconcile, after 15
 * minutes) is answered from its intent too. A read that fails is thrown: the screen asks again.
 */
export async function readerProgress(db: Db, stripe: StripeClient, input: ReaderActionInput): Promise<ReaderProgressOutput> {
  const target = await findTarget(db, input)
  if (target.kind === 'none') return { state: 'cancelled' }
  const [found, reader] = await Promise.all([readIntent(stripe, target, {}), stripe.terminal.readers.retrieve(input.readerId)])
  const status = found.intent.status
  if (status === 'succeeded') return { state: 'succeeded' }
  if (status === 'canceled') return { state: 'cancelled' }
  if (status === 'processing') return { state: 'waiting' }
  const action = actionFor(reader, target.intentId)
  // Nothing, or another payment, on the reader: this one can no longer be tapped for.
  if (!action) return { state: 'cancelled' }
  if (action.status === 'failed') return { state: 'failed', message: failureWords(action, found) }
  return { state: 'waiting' }
}

/**
 * Tells the reader to stop asking for this card. `cancelled` is only ever said when it is true: Stripe accepted the
 * cancel, or the reader had nothing of this payment's to stop, and the intent, read after that, wasn't paid. A refusal
 * says why (too late while the card is being processed). Another payment on the reader is left alone. The press's own
 * key, so a refused cancel can be pressed again, unlike a start. Changes no order: the screen's cancel does, after this,
 * and cancels the PaymentIntent with it (orders/reader-order.ts).
 *
 * W134 (WQ484): a card save has no order, so its SetupIntent is cancelled here once the reader has stopped, or when the
 * reader isn't answering: a reader that never heard the cancel could still take a tap for it. Not when Stripe refused the
 * reader's cancel or said nothing, as the card may be going through. One already saved can't be cancelled: too late.
 */
export async function cancelOnReader(db: Db, stripe: StripeClient, input: ReaderActionInput, pressKey: string, timing?: StripeTiming): Promise<CancelOnReaderOutput> {
  const target = await findTarget(db, input)
  return target.kind === 'none' ? { cancelled: true } : cancelTarget(db, stripe, input.readerId, target, pressKey, timing)
}

/** cancelOnReader's work, for a payment or card save already found: also what "Stop the reader" does first (stop-reader.ts). */
export async function cancelTarget(db: Db, stripe: StripeClient, readerId: string, target: ReaderTarget, pressKey: string, timing?: StripeTiming): Promise<CancelOnReaderOutput> {
  const taken: CancelOnReaderOutput = { cancelled: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken }
  const unclear: CancelOnReaderOutput = { cancelled: false, reason: 'no_answer', message: READER_WORDS.cancelNoAnswer }

  let asking: boolean
  let toEnd: string | null = null
  try {
    const [found, reader] = await Promise.all([readIntent(stripe, target, sendOptions(timing)), stripe.terminal.readers.retrieve(readerId, undefined, sendOptions(timing))])
    if (found.intent.status === 'succeeded') return taken
    asking = actionFor(reader, target.intentId)?.status === 'in_progress'
    // Only ever a reader's card save, and only the named customer's.
    if (target.kind === 'setup' && found.kind === 'setup' && found.intent.status !== 'canceled' && found.intent.payment_method_types.includes('card_present')) {
      if (await isCustomersSave(db, target.customerId, found.intent)) toEnd = found.intent.id
    }
  } catch {
    return unclear
  }

  let unreachable = false
  if (asking) {
    const press = pressKey.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48)
    try {
      await stripe.terminal.readers.cancelAction(readerId, undefined, sendOptions(timing, { idempotencyKey: stripeIdempotencyKey(target.recordId, `reader-cancel.${press}`) }))
    } catch (err) {
      const failure = readStripeFailure(err)
      if (failure.code === 'terminal_reader_busy') return { cancelled: false, reason: 'too_late', message: READER_WORDS.tooLate }
      unreachable = failure.code === 'terminal_reader_offline' || failure.code === 'terminal_reader_timeout'
      if (!unreachable) return failure.outcome === 'definite' ? { cancelled: false, reason: 'refused', message: READER_WORDS.cancelRefused(failure.message) } : unclear
    }
  }
  const notTold: CancelOnReaderOutput = { cancelled: false, reason: 'reader_unreachable', message: READER_WORDS.cancelUnreachable }
  if (unreachable && !toEnd) return notTold
  if (toEnd) {
    try {
      await stripe.setupIntents.cancel(toEnd, undefined, sendOptions(timing))
    } catch (err) {
      // Refused when the card went through meanwhile: the read below says so.
      console.error('A card save was not cancelled at Stripe:', toEnd, messageOf(err))
    }
  }

  // Stripe accepts a cancel after the card has gone through too, so the intent has the last word.
  try {
    const { intent } = await readIntent(stripe, target, sendOptions(timing))
    if (intent.status === 'succeeded') return taken
    if (intent.status === 'processing') return { cancelled: false, reason: 'too_late', message: READER_WORDS.tooLate }
  } catch {
    return unreachable ? notTold : unclear
  }
  return unreachable ? notTold : { cancelled: true }
}

/**
 * W134 (WQ484): the 15-minute check, about to cancel an order or booking change left waiting for the reader (its tab was
 * closed): the club's reader asking for that payment is told to stop, or it would go on asking for a card that can't be
 * taken. A reader asking for anything else, or for nothing, is left alone. Asked before the payment is cancelled: until
 * then no other desk can start on that reader (asksForAnother), so this can never stop another desk's payment.
 * Never throws and never decides anything: the order's own cancel follows whatever the reader said. True when it stopped one.
 */
export async function stopReaderFor(stripe: StripeClient, recordId: string, paymentIntentId: string, settingLocationId: string | undefined, timing?: StripeTiming): Promise<boolean> {
  const location = settingLocationId?.trim()
  if (!location) return false
  try {
    const found = await stripe.terminal.readers.list({ location, limit: 100 }, sendOptions(timing))
    const reader = found.data.find((one) => actionFor(one, paymentIntentId)?.status === 'in_progress')
    if (!reader) return false
    await stripe.terminal.readers.cancelAction(reader.id, undefined, sendOptions(timing))
    return true
  } catch (err) {
    console.error('The card reader was not told to stop for a payment left waiting:', recordId, messageOf(err))
    return false
  }
}
