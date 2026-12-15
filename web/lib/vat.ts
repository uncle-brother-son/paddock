// Brief W94b (WQ258a, WQ263): the club's VAT facts, in one place for the receipts' words (lib/confirmation/words.ts) and
// the Worker's VAT figure (server/rules/orders/vat.ts). A constant, not a setting: both change only with the law or
// the club's registration, and a change here changes every receipt at once, those of past sales included (the rate
// is not kept with each sale).

/** The club's VAT registration number, under its name and address on every receipt. */
export const VAT_NUMBER = 'GB510107360'

/**
 * Every price the club charges includes VAT at this rate: sessions, memberships, passes, events, add-ons, shop items
 * and postage. A gift card sold carries none (VAT is due when it is spent).
 */
export const VAT_RATE_PERCENT = 20
