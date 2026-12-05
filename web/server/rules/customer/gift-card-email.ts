// Brief W92e (the W92 account plan, 5.2 "W92e"; G5; lead call L-A10; risk R11): the account's Resend gift card, on a
// digital gift card the customer bought (`POST /api/v1/customer/orders/:orderId/gift-cards/:giftCardId/email`).
//
// The press queues the email the order queued for it (kind `gift_card`, compose.ts makes it as it is sent and sends a
// voided card nothing) under a key of its own (`gift_card:<card>:<press key>`, outbox.ts `giftCardByHandKey`): a second
// press is a second email, the same press sent again is not. Only to the address on file (the recipient's, else the
// buyer's: the order's own email's rule), never one the press names. Only a card of one of the customer's own paid orders
// (another's, or one not there, is not found in the same words), sent by email, not voided or refunded, not expired (its
// last day today or later, London's); at most 3 in a London day (every email of the card counts, the order's own too).
//
// ONE transaction: the card's row held FOR NO KEY UPDATE (two presses take turns, and the second counts the first's
// email; a void at the same moment is before or after), the limit, the outbox row and an audit row (`gift_card.emailed`:
// the customer, the press's key, the outbox row's; never the address or the code). The route sends the email straight
// after commit; the 5-minute schedule sends it if that can't. No money, no Stripe.
import 'server-only'
import type { CustomerResendOutput } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db } from '@/server/db'
import { isUuid } from '@/server/rules/admin/locks'
import { giftCardByHandKey, queueGiftCardByHand } from '@/server/rules/email/outbox'
import { LONDON_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { accountRefusal, ACCOUNT_WORDS } from './account-words'
import { RESEND_LIMITS, sentLately } from './resend-limits'

/**
 * The card on one of the customer's own paid orders (one still being paid, or whose payment failed, is listed nowhere:
 * WQ103), held. `$1` the card, `$2` the order, `$3` the customer. A refunded line's card counts as voided. The address
 * is the order's own email's (outbox.ts QUEUE_ORDER_SQL): the recipient's, else the customer's own.
 */
const OWN_GIFT_CARD_SQL = `
SELECT gc.fulfillment_method, (COALESCE(gc.voided, false) OR l.refunded_at IS NOT NULL) AS voided,
       (gc.expiry_date < ${LONDON_NOW_SQL}::date) AS expired,
       COALESCE(NULLIF(btrim(gc.recipient_email), ''), btrim(c.email)) AS recipient
  FROM gift_cards gc
  JOIN order_line_items l ON l.gift_card_id = gc.id AND l.item_type = 'gift_card' AND l.order_id = $2::uuid
  JOIN orders o ON o.id = l.order_id
  JOIN customers c ON c.id = o.customer_id
 WHERE gc.id = $1::uuid AND o.customer_id = $3::uuid AND o.payment_status IN ('paid', 'partially_refunded', 'refunded')
 LIMIT 1
   FOR NO KEY UPDATE OF gc`

interface OwnGiftCard {
  fulfillment_method: string
  voided: boolean
  expired: boolean
  recipient: string
}

export interface GiftCardEmailPress {
  customerId: string
  requestId: string
  /** The route's Idempotency-Key: one per press. */
  pressKey: string | null
}

/** Answers `sent` and the outbox row's key to send now. Anything else is refused in the website's words. */
export async function sendGiftCardAgain(db: Db, ids: { orderId: string; giftCardId: string }, press: GiftCardEmailPress): Promise<{ answer: CustomerResendOutput; queued: string }> {
  if (!press.pressKey) throw new Error('gift_card.emailed was run without a key: its route must be idempotent.')
  const pressKey = press.pressKey
  const notFound = () => accountRefusal('NOT_FOUND', 'not_found', ACCOUNT_WORDS.giftCardNotFound)
  if (!isUuid(ids.orderId) || !isUuid(ids.giftCardId)) throw notFound()
  const key = giftCardByHandKey(ids.giftCardId, pressKey)

  return db.transaction(async (tx) => {
    const [card] = await tx.query<OwnGiftCard>(OWN_GIFT_CARD_SQL, [ids.giftCardId, ids.orderId, press.customerId])
    if (!card) throw notFound()
    if (card.fulfillment_method !== 'digital') throw accountRefusal('CONFLICT', 'not_emailed', ACCOUNT_WORDS.notEmailed)
    if (card.voided) throw accountRefusal('CONFLICT', 'voided', ACCOUNT_WORDS.voided)
    if (card.expired) throw accountRefusal('CONFLICT', 'expired', ACCOUNT_WORDS.expired)
    // L-A10, under the card's own lock: every email of this card today counts.
    const sent = await sentLately(tx, 'gift_card', ids.giftCardId, key, 0)
    if (sent.today >= RESEND_LIMITS.giftCardPerDay) throw accountRefusal('RATE_LIMITED', 'daily_limit', ACCOUNT_WORDS.giftCardDailyLimit)

    // Null: this press's email was queued already (its answer was lost and it was sent again under its key): still the one email.
    const written = await queueGiftCardByHand(tx, ids.giftCardId, ids.orderId, pressKey, card.recipient)
    if (written) {
      await audit.record(tx, {
        actorType: 'customer',
        actorId: press.customerId,
        action: 'gift_card.emailed',
        entityType: 'gift_card',
        entityId: ids.giftCardId,
        requestId: press.requestId,
        details: { channel: 'customer', key: pressKey, outboxKey: written, orderId: ids.orderId },
      })
    }
    return { answer: { status: 'sent' }, queued: key }
  })
}
