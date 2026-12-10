// W90b: what the checkout asks of Stripe in the browser, as a seam: the real one is lib/checkout/stripe.ts (Stripe.js);
// a story or a test gives its own. Card details only ever go from Stripe's own fields to Stripe (W89a plan L8, WQ152):
// the page holds no card number, expiry or security code, and never sees one.
//
// The page uses Stripe three ways:
//  - a card typed in: Stripe's split fields (number, expiry, security code) mounted in the page's own boxes, confirmed
//    with the page's Name on card and Postcode (`confirmCard`);
//  - the customer's saved card: the Worker puts it on the payment, and the page confirms it as it is (`confirmSavedCard`),
//    with Stripe's 3D Secure window if the bank asks;
//  - Apple Pay or Google Pay (WQ128): Stripe's own wallet button in Pay Now's place (`mountWallet`). W90d3: each
//    wallet's button is made as soon as a card is asked for, unseen, and the wallet is offered only while that button
//    itself says its wallet can be used here (`onShown`); chosen, the same button is what shows, and if it then draws
//    nothing it says so too, and the page goes back to a card.
// Whatever Stripe answers, the page then asks the Worker how the payment ended (settle), which reads Stripe itself: the
// page never takes Stripe.js's word for a payment.

export type CardFieldName = 'cardNumber' | 'cardExpiry' | 'cardCvc'

/** A card field as Stripe reports it: empty, well-formed and whole, and its own words when what is typed is wrong. */
export type CardFieldChange = { empty: boolean; complete: boolean; error: string | null }

/**
 * How Stripe's fields are drawn, read from the site's tokens where they mount (the text style and colours of the box
 * they sit in), so they follow the theme the checkout is drawn in. `fontSource`: the site's own font file for Stripe's
 * frame to load (null: the fallback families).
 */
export type FieldLook = {
  fontFamily: string
  fontSize: string
  fontWeight: string
  /** The box's `font-variant-numeric` (W92x: lining and proportional, from the site's root). */
  fontVariantNumeric: string
  color: string
  placeholderColor: string
  fontSource: { family: string; src: string; weight: string } | null
}

export type CardFieldOptions = {
  /** The prompt inside the empty field (Figma's: "Card number"). */
  placeholder: string
  look: FieldLook
  /** Stripe has drawn the field (until then the box shows the prompt itself). */
  onReady: () => void
  onChange: (change: CardFieldChange) => void
  onFocus: (focused: boolean) => void
}

/**
 * A field once mounted. `unmount` takes it away (the box is gone, or another way to pay is chosen). `restyle` (WQ252)
 * gives a field already in the page its box's look again: the words are 16px under 768px wide and 14 from there, and
 * the window can cross that width while a card is being typed. What is typed stays.
 */
export type MountedField = { focus: () => void; unmount: () => void; restyle: (look: FieldLook) => void }

/** What the Worker's order answer gives to confirm: a PaymentIntent, or (W89d) a SetupIntent that only saves the card. */
export type PaymentToConfirm = { kind: 'payment' | 'setup'; clientSecret: string }

/** The card's own two fields the page holds (Name on card, Postcode; the country is GB). */
export type CardBilling = { name: string; postcode: string }

/**
 * What Stripe.js answered. The page settles whatever this says. `cardWords`: Stripe's own words for a card it refused
 * or couldn't read ("Your card was declined."), shown under the card fields; null when it went through, when the
 * customer gave up, or when there are no words of the card's own.
 *
 * W92h: `setupIntentId`, a card-save's id ("seti_...") whenever Stripe was asked to confirm one, whatever it answered:
 * the id in Stripe's answer, else the one the client secret starts with (lib/checkout/stripe.ts, `setupIntentIdOf`). The
 * account's Update card and Add card give it to the Worker, which reads Stripe itself to learn how the card-save ended.
 * Left out for a payment, and when nothing was given to Stripe at all.
 */
export type StripeOutcome = { cardWords: string | null; setupIntentId?: string }

export type WalletKind = 'apple_pay' | 'google_pay'

/** Apple Pay's recurring request for a membership (W89d: the plan, what it costs each month or year, from when). */
export type RecurringRequest = {
  /** The plan's name. */
  description: string
  /** The regular amount, in pence. */
  amount: number
  every: 'month' | 'year'
  /** The first renewal, a London date ("2026-12-12"). */
  from: string
  /** Where the customer manages it (an absolute address). */
  manageAt: string
}

/** The wallet's sheet once the customer has agreed to pay in it. */
export type WalletSheet = {
  /** Stripe checks what the wallet gave it. False (with its words, if any): the sheet has closed and nothing can be confirmed. */
  submit: () => Promise<{ ok: true } | { ok: false; message: string | null }>
  confirm: (payment: PaymentToConfirm) => Promise<StripeOutcome>
  /** Closes the sheet as failed: the order wasn't placed, so there is nothing for it to pay. */
  failed: () => void
}

export type WalletOptions = {
  wallet: WalletKind
  /** `payment`: the sheet shows `amount` (pence). `setup`: a membership with nothing to pay today (the card is only saved). */
  mode: 'payment' | 'setup'
  amount: number
  /** The card is kept for a membership's renewals (the Worker asks the same of its payment). */
  keepCard: boolean
  /** As tall as Pay Now, in pixels, with its corners (a CSS length, the token's). */
  height: number
  radius: string
  /** Read when the button is pressed, so it is today's figures. */
  recurring: () => RecurringRequest | null
  /**
   * W90d3: whether this is the button on show now (its wallet is the way to pay chosen, so it is in Pay Now's place),
   * read each time the button is looked at. Only a button on show is ever given up on for drawing nothing.
   */
  chosen: () => boolean
  /**
   * The button was pressed. Answered at once (Stripe allows a second): true opens the wallet's sheet, false doesn't
   * (the page has problems to show first, as Pay Now does).
   */
  onPress: () => boolean
  /** The customer agreed to pay in the sheet. */
  onConfirm: (sheet: WalletSheet) => void
  /** The customer closed the sheet without paying. */
  onCancel: () => void
  /**
   * W90d3: what the button says of itself, each time that changes. True: this very element says its wallet can be
   * used here. False: it says the wallet can't be used here, it failed to load, it said nothing at all in time, or,
   * on show (`chosen`) and on screen, it drew nothing. Until the first call nothing is known. This is the only thing
   * the page goes by: a wallet is offered while its own button says true, so the button that answers is the button
   * that pays; and a wallet being paid with whose button says false gives way to a card.
   */
  onShown: (shown: boolean) => void
  /**
   * W92h: the page's own address (a path), where Stripe would send the customer back were a redirect ever asked for
   * (never, for a card). Left out, the checkout's.
   */
  returnTo?: string
}

/** The wallet button once mounted. `setAmount`: the sheet's figure follows the quote. */
export type MountedWallet = { setAmount: (amount: number) => void; unmount: () => void }

export interface PaymentSeam {
  /** Whether Stripe can be used at all: its key is set and its script loaded. */
  ready: () => Promise<boolean>
  mountCardField: (field: CardFieldName, container: HTMLElement, options: CardFieldOptions) => MountedField
  confirmCard: (payment: PaymentToConfirm, billing: CardBilling) => Promise<StripeOutcome>
  confirmSavedCard: (payment: PaymentToConfirm) => Promise<StripeOutcome>
  /**
   * A wallet's own button, made in `container` (W90d3: as soon as a card is asked for, unseen until its wallet is
   * chosen). There is no separate question about which wallets a device has: each button says so itself (`onShown`).
   */
  mountWallet: (container: HTMLElement, options: WalletOptions) => MountedWallet
}
