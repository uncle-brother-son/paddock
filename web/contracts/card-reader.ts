import { z } from 'zod'

/**
 * W131 (WQ477): the card reader driven by the Worker, over the internet, through Stripe's API (Stripe's "server-driven
 * integration"). The staff app never talks to the reader: it asks for the list, starts a payment or a card save on one,
 * reads how it is going, and cancels it. Nothing here makes a payment or says what one is for: the PaymentIntent is the
 * one its order or booking change already has, and what is recorded after the tap is the finalise routes', as before.
 */

// --- GET /api/v1/staff/terminal/readers

export const cardReaderSchema = z.object({
  id: z.string(),
  /** Its name in Stripe, else its serial number. */
  label: z.string(),
  status: z.enum(['online', 'offline']),
})
export type CardReader = z.infer<typeof cardReaderSchema>

export const cardReadersInputSchema = z.object({})
/** Every reader registered at the club's Terminal location, switched-off ones too. */
export const cardReadersOutputSchema = z.object({ readers: z.array(cardReaderSchema) })
export type CardReadersOutput = z.infer<typeof cardReadersOutputSchema>

// --- What the reader is asked for: exactly one of the three

const readerTarget = {
  readerId: z.string().min(1),
  /** New Order's pending order. */
  orderId: z.string().optional(),
  /** A Move, Settle or Add Guest waiting for its reader payment (pendingReaderPayment.pendingId). */
  pendingId: z.string().optional(),
  /** A card save with no charge (terminal/setup-intents), with the customer it is for. */
  setupIntentId: z.string().optional(),
  customerId: z.string().optional(),
}
const oneTarget = (input: { orderId?: string | undefined; pendingId?: string | undefined; setupIntentId?: string | undefined; customerId?: string | undefined }): boolean =>
  [input.orderId, input.pendingId, input.setupIntentId].filter(Boolean).length === 1 && (!input.setupIntentId || Boolean(input.customerId))

export const readerActionInputSchema = z
  .object(readerTarget)
  .refine(oneTarget, { message: 'Send one of orderId, pendingId, or setupIntentId with its customerId.' })
export type ReaderActionInput = z.infer<typeof readerActionInputSchema>

// --- POST /api/v1/staff/terminal/readers/:readerId/start

export const startOnReaderOutputSchema = z.object({
  /** True: the reader is asking for the card. */
  started: z.boolean(),
  /**
   * Why not. `reader_unreachable`: it is off or not answering. `reader_not_here`: it isn't one at the club's location.
   * `no_answer`: Stripe gave no clear answer, so the reader may be asking for the card all the same.
   */
  reason: z.enum(['reader_unreachable', 'reader_busy', 'reader_not_here', 'not_waiting', 'other_customer', 'refused', 'no_answer']).optional(),
  message: z.string().optional(),
})
export type StartOnReaderOutput = z.infer<typeof startOnReaderOutputSchema>

// --- GET /api/v1/staff/terminal/readers/:readerId/status

export const readerProgressOutputSchema = z.object({
  /**
   * `succeeded` only when Stripe says the payment (or the card save) itself succeeded, whatever the reader says.
   * `cancelled`: it was cancelled, or the reader has stopped asking for it.
   */
  state: z.enum(['waiting', 'succeeded', 'failed', 'cancelled']),
  /** Why it failed, in words for staff (a decline carries the bank's reason). */
  message: z.string().optional(),
})
export type ReaderProgressOutput = z.infer<typeof readerProgressOutputSchema>

// --- POST /api/v1/staff/terminal/readers/:readerId/cancel

export const cancelOnReaderOutputSchema = z.object({
  /** True only when the reader is no longer asking for this and nothing was taken by it. */
  cancelled: z.boolean(),
  /**
   * Why not. `too_late`: the card is being processed. `already_taken`: the payment has gone through.
   * `reader_unreachable`: the reader can't be told to stop (the payment itself can still be cancelled).
   */
  reason: z.enum(['too_late', 'already_taken', 'reader_unreachable', 'refused', 'no_answer']).optional(),
  message: z.string().optional(),
})
export type CancelOnReaderOutput = z.infer<typeof cancelOnReaderOutputSchema>
