// New in W135 (WQ495): "Stop the reader". A payment or card save left by a closed tab keeps the reader asking until the
// 15-minute check, so no other card can be taken on it. Staff can end it at once, by that check's own rules: the reader is
// told to stop, and then the order, or the booking change, that was waiting is cancelled by its own cancel, which reads
// Stripe for itself and finishes the sale instead if the card had gone through. It makes no payment and refunds none.
//
// What to cancel is what the reader is asking for, as Stripe has it, matched to its record here: the staff app names
// only the reader. Unlike the 15-minute check, a customer may be tapping now, so nothing is cancelled unless the reader
// stopped or isn't answering.
import 'server-only'
import type { CancelOnReaderOutput, StopReaderOutput } from '@/contracts'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { cancelReaderFlow } from '@/server/rules/orders/reader-flow'
import { cancelReaderOrder } from '@/server/rules/orders/reader-order'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, stripeTiming } from '@/server/stripe/deadline'
import { askingFor, cancelTarget, idOf, readClubReader, READER_WORDS, type ReaderTarget } from './card-reader'

export interface StopReaderOptions {
  actor: { type: 'staff'; id: string }
  requestId: string
  /** When the request started: every Stripe call is answered by the press's 30 s from then. */
  startedAt: number
  pressKey: string
}

/** The order or booking change still waiting for this payment: each has at most one intent. */
const WAITING_SQL = `
SELECT 'order' AS kind, id FROM orders
 WHERE payment_status = 'pending' AND reader_payment->>'method' = 'reader' AND reader_payment->>'payment_intent_id' = $1
UNION ALL
SELECT 'flow' AS kind, id FROM pending_reader_payments
 WHERE status = 'pending' AND payment_intent_id = $1`

const refusedWith = (answer: CancelOnReaderOutput): StopReaderOutput => ({ stopped: false, ...(answer.reason ? { reason: answer.reason } : {}), ...(answer.message ? { message: answer.message } : {}) })

export async function stopReader(db: Db, stripe: StripeClient, readerId: string, options: StopReaderOptions): Promise<StopReaderOutput> {
  const timing = stripeTiming(options.startedAt)
  const taken: StopReaderOutput = { stopped: false, reason: 'already_taken', message: READER_WORDS.alreadyTaken }
  const unclear: StopReaderOutput = { stopped: false, reason: 'no_answer', message: READER_WORDS.stopNoAnswer }

  let reader: Awaited<ReturnType<typeof readClubReader>>
  try {
    reader = await readClubReader(stripe, readerId, process.env.TERMINAL_LOCATION_ID, sendOptions(timing))
  } catch (err) {
    // No reader location set: a setting of ours, not Stripe.
    if (err instanceof ApiError) throw err
    return unclear
  }
  if (!reader) return { stopped: false, reason: 'reader_not_here', message: READER_WORDS.notHere }
  const asked = askingFor(reader)
  // It finished between staff seeing it and pressing: the card went through, or there is nothing left to stop.
  if (!asked) return reader.action?.status === 'succeeded' ? taken : { stopped: true }

  let waiting: { kind: 'order' | 'flow'; id: string } | undefined
  let target: ReaderTarget
  if (asked.kind === 'payment') {
    waiting = (await db.query<{ kind: 'order' | 'flow'; id: string }>(WAITING_SQL, [asked.intentId]))[0]
    // With no record waiting (its order is already gone), the reader is still told to stop.
    target = { kind: 'payment', recordId: waiting?.id ?? asked.intentId, intentId: asked.intentId, saveCard: false, waiting: waiting !== undefined }
  } else {
    let stripeCustomerId: string | null
    try {
      stripeCustomerId = idOf((await stripe.setupIntents.retrieve(asked.intentId, undefined, sendOptions(timing))).customer)
    } catch {
      return unclear
    }
    const [customer] = await db.query<{ id: string }>('SELECT id FROM customers WHERE stripe_customer_id = $1', [stripeCustomerId])
    target = { kind: 'setup', recordId: asked.intentId, intentId: asked.intentId, customerId: customer?.id ?? '' }
  }

  // The reader first, exactly as the desk's own Cancel: a card save is cancelled at Stripe by this too.
  const told = await cancelTarget(db, stripe, readerId, target, options.pressKey, timing)
  if (!told.cancelled && told.reason !== 'reader_unreachable') return told.reason === 'no_answer' ? unclear : refusedWith(told)
  if (!waiting) return told.cancelled ? { stopped: true } : refusedWith(told)

  // Then what it was waiting for, by its own cancel.
  const route = { actor: options.actor, requestId: options.requestId, startedAt: options.startedAt }
  const undone = waiting.kind === 'order' ? await cancelReaderOrder(db, stripe, waiting.id, route) : await cancelReaderFlow(db, stripe, waiting.id, route)
  // Paid after all: the sale is real, and that cancel has finished it (or left it for the 15-minute check).
  if (undone.finaliseResult) return taken
  if (!undone.cancelled) return { stopped: false, reason: 'not_undone', ...(undone.message ? { message: undone.message } : {}) }
  if (!told.cancelled) return { stopped: false, reason: 'reader_unreachable', message: READER_WORDS.stopUnreachable }
  return { stopped: true, ...(undone.warning ? { message: undone.warning } : {}) }
}
