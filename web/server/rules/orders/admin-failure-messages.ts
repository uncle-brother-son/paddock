// Brief W48 item 1 (G-plan 4.1): the words of orders: a product line marked fulfilled (W53), moved word for word from
// the staff app's old
// functions as they were at W48. Each action that moved (W49 to W57) answers its refusals
// with these, so the screens' handling still works. Generated once by briefs/W48-logs/generate-words-files.py in the
// staff app repo and kept by hand from here on; server/rules/admin/words.test.ts holds this file to the old
// sentences (read from the old code with the TypeScript parser, pinned in testing/old-words.json), both ways. A sentence that takes a value is a
// function of it. Not here, on purpose (the same test holds that they stay out): the plumbing between Retool and
// the legacy routes ("returned an HTML page", "Unauthorized", "Missing required fields", "Internal server
// error", the fallbacks for an error with no words) and "saved but could not be read back", which one transaction
// can't leave.

export const ORDER_ADMIN_WORDS = {
} as const

/** The reasons each old function's own result type names, in its order. */
export const ORDER_ADMIN_REASONS = {
  setOrderLineItemFulfilled: ['not_found', 'not_a_product_line'],
} as const

/**
 * W53 (brief item 3; G-plan 4.2, level C): the words for the fulfilled tick's refusals. The old function had no
 * sentence at all (it answered a reason alone for a line that isn't there or isn't a product, and the screen said
 * "Failed to update fulfillment status"), and it checked nothing else, so none of these is an old sentence: they are
 * kept apart from ORDER_ADMIN_WORDS (server/rules/admin/words.test.ts holds that to the old code, both ways), and
 * server/rules/orders/admin.test.ts holds these.
 *  - `lineNotFound` and `notAProductLine` go with the two old reasons, which the staff app's function still answers
 *    as `updated: false` with the reason; the sentence now rides beside it.
 *  - `nothingToFulfil`: a product line that never had a fulfilment state (one written before products were tracked).
 *  - `lineRefunded`: the line has been refunded, so there is nothing left to hand over, or to take back.
 *  - `orderCancelled`: the order's payment failed, so none of it was sold.
 */
export const ORDER_ADMIN_NEW_WORDS = {
  lineNotFound: 'That line is no longer on the order. Reload the page and try again.',
  notAProductLine: "Only a product can be marked fulfilled. This line isn't one.",
  nothingToFulfil: "This line has nothing to hand over, so it can't be marked fulfilled or not fulfilled.",
  lineRefunded: "This line has been refunded, so it can't be marked fulfilled or not fulfilled.",
  orderCancelled: "This order's payment failed, so its items can't be marked fulfilled or not fulfilled.",
  lineChanged: 'The order changed while this was being saved, so nothing was changed. Reload the page and try again.',
} as const

/** The reasons the fulfilled tick refuses with (`details.reason`), by what the staff app's function makes of them. */
export const ORDER_FLAG_REASONS = {
  /** The old function's two: answered as `updated: false` with the reason, as before (now with the words beside it). */
  old: ['not_found', 'not_a_product_line'],
  /** New in W53: answered as `updated: false` with the reason and the words, which the screen shows. */
  refused: ['nothing_to_fulfil', 'line_refunded', 'order_cancelled', 'line_changed'],
} as const

/**
 * W53 (lead call L9; G-plan 2.4, "The store-credit-only own order has `payment_method` null"): how an order was paid,
 * in words, as the order list answers it (`payment_method_label`). One label for each value orders.payment_method can
 * hold (Q9's table). An order with no method recorded reads "Store credit" when store credit paid for it (every
 * store-credit-only order Add Guest wrote before W53, which recorded none), "Nothing to pay" when it cost nothing,
 * and has no label otherwise.
 */
export const ORDER_PAYMENT_METHOD_LABELS = {
  card: 'Card',
  reader: 'Card reader',
  cash: 'Cash',
  gift_card: 'Gift card',
  store_credit: 'Store credit',
  split: 'Split payment',
  nothingToPay: 'Nothing to pay',
} as const

/**
 * W104 (item 9): Ready to collect (orders/ready-to-collect.ts). Drafts for Wayne: there was no such press before.
 */
export const ORDER_READY_WORDS = {
  done: 'Marked ready. The customer will get an email in the next few minutes.',
  doneNoEmail: 'Marked ready. There is no email address to write to, so let the customer know yourself.',
  notFound: 'That order is no longer in the booking system. Reload the page.',
  alreadyReady: 'This order has already been marked ready to collect.',
  notPaid: "This order hasn't been paid for, so it can't be marked ready to collect.",
  nothingToCollect: 'This order has nothing to collect at the club.',
  alreadyCollected: 'Everything on this order has already been handed over.',
} as const

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * W91a (brief item 4; the lead's notes of 2 Dec, gap 4): an order's payment parts, in words (orders/order-detail.ts).
 * A card as the order confirmation email words it ("Visa •••• 4242", email/compose.ts), with its wallet in front
 * ("Apple Pay · Visa •••• 4242"); a gift card by its last four characters only, never its whole code (L12).
 */
export const ORDER_DETAIL_WORDS = {
  /** The order is gone (a held order closed by hand since the list was read). */
  notFound: 'That order is no longer in the booking system. Reload the page.',
  /** A card payment whose card the order doesn't hold (every order but a website one), by how it was taken, in the Paid By column's words. */
  card: 'Card',
  savedCard: 'Saved card',
  reader: 'Card reader',
  /** W29 (Q40): the membership's first payment, taken beside the order's own. */
  membershipOwnCard: "Card · the membership's own payment",
  giftCard: (last4: string) => `Gift card •••• ${last4}`,
  storeCredit: 'Store credit',
  cash: 'Cash',
  discount: (code: string | null) => (code ? `Discount code ${code}` : 'Discount'),
  passCredit: (count: number, pass: string | null) => `${plural(count, 'pass session')} from ${pass ?? 'a session pass'}`,
  membershipCredit: (count: number, plan: string | null) => `${plural(count, 'membership credit')} from ${plan ?? 'a membership'}`,
  addonCredit: (count: number, plan: string | null) => `${plural(count, 'add-on credit')} from ${plan ?? 'a membership'}`,
  /** A postage line with the method the order recorded. */
  postage: (method: 'standard' | 'express') => `Postage (${method === 'express' ? 'Express' : 'Standard'})`,
} as const
