import { fontOf, saidName, toastSaid, toastSaysNow } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe, type FakeStripe, type FakeStripeScript } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type {
  CustomerCardSaveOutput,
  CustomerCardSetupOutput,
  CustomerDashboardOutput,
  CustomerMembership,
  CustomerMembershipsOutput,
  CustomerPaymentRetryFigures,
  CustomerPaymentRetryOutput,
  CustomerPaymentRetryQuote,
} from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'
import type { AccountAsks } from '@/lib/account/api'
import type { PayCard } from '@/lib/account/card-pay'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { PaymentSeam, WalletKind, WalletOptions } from '@/lib/checkout/payment-seam'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountDashboard } from './AccountDashboard'
import { AccountDetails } from './AccountDetails'
import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { answered, SAMPLE_ACCOUNT_PICTURES } from './sample-bookings'
import { EVERY_ATTENTION, FULL_DASHBOARD, FULL_SECTIONS } from './sample-dashboard'
import { NO_PAYMENTS } from './sample-membership-payments'
import { ACTIVE, ONE_ACTIVE, PAYMENT_FAILED, WAITING_PAYMENT_DUE } from './sample-memberships'
import {
  CARD_CONFIRMED,
  CARD_DECLINED,
  CARD_NOT_CONFIRMED,
  CARD_NOT_FOUND,
  CARD_NOT_REUSABLE,
  CARD_SAVED,
  CARD_SAVED_CONFIRMING,
  CARD_SETUP,
  CARD_TRY_AGAIN,
  CARDS_OFF,
  NO_WRITES,
  PAID,
  PAID_ALREADY,
  PAID_UPDATING,
  PAY_BANK_CONFIRMATION,
  PAY_CARD_NOT_READY,
  PAY_CONFIRMING,
  PAY_DECLINED,
  PAY_FIGURES_CHANGED_BARE,
  PAY_NO_SAVED_CARD,
  PAY_QUOTE,
  PAY_QUOTE_BANK_CONFIRMATION,
  PAY_QUOTE_CARD_NOT_MOVED,
  PAY_QUOTE_CARD_NOT_READY,
  PAY_QUOTE_NO_CARD,
  PAY_QUOTE_NOTHING_TO_PAY,
  PAY_QUOTE_STILL_CONFIRMING,
  PAYMENTS_OFF,
} from './sample-writes'

// W92h: Update card and Add card (Figma 02 Designs - Stage 1: Update card 1399:38281, on a phone 1177:20641; Add card
// 1399:38309, on a phone 1180:24257), the one popup (CardPopup) opened from each place that offers it: Personal info's
// Replace card and Add card, the Membership card's Update card, the Dashboard's Card expiring and failed payment. The
// card's fields and the ways to give a card are the checkout's own PaymentMethods. Stripe is the checkout stories' fake
// (components/checkout/sample-payment.ts) and the story's Worker answers at once with the samples
// (components/account/sample-writes.ts): a save that goes through moves its reads on (the new card on Personal info, on
// each membership and on the Dashboard), as the Worker's own would. No payment is taken by saving a card.
//
// Not drawn: every state but the two popups as they open (the fields' words, the bank's, the Worker's refusals, a wallet
// chosen, hidden or gone, the toasts but "Card replaced", the popup at 320). The phone frames differ: Update card's
// draws the desktop row of ways squeezed, Add card's the checkout's phone layout; both are built as the checkout's (the
// W92h report asks).
//
// W92i (WQ224): opened for a membership whose renewal failed (the failing Membership card, the Dashboard's failed
// payment), the popup also offers to pay it: "Save card and pay £45" with a new card, "Pay £45" with the saved one
// (WQ227, W92i2: the saved card, when it can pay, is the one chosen as the popup opens; New Card is second).
// Figma draws none of it (the stories below "Paying a failed renewal" are all drafts). The story's Worker holds the
// failed renewal (what is owed, and the saved card it would be taken from) and answers its quote and its payment as
// things stand, as the real one does: a payment for other figures than it would quote is refused with the new ones, and
// one that goes through makes the membership active again on the pages' next read. A story says what it answers first
// when that isn't how things stand (a decline, 3D Secure, no answer).

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const REJOIN = '/memberships-and-passes#memberships'

/** A customer with no membership (the menu has none: Apple Pay is told of no renewal, and nothing is read for it). */
const NOT_A_MEMBER: AccountSection[] = ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences']
/** A member: Personal info reads the memberships when the popup first opens (what Apple Pay is told of the renewals). */
const MEMBER: AccountSection[] = FULL_SECTIONS

/** The frame asked again who is signed in (a login the Worker won't take): the stories count it. */
const CHECK = fn<Account['check']>()

const signedIn = (sections: AccountSection[]): Account => ({
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections } },
  check: CHECK,
  logOut: fn(async () => {}),
})

/** Figma's Personal info sample: Visa •••• 1234, expiring 08/28. */
const DETAILS: CustomerDetailsOutput = {
  firstName: 'Bob',
  lastName: 'Test',
  email: 'bob@gmail.com',
  phone: '07700 900123',
  dateOfBirth: '1990-01-01',
  address: { line1: '12 Market Street', line2: null, city: 'Hebden Bridge', postcode: 'HX7 6AA' },
  savedCard: { brand: 'visa', last4: '1234', expMonth: 8, expYear: 2028 },
  storeCredit: '0.00',
  emailChangeStuck: false,
}
const NO_CARD: CustomerDetailsOutput = { ...DETAILS, savedCard: null }

/**
 * A member whose next renewal is years ahead, so the day Apple Pay is given is the renewal's own whenever the story is
 * run (a renewal day already gone by is given as today: lib/account/card.test.ts).
 */
const RENEWING: CustomerMembership = { ...ACTIVE, nextPayment: { amount: '45.00', on: '2031-01-12' } }

function done<Answer>(answer: Answer): AccountWrite<Answer> {
  return { kind: 'done', answer }
}
const NO_ANSWER = { kind: 'no_answer' } as const

/** What a story's Worker and Stripe do. */
type Script = {
  stripe?: FakeStripeScript
  details?: CustomerDetailsOutput
  memberships?: CustomerMembershipsOutput
  dashboard?: CustomerDashboardOutput
  /** What the first press answers, in order (the last again): a card-save's client secret, unless said. */
  setup?: readonly AccountWrite<CustomerCardSetupOutput>[]
  /**
   * What the save answers, in order (the last again): the card saved, unless said. `'lost'`: the Worker saved the card
   * and its answer never came.
   */
  save?: readonly (AccountWrite<CustomerCardSaveOutput> | 'lost')[]
  /**
   * W92i2 (the batch 3 review's S1): a card saved leaves its move of the membership still to be confirmed by Stripe (a
   * card step open): the Worker takes no payment from it, and names no amount, until the story says the move is done
   * (`cardStepDone`).
   */
  stepOpen?: boolean
  /**
   * W92i: the failed renewal as the Worker holds it when the story starts: £45 owed, to be taken from Visa •••• 1234,
   * unless said (`card: null`: no card is saved; W92i2, `settingUp`: a save of that card is still in hand).
   */
  renewal?: Partial<Renewal>
  /** W92i: what the quote answers first, in order; after them (and unless said) the Worker answers as things stand (`quoteNow`). */
  quote?: readonly AccountWrite<CustomerPaymentRetryQuote>[]
  /**
   * W92i: what the payment answers first, in order; after them (and unless said) the Worker answers as things stand
   * (`payNow`). `'lost'`: the Worker took the payment and its answer never came.
   */
  pay?: readonly (AccountWrite<CustomerPaymentRetryOutput> | 'lost')[]
  /** The save, the memberships' read, the quote or the payment waits until the story lets it go (`held.answer`). */
  hold?: 'save' | 'memberships' | 'quote' | 'pay'
}

/**
 * W92i: a failed renewal as the story's Worker holds it: what is owed (null once paid) and the saved card it would be
 * taken from (null: none saved). W92i2 (S1), `settingUp`: that card's move of the membership is still to be confirmed
 * by Stripe (a card step open), so it can't be charged yet.
 */
type Renewal = { owed: string | null; card: PayCard | null; settingUp: boolean }

/** The story's Worker and Stripe as they stand: made afresh before each story (`fresh`). */
const world: {
  stripe: FakeStripe
  /** What each wallet's own button was made with (what Apple Pay is told, the page's address for Stripe). */
  walletOptions: Partial<Record<WalletKind, WalletOptions>>
  details: CustomerDetailsOutput
  memberships: CustomerMembershipsOutput
  dashboard: CustomerDashboardOutput
  renewal: Renewal
} = { stripe: fakeStripe(), walletOptions: {}, details: DETAILS, memberships: ONE_ACTIVE, dashboard: FULL_DASHBOARD, renewal: { owed: null, card: null, settingUp: false } }

/** Stripe as the pages are given it: the story's own fake, whichever story is on. */
const SEAM: PaymentSeam = {
  ready: () => world.stripe.ready(),
  mountCardField: (field, container, options) => world.stripe.mountCardField(field, container, options),
  confirmCard: (payment, billing) => world.stripe.confirmCard(payment, billing),
  confirmSavedCard: (payment) => world.stripe.confirmSavedCard(payment),
  mountWallet: (container, options) => {
    world.walletOptions[options.wallet] = options
    return world.stripe.mountWallet(container, options)
  },
}

const DETAILS_READ = fn<AccountAsks['details']>()
const MEMBERSHIPS_READ = fn<AccountAsks['memberships']>()
/** W94a: the Membership page's payments (none here); read again once a failed renewal is paid. */
const PAYMENTS_READ = fn<AccountAsks['membershipPayments']>()
const DASHBOARD_READ = fn<AccountAsks['dashboard']>()
const SETUP_CALL = fn<AccountWrites['cardSetup']>()
const SAVE_CALL = fn<AccountWrites['cardSave']>()
const QUOTE_CALL = fn<AccountWrites['paymentRetryQuote']>()
const PAY_CALL = fn<AccountWrites['paymentRetry']>()
const WRITES: AccountWrites = { ...NO_WRITES, cardSetup: SETUP_CALL, cardSave: SAVE_CALL, paymentRetryQuote: QUOTE_CALL, paymentRetry: PAY_CALL }

/** An answer the story gives when it is ready (to see the page while it is on its way). */
const held: { answer: () => void } = { answer: () => {} }

/**
 * W92i: the Worker's quote for the failed renewal as things stand: nothing once it is paid; with no card saved, one only
 * a card saved now can pay. W92i2 (S1): with a save in hand (the saved card still being set up), that card named as
 * not ready and no amount (no second save is offered).
 */
function quoteNow(): CustomerPaymentRetryQuote {
  const { owed, card, settingUp } = world.renewal
  if (owed === null) return PAY_QUOTE_NOTHING_TO_PAY
  if (card === null) return { ...PAY_QUOTE_NO_CARD, amount: owed }
  return settingUp ? { ...PAY_QUOTE_CARD_NOT_READY, card } : { ...PAY_QUOTE, amount: owed, card }
}

/** W92i2 (S1): Stripe's move of the membership to the saved card is done: the card can be charged from now on. */
function cardStepDone() {
  world.renewal = { ...world.renewal, settingUp: false }
}

/** W92i: the renewal is paid: the Worker's reads show the membership active again, and no failed payment to see to. */
function renewalNowPaid() {
  world.renewal = { ...world.renewal, owed: null }
  const paid = (membership: CustomerMembership): CustomerMembership =>
    membership.paymentFailed ? { ...membership, status: 'active', paymentFailed: null, creditsResetOn: ACTIVE.creditsResetOn, sessionCredits: ACTIVE.sessionCredits, offers: { cancel: true } } : membership
  world.memberships = { memberships: world.memberships.memberships.map(paid) }
  world.dashboard = { ...world.dashboard, memberships: world.dashboard.memberships.map(paid), attention: world.dashboard.attention.filter((item) => item.kind !== 'payment_failed') }
}

/**
 * W92i: the Worker's answer to a payment as things stand (R7): taken only when the figures sent back are the ones it
 * would quote now (the amount owed, from the saved card); for any others, refused with the figures as they now are.
 * W92i2 (S1): while the saved card is still being set up (R4), refused before the figures are looked at, as the
 * Worker's own is.
 */
function payNow(confirmed: CustomerPaymentRetryFigures): AccountWrite<CustomerPaymentRetryOutput> {
  const { owed, card, settingUp } = world.renewal
  if (owed === null) return done(PAID_ALREADY)
  if (card === null) return PAY_NO_SAVED_CARD
  if (settingUp) return PAY_CARD_NOT_READY
  if (confirmed.amount !== owed || confirmed.card.brand !== card.brand || confirmed.card.last4 !== card.last4) return { ...PAY_FIGURES_CHANGED_BARE, quote: quoteNow() }
  renewalNowPaid()
  return done({ ...PAID, amount: owed, card })
}

/**
 * The card is saved: the Worker's reads show it from now on (no payment is taken, so a failed payment stays failed).
 * W92i2 (S1), `stepOpen`: its move of the membership is still to be confirmed by Stripe.
 */
function cardNowSaved(card: CustomerCardSaveOutput['card'], stepOpen = false) {
  const saved = { brand: card.brand, last4: card.last4 }
  const withCard = (membership: CustomerMembership): CustomerMembership => (membership.status === 'ended' ? membership : { ...membership, card: saved })
  // W92i: and it is the card a failed renewal would now be taken from (W92i2: once it is set up).
  world.renewal = { ...world.renewal, card: saved, settingUp: stepOpen }
  world.details = { ...world.details, savedCard: card }
  world.memberships = { memberships: world.memberships.memberships.map(withCard) }
  world.dashboard = {
    ...world.dashboard,
    memberships: world.dashboard.memberships.map(withCard),
    // A card just saved is not expiring; a failed payment is still owed.
    attention: world.dashboard.attention.filter((item) => item.kind !== 'card_expiring').map((item) => (item.kind === 'payment_failed' ? { ...item, card: saved } : item)),
    info: { ...world.dashboard.info, card: saved },
  }
}

/** Before each story: the Worker and Stripe as the story says. */
const fresh =
  (script: Script = {}) =>
  () => {
    world.stripe = fakeStripe({ card: CARD_CONFIRMED, wallet: CARD_CONFIRMED, ...script.stripe })
    world.walletOptions = {}
    world.details = script.details ?? DETAILS
    world.memberships = script.memberships ?? ONE_ACTIVE
    world.dashboard = script.dashboard ?? FULL_DASHBOARD
    world.renewal = { owed: '45.00', card: { brand: 'visa', last4: '1234' }, settingUp: false, ...script.renewal }
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })
    CHECK.mockReset()
    CHECK.mockImplementation(async () => ({ status: 'signed_out' }))

    DETAILS_READ.mockReset()
    DETAILS_READ.mockImplementation(async () => ({ kind: 'answer', answer: world.details }))
    MEMBERSHIPS_READ.mockReset()
    MEMBERSHIPS_READ.mockImplementation(async () => {
      if (script.hold === 'memberships') await gate
      return { kind: 'answer', answer: world.memberships }
    })
    DASHBOARD_READ.mockReset()
    DASHBOARD_READ.mockImplementation(async () => ({ kind: 'answer', answer: world.dashboard }))
    PAYMENTS_READ.mockReset()
    PAYMENTS_READ.mockImplementation(answered(NO_PAYMENTS))

    const setups = script.setup ?? [done(CARD_SETUP)]
    let setupTurn = 0
    SETUP_CALL.mockReset()
    SETUP_CALL.mockImplementation(async () => setups[Math.min(setupTurn++, setups.length - 1)] ?? NO_ANSWER)

    const saves = script.save ?? [done(CARD_SAVED)]
    let saveTurn = 0
    SAVE_CALL.mockReset()
    SAVE_CALL.mockImplementation(async () => {
      const step = saves[Math.min(saveTurn++, saves.length - 1)] ?? NO_ANSWER
      if (script.hold === 'save') await gate
      if (step === 'lost') {
        cardNowSaved(CARD_SAVED.card, script.stepOpen)
        return NO_ANSWER
      }
      if (step.kind === 'done') cardNowSaved(step.answer.card, script.stepOpen)
      return step
    })

    // W92i: the failed renewal's quote and its payment: what the story says first, then as things stand.
    const quotes = [...(script.quote ?? [])]
    QUOTE_CALL.mockReset()
    QUOTE_CALL.mockImplementation(async () => {
      const said = quotes.shift()
      if (script.hold === 'quote') await gate
      return said ?? done(quoteNow())
    })
    const pays = [...(script.pay ?? [])]
    /** Payments taken whose answer never came, by their press key: the same press again is answered with what was done. */
    const lost = new Map<string, CustomerPaymentRetryOutput>()
    PAY_CALL.mockReset()
    PAY_CALL.mockImplementation(async (_login, key, _membershipId, confirmed) => {
      const before = lost.get(key)
      if (before) return done(before)
      const said = pays.shift()
      if (script.hold === 'pay') await gate
      if (said === 'lost') {
        const took = payNow(confirmed)
        if (took.kind === 'done') lost.set(key, took.answer)
        return NO_ANSWER
      }
      return said ?? payNow(confirmed)
    })
  }

/** The account's layout with the customer's menu. */
function Page({ sections, children }: { sections: AccountSection[]; children: ReactNode }) {
  return (
    <AccountContext value={signedIn(sections)}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell>{children}</AccountShell>
      </main>
    </AccountContext>
  )
}

const meta = {
  title: 'Account/Card',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/details' } } },
  args: { children: null },
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

type Device = 'desktop' | 'mobile' | 'w320' | 'w375'

/** The three pages that open the popup, each at its own address (the address Stripe is given for a wallet's return). */
const PAGES = {
  details: { pathname: '/account/details', page: <AccountDetails token={TOKEN} ask={DETAILS_READ} askMemberships={MEMBERSHIPS_READ} writes={WRITES} cardSeam={SEAM} /> },
  // W94a: no payments, so the page is as before.
  membership: { pathname: '/account/membership', page: <AccountMembership token={TOKEN} rejoinAddress={REJOIN} ask={MEMBERSHIPS_READ} askPayments={PAYMENTS_READ} writes={WRITES} cardSeam={SEAM} /> },
  dashboard: { pathname: '/account', page: <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={DASHBOARD_READ} writes={WRITES} cardSeam={SEAM} /> },
} as const

const on = (where: keyof typeof PAGES, device: Device = 'desktop', sections: AccountSection[] = where === 'details' ? NOT_A_MEMBER : MEMBER) => ({
  render: () => <Page sections={sections}>{PAGES[where].page}</Page>,
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: PAGES[where].pathname } } },
  globals: { viewport: { value: device, isRotated: false } },
})

// ---------------------------------------------------------------------------------------------------------------------
// What the plays measure and press

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const round = (...numbers: number[]): number[] => numbers.map((number) => Math.round(number))
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
/** Waits until the words' own font is in: a line that wraps, or a button's width, is measured in that font. */
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const noSideways = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
/** Long enough for each wallet's button to have said whether it is here (the fake says at once). */
const stripeHasSaid = () => new Promise((soon) => setTimeout(soon, 150))

const popupOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-card-popup="popup"]') as HTMLElement
const partOf = (popup: HTMLElement, name: string): HTMLElement | null => popup.querySelector<HTMLElement>(`[data-card-popup="${name}"]`)
const modalOf = (popup: HTMLElement): HTMLElement => partOf(popup, 'modal') as HTMLElement
/** The popup's parts top to bottom: its header, Update card's line, the ways to give a card, a notice, the buttons. */
const partsOf = (popup: HTMLElement): HTMLElement[] => [...modalOf(popup).children].filter((part): part is HTMLElement => part instanceof HTMLElement)
const partNames = (popup: HTMLElement): (string | null)[] => partsOf(popup).map((part) => part.getAttribute('data-card-popup'))
const noticeOf = (popup: HTMLElement): string | null => partOf(popup, 'notice')?.textContent ?? null
/** The ways to give a card that are offered, in order, and the one chosen. */
const waysOf = (popup: HTMLElement): string[] => [...popup.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((radio) => radio.value)
const chosenWay = (popup: HTMLElement): string | null => popup.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value ?? null
/** The card's fields, by the words each shows while empty. */
const fieldsOf = (popup: HTMLElement): string[] => [...popup.querySelectorAll<HTMLInputElement>('[data-checkout-card-fields] input')].map((input) => input.placeholder)
const errorsOf = (popup: HTMLElement): (string | null)[] => [...popup.querySelectorAll('[data-field-error]')].map((error) => error.textContent)
const saveButton = (popup: HTMLElement): HTMLElement => within(popup).getByRole('button', { name: 'Save card' })
/** W92i: the popup's main button by its words while it offers a payment ("Save card and pay £45", "Pay £45"). */
const mainButton = (popup: HTMLElement, name: string): HTMLElement => within(popup).getByRole('button', { name: saidName(name) })
/** W92i: what the popup offers of the failed renewal: `asking` while its quote is read, then `pay` or `none`; null when it wasn't opened for one. */
const offerOf = (popup: HTMLElement): string | null => partOf(popup, 'buttons')?.getAttribute('data-offer') ?? null
/** W92i: once the quote has been read. */
const quoteRead = (popup: HTMLElement, offer: 'pay' | 'none') => waitFor(() => expect(offerOf(popup)).toBe(offer))
/** W92i: the line above the buttons that says what the press takes, and from which card. */
const confirmOf = (popup: HTMLElement): string | null => partOf(popup, 'confirm')?.textContent ?? null
/** What a screen reader hears of the main button while it shows its ring. */
const busyWords = (popup: HTMLElement): (string | null)[] => [...popup.querySelectorAll('[data-card-popup="save-place"] [data-busy-note]')].map((busy) => busy.textContent)
/** The card's Expiry and Security code boxes: whether one stands above the other, and how wide each is. */
const expiryAndCode = (popup: HTMLElement): { stacked: boolean; widths: number[] } => {
  const [expiry, code] = ['cardExpiry', 'cardCvc'].map((field) => box(popup.querySelector(`[data-stripe-field="${field}"]`) as HTMLElement)) as [DOMRect, DOMRect]
  return { stacked: code.top >= expiry.bottom, widths: round(expiry.width, code.width) }
}
/**
 * How wide a field's prompt is, in the field's own font (a prompt wider than its field is cut off). Each part of the
 * font on its own: the computed `font` shorthand is empty once the figures are set (tabular), and the probe would then
 * measure in the page's default font.
 */
const promptWidth = (input: HTMLInputElement): number => {
  const [probe, style] = [document.createElement('span'), getComputedStyle(input)]
  const { fontFamily, fontSize, fontWeight, fontStyle, fontStretch, fontVariantNumeric, fontFeatureSettings, letterSpacing } = style
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'nowrap', fontFamily, fontSize, fontWeight, fontStyle, fontStretch, fontVariantNumeric, fontFeatureSettings, letterSpacing })
  probe.textContent = input.placeholder
  document.body.appendChild(probe)
  const width = box(probe).width
  probe.remove()
  return width
}
/** Stripe's three fields (the fake's) whose prompt doesn't fit in its box, each with the prompt's width and the room it has. */
const cutOffPrompts = (popup: HTMLElement): string[] =>
  [...popup.querySelectorAll<HTMLInputElement>('[data-fake-stripe]')].filter((input) => promptWidth(input) > input.clientWidth).map((input) => `${input.placeholder}: ${Math.ceil(promptWidth(input))} in ${input.clientWidth}`)
const cardSection = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-account-section="card"]') as HTMLElement
/** The saved card's lines on Personal info ("Visa •••• 1234", "Expires 08/28"); null with none. */
const savedCardOf = (canvasElement: HTMLElement): (string | null)[] | null => {
  const card = cardSection(canvasElement).querySelector('[data-saved-card]')
  return card ? [...card.querySelectorAll('p')].map((line) => line.textContent) : null
}

/** Presses what opens the popup (by its name) and gives the popup once its fields are there. */
async function opened(canvasElement: HTMLElement, name: string): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name: saidName(name) })
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await within(popup).findByRole('textbox', { name: 'Name on card' })
  await fontIn(within(popup).getByRole('heading', { level: 2 }))
  return popup
}

/** A whole card typed into Stripe's fields (the fake's), with the page's own Name on card and Postcode. */
async function typeCard(popup: HTMLElement) {
  const inside = within(popup)
  await userEvent.type(await inside.findByRole('textbox', { name: 'Card number' }), '4242 4242 4242 4242')
  await userEvent.type(inside.getByRole('textbox', { name: 'Expiry (MM/YY)' }), '12 / 34')
  await userEvent.type(inside.getByRole('textbox', { name: 'Security code' }), '123')
  await userEvent.type(inside.getByRole('textbox', { name: 'Name on card' }), 'Bob Test')
  await userEvent.type(inside.getByRole('textbox', { name: 'Postcode' }), 'HX7 6AA')
}

/** A card typed and Save card pressed. */
async function saveTyped(popup: HTMLElement) {
  await typeCard(popup)
  await userEvent.click(saveButton(popup))
}

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, top: number | 'middle') =>
  waitFor(
    () => {
      const at = top === 'middle' ? (window.innerHeight - box(popup).height) / 2 : top
      expect(Math.abs(box(popup).top - at)).toBeLessThan(1)
    },
    { timeout: 3000 }
  )

/** Slid shut: hidden, and what it held gone (Stripe's fields with whatever was typed, the wallets' buttons). */
const slidAway = async (popup: HTMLElement) =>
  waitFor(
    () => {
      expect(getComputedStyle(popup).visibility).toBe('hidden')
      expect(partOf(popup, 'methods')).toBeNull()
    },
    { timeout: 3000 }
  )

/** The toast, in from the window's top right (WQ210): 405 wide, 12 from the top and right; on a phone 12 from each side. */
const toastAt = async (canvasElement: HTMLElement, tone: 'success' | 'info' | 'error', device: 'desktop' | 'mobile') => {
  const toast = canvasElement.querySelector(`[data-toast="${tone}"]`) as HTMLElement
  const at = device === 'desktop' ? [1440 - 12 - 405, 405, 12] : [12, 390 - 24, 12]
  await waitFor(() => expect(round(box(toast).left, box(toast).width, box(toast).top)).toEqual(at), { timeout: 3000 })
}

/** A wallet's own button (the fake's), once its wallet is chosen and the button is in Save card's place. */
const walletButton = (popup: HTMLElement, wallet: WalletKind): Promise<HTMLElement> =>
  waitFor(() => {
    const button = popup.querySelector<HTMLElement>(`[data-card-popup="save-place"] [data-wallet-button="${wallet}"][data-wallet-chosen] [data-fake-wallet="${wallet}"]`)
    if (!button) throw new Error(`${wallet}: its button is not in Save card's place`)
    return button
  })

/**
 * A wallet's button as it is kept until its wallet is chosen (the checkout's WalletButton): in the popup, unseen, a
 * pixel high and out of reach; fixed to the popup's top edge (the popup's `translate` makes it the place its fixed parts
 * are fixed to), which is in the window once the popup has risen, so Stripe's frame is drawn before its wallet is chosen.
 */
const keptUnseen = async (popup: HTMLElement, wallet: WalletKind) => {
  const holder = popup.querySelector<HTMLElement>(`[data-wallet-button="${wallet}"]`) as HTMLElement
  await expect(holder).not.toHaveAttribute('data-wallet-chosen')
  await expect(holder.inert).toBe(true)
  await expect(holder).not.toBeVisible()
  const [place, whole] = [box(holder), box(popup)]
  await expect([getComputedStyle(holder).position, ...round(place.top - whole.top, place.height, place.left - whole.left, place.width)]).toEqual(['fixed', 0, 1, 0, Math.round(whole.width)])
  await expect(place.top >= 0 && place.bottom <= window.innerHeight).toBe(true)
}

const UPDATE_LINE = 'Your new card will be used for your orders and all your membership renewals.'
const SECURE = 'All payments are secure and encrypted.'
const FIELDS = ['Card number', 'Expiry (MM/YY)', 'Security code', 'Name on card', 'Postcode']

/**
 * The popup as both desktop frames draw it, under its header: 576 wide in the middle of the window, 16 inside, its parts
 * 32 apart; the checkout's ways to give a card (the note, 16, the row of Card, Apple Pay and Google Pay with Card
 * chosen, 16, the card's five fields); Save card and Cancel the popup's width less 32, 8 apart, 16 from its foot.
 */
async function drawnOnDesktop(popup: HTMLElement, parts: string[]) {
  const modal = modalOf(popup)
  await risen(popup, 'middle')
  await expect(round(box(modal).left, box(modal).width)).toEqual([(1440 - 576) / 2, 576])
  await expect(getComputedStyle(modal).borderTopLeftRadius).toBe('4px')
  await expect(partNames(popup)).toEqual([null, ...parts])
  const all = partsOf(popup)
  const [header, buttons] = [all[0] as HTMLElement, all.at(-1) as HTMLElement]
  await expect(round(box(header).top - box(modal).top, box(header).left - box(modal).left, box(header).width, box(header).height)).toEqual([16, 16, 544, 12])
  await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual(parts.map(() => 32))
  await expect(Math.round(box(modal).bottom - box(buttons).bottom)).toBe(16)

  const methods = partOf(popup, 'methods') as HTMLElement
  await expect(methods.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-methods', 'desktop')
  const [note, row, fields] = [within(methods).getByText(SECURE), methods.querySelector('[data-checkout-methods-row]') as HTMLElement, methods.querySelector('[data-checkout-card-fields]') as HTMLElement]
  await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card'])
  await expect([gap(note, row), gap(row, fields), Math.round(box(row).width)]).toEqual([16, 16, 544])
  // The three share the row, 2 apart.
  await expect([...row.children].map((option) => Math.round(box(option).width))).toEqual([180, 180, 180])
  await expect(fieldsOf(popup)).toEqual(FIELDS)

  const [save, cancel] = [saveButton(popup), within(popup).getByRole('button', { name: 'Cancel' })]
  await expect(round(box(save).width, box(cancel).width, box(save).left - box(modal).left)).toEqual([544, 544, 16])
  await expect([gap(save, cancel), Math.round(box(save).height), Math.round(box(cancel).height)]).toEqual([8, 40, 40])
}

/**
 * On a phone: 16 in from each side and 80 down, 358 wide, 16 inside; the checkout's phone layout (the ways stacked, the
 * chosen one opened to hold the card's fields); the buttons 326 wide. Nothing scrolls sideways.
 */
async function drawnOnPhone(popup: HTMLElement, parts: string[]) {
  const modal = modalOf(popup)
  await risen(popup, 80)
  await expect(round(box(modal).left, box(modal).width)).toEqual([16, 358])
  await expect(partNames(popup)).toEqual([null, ...parts])
  const all = partsOf(popup)
  const [header, buttons] = [all[0] as HTMLElement, all.at(-1) as HTMLElement]
  await expect(round(box(header).top - box(modal).top, box(header).left - box(modal).left, box(header).width, box(header).height)).toEqual([16, 16, 326, 12])
  await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual(parts.map(() => 32))
  await expect(Math.round(box(modal).bottom - box(buttons).bottom)).toBe(16)

  const methods = partOf(popup, 'methods') as HTMLElement
  await expect(methods.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-methods', 'mobile')
  await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card'])
  const open = methods.querySelector('[data-selected-option]') as HTMLElement
  await expect(open.contains(methods.querySelector('[data-checkout-card-fields]'))).toBe(true)
  await expect(fieldsOf(popup)).toEqual(FIELDS)
  await expect(gap(within(methods).getByText(SECURE), open)).toBe(16)

  const [save, cancel] = [saveButton(popup), within(popup).getByRole('button', { name: 'Cancel' })]
  await expect(round(box(save).width, box(cancel).width)).toEqual([326, 326])
  await expect(gap(save, cancel)).toBe(8)
  await noSideways()
}

/** As it opens: a dialog by its title, the focus on Close, the page behind out of reach, nothing sent and no card asked of Stripe. */
async function justOpened(canvasElement: HTMLElement, popup: HTMLElement, title: string) {
  await expect(within(canvasElement).getByRole('dialog', { name: title })).toBe(popup)
  await expect(within(popup).getByRole('heading', { level: 2 })).toHaveTextContent(title)
  await expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' }))
  await expect(cardSection(canvasElement).closest('[inert]')).not.toBeNull()
  await expect(SETUP_CALL).not.toHaveBeenCalled()
  await expect(SAVE_CALL).not.toHaveBeenCalled()
  await expect(world.stripe.asked).toEqual([])
}

// ---------------------------------------------------------------------------------------------------------------------
// The popups as drawn

/**
 * Replace card pressed on Personal info (Update card, 1399:38281): the popup rises over its shade, the page behind
 * inert. Dark; "Update card" and Close; the line about what the new card is used for; the checkout's ways to give a
 * card and its fields; Save card and Cancel. Each wallet's own button is in the popup, unseen, until its wallet is
 * chosen. Left open, for the a11y check.
 */
export const UpdateCard: Story = {
  name: 'Update card popup',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await justOpened(canvasElement, popup, 'Update card')
    await expect(modalOf(popup)).toHaveAttribute('data-theme', 'dark')
    await drawnOnDesktop(popup, ['line', 'methods', 'buttons'])
    const line = partOf(popup, 'line') as HTMLElement
    await expect(line).toHaveTextContent(UPDATE_LINE)
    // One line, in Copy 14 (Figma's is 10 high: its capitals).
    await expect(Math.round(box(line).height)).toBe(10)
    await keptUnseen(popup, 'apple_pay')
    await keptUnseen(popup, 'google_pay')
    await expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
    // G15: the frames' hidden, unlabelled checkbox is left out.
    await expect(within(popup).queryByRole('checkbox')).toBeNull()
  },
}

/**
 * On a phone (1177:20641 draws the desktop's row of ways squeezed into 326; built as the checkout's phone layout, which
 * Add card's phone frame draws: the W92h report asks).
 */
export const UpdateCardMobile: Story = {
  name: 'Update card popup, on a phone',
  ...on('details', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await justOpened(canvasElement, popup, 'Update card')
    await drawnOnPhone(popup, ['line', 'methods', 'buttons'])
    await expect(partOf(popup, 'line')).toHaveTextContent(UPDATE_LINE)
    await keptUnseen(popup, 'apple_pay')
    await keptUnseen(popup, 'google_pay')
    // As drawn at 390: Expiry and Security code side by side, each prompt whole. WQ252: at a phone's 16px "Security
    // code" needs 154 beside its ⓘ, so Expiry gives it 7 of the 147 each is drawn (it needs 136 itself).
    await fontIn(within(popup).getByRole('textbox', { name: 'Name on card' }))
    await expect(expiryAndCode(popup)).toEqual({ stacked: false, widths: [140, 154] })
    await expect(cutOffPrompts(popup)).toEqual([])
    // WQ252: every field in it is 16px, Stripe's and the page's own, so a phone doesn't zoom in.
    const typed = [...popup.querySelectorAll<HTMLInputElement>('[data-checkout-card-fields] input')]
    await expect(typed.map((field) => getComputedStyle(field).fontSize)).toEqual(Array(5).fill('16px'))
  },
}

/**
 * Add card pressed on Personal info with no card saved (Add card, 1399:38309): the same popup with "Add card" for its
 * title and no line under it. Left open, for the a11y check.
 */
export const AddCard: Story = {
  name: 'Add card popup',
  ...on('details'),
  beforeEach: fresh({ details: NO_CARD }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await justOpened(canvasElement, popup, 'Add card')
    await drawnOnDesktop(popup, ['methods', 'buttons'])
    await expect(partOf(popup, 'line')).toBeNull()
    await expect(within(popup).queryByRole('checkbox')).toBeNull()
  },
}

/** On a phone (1180:24257): the checkout's phone layout, as drawn. */
export const AddCardMobile: Story = {
  name: 'Add card popup, on a phone',
  ...on('details', 'mobile'),
  beforeEach: fresh({ details: NO_CARD }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await justOpened(canvasElement, popup, 'Add card')
    await drawnOnPhone(popup, ['methods', 'buttons'])
  },
}

/**
 * Not drawn: at 320 wide the popup is the window's width less 32 and taller than the window, so its layer scrolls (the
 * page behind doesn't): Cancel can be reached, 16 from the foot. Nothing scrolls sideways. W92i (the W92h report's
 * noticed 6): Expiry stands above Security code, each the fields' whole width, so neither prompt is cut off (side by
 * side, each box was 112 wide: too narrow for "Security code" beside its ⓘ, and for "Expiry (MM/YY)").
 */
export const Narrow: Story = {
  name: 'At 320 wide (not drawn)',
  ...on('details', 'w320'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await risen(popup, 80)
    const [modal, layer] = [modalOf(popup), partOf(canvasElement, 'layer') as HTMLElement]
    await expect(round(box(modal).left, box(modal).width)).toEqual([16, 288])
    await fontIn(within(popup).getByRole('textbox', { name: 'Name on card' }))
    await expect(expiryAndCode(popup)).toEqual({ stacked: true, widths: [232, 232] })
    await expect(gap(popup.querySelector('[data-stripe-field="cardExpiry"]') as HTMLElement, popup.querySelector('[data-stripe-field="cardCvc"]') as HTMLElement)).toBe(8)
    await expect(cutOffPrompts(popup)).toEqual([])
    await expect(layer.scrollHeight).toBeGreaterThan(layer.clientHeight)
    await expect(layer.scrollWidth).toBe(layer.clientWidth)
    layer.scrollTo(0, layer.scrollHeight)
    await waitFor(() => expect(Math.round(window.innerHeight - box(modal).bottom)).toBe(16))
    await expect(Math.round(box(within(popup).getByRole('button', { name: 'Cancel' })).width)).toBe(256)
    await noSideways()
  },
}

/**
 * Not drawn (W92i, the W92h report's noticed 6): at 375 wide, a little under the Mobile frame's 390, the two prompts no
 * longer fit side by side (WQ252: at 16px they need 298 of the row, which is 287 here), so Expiry stands above Security
 * code here too. They stand side by side, as drawn, from a 386 window up (the phone story above, at 390).
 */
export const At375: Story = {
  name: 'At 375 wide (not drawn)',
  ...on('details', 'w375'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await risen(popup, 80)
    const modal = modalOf(popup)
    await expect(round(box(modal).left, box(modal).width)).toEqual([16, 343])
    await fontIn(within(popup).getByRole('textbox', { name: 'Name on card' }))
    await expect(expiryAndCode(popup)).toEqual({ stacked: true, widths: [287, 287] })
    await expect(gap(popup.querySelector('[data-stripe-field="cardExpiry"]') as HTMLElement, popup.querySelector('[data-stripe-field="cardCvc"]') as HTMLElement)).toBe(8)
    await expect(cutOffPrompts(popup)).toEqual([])
    await noSideways()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The card saved

/**
 * A card typed and Save card pressed, three steps and no payment: the Worker is asked for a card-save (the login, a
 * press key), Stripe confirms the typed card with its secret (the card's own name and postcode; the number never passes
 * through the page), and the Worker is given the card-save's id under a key of its own. Then the popup slides away
 * (what it held gone), the toast says "Card replaced" (drawn, 1180:24451), Personal info shows the new card at once
 * (its brand, last four and expiry, from the Worker's answer) and Replace card has the focus again.
 */
export const Replaced: Story = {
  name: 'A new card saved: Card replaced',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'desktop')
    await expect(SETUP_CALL).toHaveBeenCalledTimes(1)
    await expect(SAVE_CALL).toHaveBeenCalledTimes(1)
    const [[setupLogin, setupKey], [saveLogin, saveKey, setupIntentId]] = [SETUP_CALL.mock.calls[0], SAVE_CALL.mock.calls[0]] as [Parameters<AccountWrites['cardSetup']>, Parameters<AccountWrites['cardSave']>]
    await expect([setupLogin, saveLogin, setupIntentId]).toEqual(['story-login', 'story-login', 'seti_story1'])
    await expect([setupKey.length >= 16, saveKey.length >= 16, setupKey === saveKey]).toEqual([true, true, false])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])

    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Replace card' })))
    await slidAway(popup)
    await expect(cardSection(canvasElement).closest('[inert]')).toBeNull()
    // The page's own read isn't asked again: the answer is the card.
    await expect(DETAILS_READ).toHaveBeenCalledTimes(1)
  },
}

/** On a phone: the toast 12 in from the top and each side (WQ210); the new card the column's width. */
export const ReplacedMobile: Story = {
  name: 'A new card saved, on a phone',
  ...on('details', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'mobile')
    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * Add card, saved: "Card added" (not drawn), and the tile gives way to the card with Replace card (G14: Add card only
 * when there is none). Add card went with its tile, so the Saved card heading takes the focus. Replace card then opens
 * Update card, empty.
 */
export const Added: Story = {
  name: 'A first card saved: Card added (not drawn)',
  ...on('details'),
  beforeEach: fresh({ details: NO_CARD }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await expect(savedCardOf(canvasElement)).toBeNull()
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await expect(cardSection(canvasElement).querySelector('[data-add-card-tile]')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Add card' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(within(cardSection(canvasElement)).getByRole('heading', { level: 2, name: 'Saved card' })))
    await expect(within(cardSection(canvasElement)).getByText('This card pays for your orders and your membership renewals. Replace it at any time.')).toBeVisible()
    await slidAway(popup)

    const again = await opened(canvasElement, 'Replace card')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Update card' })).toBe(again)
    await expect(partOf(again, 'line')).toHaveTextContent(UPDATE_LINE)
    await expect(within(again).getByRole('textbox', { name: 'Name on card' })).toHaveValue('')
    await expect(within(again).getByRole('textbox', { name: 'Card number' })).toHaveValue('')
  },
}

/** On a phone: the toast in its place, the card where the tile was. */
export const AddedMobile: Story = {
  name: 'A first card saved, on a phone (not drawn)',
  ...on('details', 'mobile'),
  beforeEach: fresh({ details: NO_CARD }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    await toastAt(canvasElement, 'success', 'mobile')
    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * Not drawn: the card is saved and a membership's renewals couldn't be moved to it yet (Stripe's answer wasn't clear):
 * the Worker's words follow the toast's own.
 */
export const SavedConfirming: Story = {
  name: 'Saved, a membership still being moved to it (not drawn)',
  ...on('details'),
  beforeEach: fresh({ save: [done(CARD_SAVED_CONFIRMING)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced. We’re confirming this with our payment provider.')
    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await slidAway(popup)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Not saved: the card's own fields, and the bank

/**
 * Not drawn: Save card pressed with nothing typed. Each field says what it needs (the checkout's words), the first has
 * the focus, and nothing is sent to the Worker or to Stripe. Left open, for the a11y check.
 */
export const EmptyFields: Story = {
  name: 'Save card with nothing typed (not drawn)',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('textbox', { name: 'Card number' })
    await expect(errorsOf(popup)).toEqual([])
    await userEvent.click(saveButton(popup))
    await expect(errorsOf(popup)).toEqual(['Enter your card number.', 'Enter your card’s expiry date.', 'Enter your card’s security code.', 'Enter the name on your card.', 'Enter your card’s postcode.'])
    await expect(document.activeElement).toBe(within(popup).getByRole('textbox', { name: 'Card number' }))
    await expect(SETUP_CALL).not.toHaveBeenCalled()
    await expect(world.stripe.asked).toEqual([])
    await expect(noticeOf(popup)).toBeNull()
    await expect(getComputedStyle(popup).visibility).toBe('visible')
  },
}

/**
 * Not drawn: the bank refuses the card. Its own words (Stripe's) show under the card's fields, as on the checkout;
 * nothing is saved and the Worker is never given the card-save. Typing in the card takes the words away.
 */
export const Declined: Story = {
  name: 'The bank refuses the card (not drawn)',
  ...on('details'),
  beforeEach: fresh({ stripe: { card: CARD_DECLINED } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(popup.querySelector('[data-card-words]')).toHaveTextContent('Your card was declined.'))
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    await expect(SAVE_CALL).not.toHaveBeenCalled()
    await expect(noticeOf(popup)).toBeNull()
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))

    await userEvent.type(within(popup).getByRole('textbox', { name: 'Security code' }), '4')
    await expect(popup.querySelector('[data-card-words]')).toBeNull()
  },
}

/**
 * Not drawn: Stripe can't be loaded (its script blocked): its fields are empty boxes, no wallet is offered, and Save
 * card says so under Card number. Nothing is sent. (W92i, the W92h report's noticed 11: the fake Stripe that isn't there
 * offers no wallets of itself, as the real one can't.)
 */
export const StripeNotThere: Story = {
  name: 'Stripe can’t be loaded (not drawn)',
  ...on('details'),
  beforeEach: fresh({ stripe: { ready: false } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await stripeHasSaid()
    await expect(waysOf(popup)).toEqual([])
    await expect(world.stripe.onShow('apple_pay') || world.stripe.onShow('google_pay')).toBe(false)
    await expect(popup.querySelector('[data-fake-wallet]')).toBeNull()
    await expect(fieldsOf(popup)).toEqual(['Name on card', 'Postcode'])
    await userEvent.click(saveButton(popup))
    await expect(errorsOf(popup)[0]).toBe('We can’t save a card just now. Please try again in a moment.')
    await expect(document.activeElement).toHaveAttribute('data-stripe-field', 'cardNumber')
    await expect(SETUP_CALL).not.toHaveBeenCalled()
  },
}

/**
 * Not drawn: Stripe's form took nothing from the page (it answers with no card-save's id): the popup says nothing has
 * changed, and the Worker isn't asked to save anything.
 */
export const NothingConfirmed: Story = {
  name: 'Stripe was never given the card (not drawn)',
  ...on('details'),
  beforeEach: fresh({ stripe: { card: { cardWords: null } } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t check your card just now. Nothing has changed. Please try again.'))
    await expect(SAVE_CALL).not.toHaveBeenCalled()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Refused, in the Worker's words

const SWITCHED_OFF_WORDS = 'Sorry, we can’t make this change online right now. Please try again later.'

/**
 * Not drawn: `customer_cards` is off. The first press is refused in the Worker's words, above the buttons (32 from the
 * fields and from Save card); Stripe is never asked and nothing is saved. Pressed again, it is a new press (a new key).
 * Left open, for the a11y check.
 */
export const SwitchedOff: Story = {
  name: 'Switched off: the Worker’s words (not drawn)',
  ...on('details'),
  beforeEach: fresh({ setup: [CARDS_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF_WORDS))
    await expect(within(popup).getByRole('alert')).toHaveTextContent(SWITCHED_OFF_WORDS)
    await expect(partNames(popup)).toEqual([null, 'line', 'methods', 'notice', 'buttons'])
    const all = partsOf(popup)
    await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual([32, 32, 32, 32])
    await expect(world.stripe.asked).toEqual([])
    await expect(SAVE_CALL).not.toHaveBeenCalled()
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await waitFor(() => expect(SETUP_CALL).toHaveBeenCalledTimes(2))
    const keys = SETUP_CALL.mock.calls.map((call) => call[1])
    await expect(keys[0]).not.toBe(keys[1])
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF_WORDS))
  },
}

/** On a phone: the Worker's words wrap in the popup's width, above the buttons. */
export const SwitchedOffMobile: Story = {
  name: 'Switched off, on a phone (not drawn)',
  ...on('details', 'mobile'),
  beforeEach: fresh({ setup: [CARDS_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF_WORDS))
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect(gap(notice, partOf(popup, 'buttons') as HTMLElement)).toBe(32)
    await noSideways()
  },
}

/**
 * Not drawn: the first press gets no answer. The popup's own words (nothing was given to Stripe); pressed again it is
 * the same press (the same key), and this time it goes through.
 */
export const SetupNoAnswer: Story = {
  name: 'The first press gets no answer (not drawn)',
  ...on('details'),
  beforeEach: fresh({ setup: [NO_ANSWER, done(CARD_SETUP)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t start saving your card just now. Nothing has changed. Please try again.'))
    await expect(world.stripe.asked).toEqual([])
    await expect(SAVE_CALL).not.toHaveBeenCalled()

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    const keys = SETUP_CALL.mock.calls.map((call) => call[1])
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, true])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    await slidAway(popup)
  },
}

/** A save refused with words that end that card-save: the popup stays, nothing is saved, and the next press starts a new one. */
const refusedThenNew = (refusal: AccountWrite<CustomerCardSaveOutput>, words: string): Pick<Story, 'beforeEach' | 'play'> => ({
  beforeEach: fresh({ save: [refusal, done(CARD_SAVED)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe(words))
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
    await expect(toastSaysNow(canvasElement)).toBe('')
    // What was typed is still there, to change or send again.
    await expect(within(popup).getByRole('textbox', { name: 'Name on card' })).toHaveValue('Bob Test')

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    // A new card-save: the Worker asked again under a new key, the card given to Stripe again.
    const keys = SETUP_CALL.mock.calls.map((call) => call[1])
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, false])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA', 'card setup Bob Test HX7 6AA'])
    await expect(SAVE_CALL).toHaveBeenCalledTimes(2)
    await slidAway(popup)
  },
})

/** Not drawn: the card-save isn't this customer's, or isn't Stripe's at all (the Worker reads it from Stripe itself). */
export const NotFound: Story = {
  name: 'Refused: not this customer’s card-save (not drawn)',
  ...on('details'),
  ...refusedThenNew(CARD_NOT_FOUND, 'We couldn’t find that card. Nothing has changed. Please try again.'),
}

/** Not drawn: Stripe hasn't confirmed the card-save (its answer lost on the way, the bank's check not finished, or failed). */
export const NotConfirmed: Story = {
  name: 'Refused: the card not confirmed with the bank (not drawn)',
  ...on('details'),
  ...refusedThenNew(CARD_NOT_CONFIRMED, 'We couldn’t confirm this card with your bank, so it hasn’t been saved. Please try again, or use a different card.'),
}

/** Not drawn: a card that can't be charged later (it couldn't pay a renewal). */
export const NotReusable: Story = {
  name: 'Refused: a card that can’t be charged later (not drawn)',
  ...on('details'),
  ...refusedThenNew(CARD_NOT_REUSABLE, 'This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.'),
}

/**
 * Not drawn: the Worker couldn't read Stripe, or its save was rolled back: nothing against the card-save itself. Pressed
 * again, only the save is sent again (the same card-save, a new key): the card is never given to Stripe twice.
 */
export const TryAgain: Story = {
  name: 'Refused: try again, and only the save goes again (not drawn)',
  ...on('details'),
  beforeEach: fresh({ save: [CARD_TRY_AGAIN, done(CARD_SAVED)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t save your card just now. Nothing has changed. Please try again.'))

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await expect(SETUP_CALL).toHaveBeenCalledTimes(1)
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    const saves = SAVE_CALL.mock.calls as Parameters<AccountWrites['cardSave']>[]
    await expect(saves.map((call) => call[2])).toEqual(['seti_story1', 'seti_story1'])
    // A refusal is an answer: the save's second sending has a key of its own.
    await expect(saves[0]?.[1]).not.toBe(saves[1]?.[1])
    await slidAway(popup)
  },
}

/**
 * Not drawn: the save gets no answer, and had gone through. The popup never says nothing changed; behind it the card is
 * read again, so the tile gives way to the card. Pressed again, only the save is sent, with the same key and the same
 * card-save (the Worker answers what it did): "Card added", for the popup the customer opened. Add card went with its
 * tile, so the Saved card heading takes the focus.
 */
export const SaveNoAnswer: Story = {
  name: 'The save gets no answer, and had gone through (not drawn)',
  ...on('details'),
  beforeEach: fresh({ details: NO_CARD, save: ['lost', done(CARD_SAVED)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t confirm that your card was saved. Please try again.'))
    await waitFor(() => expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30']))
    await expect(DETAILS_READ).toHaveBeenCalledTimes(2)
    // Still the popup that was opened, over the page as it now is.
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await expect(toastSaysNow(canvasElement)).toBe('')

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    await expect(SETUP_CALL).toHaveBeenCalledTimes(1)
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    const saves = SAVE_CALL.mock.calls as Parameters<AccountWrites['cardSave']>[]
    await expect(saves.map((call) => call[2])).toEqual(['seti_story1', 'seti_story1'])
    await expect(saves[0]?.[1]).toBe(saves[1]?.[1])
    await waitFor(() => expect(document.activeElement).toBe(within(cardSection(canvasElement)).getByRole('heading', { level: 2, name: 'Saved card' })))
    await slidAway(popup)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Wallets (WQ175, as the checkout's)

/**
 * Not drawn: a device with no Apple Pay. A wallet whose own button says it isn't here is not drawn at all: Card and
 * Google Pay share the row. Left open, for the a11y check.
 */
export const WalletHidden: Story = {
  name: 'A wallet not on this device is hidden (WQ175)',
  ...on('details'),
  beforeEach: fresh({ stripe: { wallets: { applePay: false, googlePay: true } } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await stripeHasSaid()
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'google_pay'], 'card'])
    await expect(within(popup).queryByText(/apple pay/i)).toBeNull()
    const row = popup.querySelector('[data-checkout-methods-row]') as HTMLElement
    await expect([...row.children].map((option) => Math.round(box(option).width))).toEqual([271, 271])
    await expect(fieldsOf(popup)).toEqual(FIELDS)
  },
}

/** On a phone: the stack holds two. */
export const WalletHiddenMobile: Story = {
  name: 'A wallet not on this device is hidden, on a phone (WQ175)',
  ...on('details', 'mobile'),
  beforeEach: fresh({ stripe: { wallets: { applePay: true, googlePay: false } } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Apple Pay' })
    await stripeHasSaid()
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'apple_pay'], 'card'])
    await expect(within(popup).queryByText(/google pay/i)).toBeNull()
    await noSideways()
  },
}

/**
 * Not drawn: a device with neither wallet. There is nothing to choose, so no choice is drawn: the note, then the card's
 * fields 16 under it.
 */
export const NoWallets: Story = {
  name: 'Neither wallet on this device: no choice drawn (WQ175)',
  ...on('details'),
  beforeEach: fresh({ stripe: { wallets: { applePay: false, googlePay: false } } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await stripeHasSaid()
    await expect(waysOf(popup)).toEqual([])
    await expect(within(popup).queryByRole('radiogroup')).toBeNull()
    const methods = partOf(popup, 'methods') as HTMLElement
    await expect(methods.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-choice', 'none')
    await expect(gap(within(methods).getByText(SECURE), methods.querySelector('[data-checkout-card-fields]') as HTMLElement)).toBe(16)
    await expect(fieldsOf(popup)).toEqual(FIELDS)
  },
}

/**
 * Not drawn: Apple Pay chosen. The card's fields give way to a line saying its own button saves the card, and that
 * button (Stripe's, the one that said the wallet is here: none is made for the choice) stands in Save card's place,
 * Save card's size. Pressed, its sheet is for saving a card only (nothing to pay; no renewal to tell Apple of): once
 * agreed, the Worker is asked for the card-save, the sheet confirms it, and the card is saved as a typed one is. Stripe
 * is given the page's own address to come back to.
 */
export const WalletChosen: Story = {
  name: 'A wallet chosen: its own button in Save card’s place (not drawn)',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    const button = await walletButton(popup, 'apple_pay')
    await expect(chosenWay(popup)).toBe('apple_pay')
    await expect(fieldsOf(popup)).toEqual([])
    await expect(within(popup).getByText('Save your card with Apple Pay using the button below')).toBeVisible()
    await expect(within(popup).queryByRole('button', { name: 'Save card' })).toBeNull()
    const [holder, place] = [button.parentElement as HTMLElement, partOf(popup, 'save-place') as HTMLElement]
    await expect([getComputedStyle(holder).position, ...round(box(holder).height, box(holder).width, box(place).height), holder.inert]).toEqual(['static', 40, 544, 40, false])
    await expect(gap(place, within(popup).getByRole('button', { name: 'Cancel' }))).toBe(8)
    await keptUnseen(popup, 'google_pay')
    await expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
    await expect([world.stripe.onShow('apple_pay'), world.stripe.onShow('google_pay')]).toEqual([true, false])
    await expect(world.walletOptions.apple_pay?.returnTo).toBe('/account/details')
    await expect(SETUP_CALL).not.toHaveBeenCalled()

    await userEvent.click(button)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await expect(world.stripe.asked).toEqual(['sheet setup 0', 'wallet setup'])
    await expect(SETUP_CALL).toHaveBeenCalledTimes(1)
    await expect((SAVE_CALL.mock.calls as Parameters<AccountWrites['cardSave']>[]).map((call) => call[2])).toEqual(['seti_story1'])
    await expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30'])
    await slidAway(popup)
  },
}

/** On a phone: the chosen wallet's box opened to hold its line (the checkout's phone layout); its button the buttons' width. Left open, for the a11y check. */
export const WalletChosenMobile: Story = {
  name: 'A wallet chosen, on a phone (not drawn)',
  ...on('details', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Google Pay' }))
    const button = await walletButton(popup, 'google_pay')
    const open = popup.querySelector('[data-selected-option]') as HTMLElement
    await expect(within(open).getByText('Save your card with Google Pay using the button below')).toBeVisible()
    await expect(round(box(button.parentElement as HTMLElement).width, box(button.parentElement as HTMLElement).height)).toEqual([326, 40])
    await noSideways()
  },
}

/**
 * Not drawn: a member. Personal info reads the memberships when the popup first opens, and no wallet is offered until
 * it knows what Apple Pay must be told (a typed card needs nothing of it). Then Apple Pay's sheet is asked for a
 * recurring payment: the plan, what it costs each month and from when, and where it is managed, so the card Apple gives
 * stays good for the renewals. The buttons that said the wallets are here are the ones shown (none is made again).
 */
export const Member: Story = {
  name: 'A member: Apple Pay is told of the renewals (not drawn)',
  ...on('details', 'desktop', MEMBER),
  beforeEach: fresh({ memberships: { memberships: [RENEWING] }, hold: 'memberships' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await waitFor(() => expect(MEMBERSHIPS_READ.mock.calls).toEqual([['story-login']]))
    await stripeHasSaid()
    await expect(waysOf(popup)).toEqual([])
    await expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })

    held.answer()
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await expect(waysOf(popup)).toEqual(['card', 'apple_pay', 'google_pay'])
    await userEvent.click(await walletButton(popup, 'apple_pay'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await expect(world.stripe.asked).toEqual(['sheet setup 0 recurring', 'wallet setup'])
    await expect(world.walletOptions.apple_pay?.recurring()).toEqual({
      description: 'Core - 4 Sessions',
      amount: 4500,
      every: 'month',
      from: '2031-01-12',
      manageAt: `${window.location.origin}/account/membership`,
    })
    await expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(1)
    await slidAway(popup)
  },
}

/**
 * Not drawn: the wallet chosen goes (Stripe says it can no longer be used here). The choice goes back to a card, the
 * popup says so, the wallet is no longer offered, Save card is back and the focus stays in the popup.
 */
export const WalletGone: Story = {
  name: 'The wallet chosen goes: a card again (not drawn)',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await walletButton(popup, 'apple_pay')

    world.stripe.lose('apple_pay')
    await waitFor(() => expect(noticeOf(popup)).toBe('Apple Pay isn’t available just now. Please use a card instead.'))
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'google_pay'], 'card'])
    // The card's fields are made again, empty.
    await expect(await within(popup).findByRole('textbox', { name: 'Card number' })).toHaveValue('')
    await expect(fieldsOf(popup)).toEqual(FIELDS)
    await expect(saveButton(popup)).toBeVisible()
    // Apple Pay's choice, which had the focus, went with its wallet: Close takes it.
    await waitFor(() => expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' })))
    await expect(SETUP_CALL).not.toHaveBeenCalled()

    // Choosing a way again takes the line away.
    await userEvent.click(within(popup).getByRole('radio', { name: 'Google Pay' }))
    await expect(noticeOf(popup)).toBeNull()
  },
}

/**
 * Not drawn: the bank refuses the card the wallet gave. Its words show above the buttons (there are no card fields to
 * put them under); nothing is saved, and the wallet's button stays to try again.
 */
export const WalletDeclined: Story = {
  name: 'The bank refuses the wallet’s card (not drawn)',
  ...on('details'),
  beforeEach: fresh({ stripe: { wallet: CARD_DECLINED } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Google Pay' }))
    await userEvent.click(await walletButton(popup, 'google_pay'))
    await waitFor(() => expect(noticeOf(popup)).toBe('Your card was declined.'))
    await expect(world.stripe.asked).toEqual(['sheet setup 0', 'wallet setup'])
    await expect(SAVE_CALL).not.toHaveBeenCalled()
    await expect(await walletButton(popup, 'google_pay')).toBeVisible()
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
  },
}

/**
 * Not drawn: the sheet is agreed and the Worker refuses the card-save (switched off). Nothing was given to Stripe to
 * confirm, so the sheet closes as not saved, and the Worker's words show.
 */
export const WalletRefused: Story = {
  name: 'A wallet, and the Worker refuses: the sheet closes as not saved (not drawn)',
  ...on('details'),
  beforeEach: fresh({ setup: [CARDS_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await userEvent.click(await walletButton(popup, 'apple_pay'))
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF_WORDS))
    await expect(world.stripe.asked).toEqual(['sheet setup 0', 'sheet failed'])
    await expect(SAVE_CALL).not.toHaveBeenCalled()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Closing

/**
 * While the card is being saved nothing closes the popup (its answer must be seen): Save card shows its ring and keeps
 * the focus, Close and Cancel can't be pressed, Esc and the shade do nothing, the card's fields can't be changed, and a
 * second press sends nothing more.
 */
export const Saving: Story = {
  name: 'While the card is being saved (not drawn)',
  ...on('details'),
  beforeEach: fresh({ hold: 'save' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(SAVE_CALL).toHaveBeenCalledTimes(1))
    const save = saveButton(popup)
    await expect(save).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(save)
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(within(popup).getByRole('button', { name: 'Close' })).toHaveAttribute('aria-disabled', 'true')
    await expect((partOf(popup, 'methods') as HTMLElement).inert).toBe(true)
    await expect([...popup.querySelectorAll('[data-card-popup="save-place"] [data-busy-note]')].map((busy) => busy.textContent)).toEqual(['Saving your card'])

    await userEvent.keyboard('{Escape}')
    await userEvent.click(popup.parentElement as HTMLElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Close' }))
    await userEvent.click(save)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(SETUP_CALL).toHaveBeenCalledTimes(1)
    await expect(SAVE_CALL).toHaveBeenCalledTimes(1)
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])

    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await slidAway(popup)
  },
}

/**
 * Closing without saving: Esc, Cancel, Close and the shade each close it and give the focus back to Replace card;
 * nothing is sent. Opened again it starts afresh: what was typed is gone, and Stripe's fields and wallet buttons are
 * made again; also when it is opened again before it has slid shut.
 */
export const Closing: Story = {
  name: 'Closed without saving, and opened again afresh',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    const closes: ((popup: HTMLElement) => Promise<void>)[] = [
      async () => {
        await userEvent.keyboard('{Escape}')
      },
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Cancel' })),
      async (popup) => userEvent.click(within(popup).getByRole('button', { name: 'Close' })),
      // The shade: a press on the layer round the popup.
      async (popup) => userEvent.click(popup.parentElement as HTMLElement),
    ]
    for (const [index, close] of closes.entries()) {
      const popup = await opened(canvasElement, 'Replace card')
      await expect(within(popup).getByRole('textbox', { name: 'Name on card' })).toHaveValue('')
      await expect(await within(popup).findByRole('textbox', { name: 'Card number' })).toHaveValue('')
      await expect(world.stripe.made).toEqual({ apple_pay: index + 1, google_pay: index + 1 })
      await typeCard(popup)
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Replace card' })))
      await slidAway(popup)
    }

    // Opened again before it has slid shut, it is made afresh all the same (each opening is its own), never shown as it
    // was left. The slide is taken away here, so its end never comes and the popup still holds what it held, as it
    // does while sliding: the moment can't be missed on a slow machine.
    const popup = await opened(canvasElement, 'Replace card')
    await typeCard(popup)
    popup.style.transitionProperty = 'none'
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Replace card' })))
    await expect(partOf(popup, 'methods')).not.toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'Replace card' }))
    popup.style.transitionProperty = ''
    await waitFor(() => expect(within(popup).getByRole('textbox', { name: 'Name on card' })).toHaveValue(''))
    await expect(await within(popup).findByRole('textbox', { name: 'Card number' })).toHaveValue('')
    await expect(world.stripe.made).toEqual({ apple_pay: closes.length + 2, google_pay: closes.length + 2 })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Replace card' })))
    await slidAway(popup)

    await expect(cardSection(canvasElement).closest('[inert]')).toBeNull()
    await expect(SETUP_CALL).not.toHaveBeenCalled()
    await expect(world.stripe.asked).toEqual([])
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
  },
}

/**
 * The shut popup's own slide runs and ends, as it does whenever the window's height changes: shut, it waits the
 * window's height down (100dvh), so a window resized, or a phone's toolbar hiding as the page is scrolled, moves it.
 * Moved here by hand and let go, so the browser runs the real slide each way and says when each has ended.
 */
async function movedWhileShut(popup: HTMLElement) {
  for (const place of ['0 50dvh', '']) {
    const ended = new Promise((done) => popup.addEventListener('transitionend', done, { once: true }))
    popup.style.translate = place
    await ended
  }
  // React hears of the end after the popup's own listener: by the next frame both have.
  await new Promise((frame) => requestAnimationFrame(frame))
}

/**
 * W93a item 0 (found live, 9 Dec): the popup opened with only its title and Close, every time, once the window's
 * height had changed while it was shut. Here the shut popup moves and settles, then the press: the popup holds its
 * line, the ways to give a card with the card's fields, and Save card. Closed, moved again and opened again, it still
 * does. Left open, for the a11y check.
 */
async function wholeAfterAMove(canvasElement: HTMLElement, name: string) {
  await within(canvasElement).findByRole('button', { name: saidName(name) })
  await movedWhileShut(popupOf(canvasElement))
  for (let opening = 1; opening <= 2; opening += 1) {
    const popup = await opened(canvasElement, name)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(partNames(popup)).toEqual([null, 'line', 'methods', 'buttons'])
    await expect(fieldsOf(popup)).toEqual(FIELDS)
    await expect(saveButton(popup)).toBeVisible()
    await expect(world.stripe.made).toEqual({ apple_pay: opening, google_pay: opening })
    if (opening === 2) break
    await userEvent.click(within(popup).getByRole('button', { name: 'Close' }))
    await slidAway(popup)
    await movedWhileShut(popup)
  }
}

export const WholeAfterAMove: Story = {
  name: 'Opened after the window’s height changed: the popup whole, and again once closed',
  ...on('details'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => wholeAfterAMove(canvasElement, 'Replace card'),
}

/** The same on a phone, where the toolbar hiding as the page is scrolled changes the window's height. */
export const WholeAfterAMoveMobile: Story = {
  name: 'Opened after the window’s height changed, on a phone',
  ...on('details', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => wholeAfterAMove(canvasElement, 'Replace card'),
}

// ---------------------------------------------------------------------------------------------------------------------
// From the Membership card and the Dashboard

const membershipCard = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-membership-card]') as HTMLElement
const membershipPresses = (canvasElement: HTMLElement): (string | null)[] => [...membershipCard(canvasElement).querySelectorAll('[data-membership-actions] button')].map((button) => button.textContent)

/**
 * The Membership card's Update card (••••1234) opens the same popup (Update card). Saved: "Card replaced", the
 * memberships are read again and the button names the new card; it has the focus again.
 */
export const FromMembership: Story = {
  name: 'From the Membership card: Update card',
  ...on('membership'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Update card' })).toBe(popup)
    await expect(partOf(popup, 'line')).toHaveTextContent(UPDATE_LINE)
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).not.toBeNull()
    await expect(world.walletOptions.apple_pay?.returnTo).toBe('/account/membership')
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Update card ending 4444' })))
    await slidAway(popup)
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone: the popup 80 down, the toast in its place, the card's button naming the new card. */
export const FromMembershipMobile: Story = {
  name: 'From the Membership card, on a phone',
  ...on('membership', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await drawnOnPhone(popup, ['line', 'methods', 'buttons'])
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * A failed renewal's card with paying switched off (`customer_payments`, or `payment_retries`): the quote is refused, so
 * the popup is W92h's own, with nothing said of a payment. The card is saved and no payment is taken (Q45): read again,
 * the membership still says Payment failed. (W92i: with the switch on, the popup pays: "Paying a failed renewal" below.)
 */
export const FromFailedPayment: Story = {
  name: 'From a failed payment’s card, paying switched off: saved, and still owed (no payment taken)',
  ...on('membership'),
  beforeEach: fresh({ memberships: { memberships: [PAYMENT_FAILED] }, quote: [PAYMENTS_OFF] }),
  play: async ({ canvasElement }) => {
    const tag = () => membershipCard(canvasElement).querySelector('[data-status-tag]')?.textContent
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await quoteRead(popup, 'none')
    await expect(tag()).toBe('Payment failed')
    // The popup's own buttons (each wallet's unseen button aside): Save card and Cancel, and none that pays.
    const buttons = [...(partOf(popup, 'buttons') as HTMLElement).querySelectorAll('button')].filter((button) => !button.closest('[data-wallet-button]'))
    await expect(buttons.map((button) => button.textContent)).toEqual(['Save card', 'Cancel'])
    await expect([noticeOf(popup), confirmOf(popup), waysOf(popup)]).toEqual([null, null, ['card', 'apple_pay', 'google_pay']])
    await expect(partNames(popup)).toEqual([null, 'line', 'methods', 'buttons'])
    // The switch off is no news of the membership: the page behind isn't read again.
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(1)
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)']))
    await expect(tag()).toBe('Payment failed')
    // Only the two card presses were sent: nothing that pays.
    await expect([SETUP_CALL.mock.calls.length, SAVE_CALL.mock.calls.length, PAY_CALL.mock.calls.length]).toEqual([1, 1, 0])
    await slidAway(popup)
  },
}

const attentionTitles = (canvasElement: HTMLElement): (string | null)[] => [...canvasElement.querySelectorAll('[data-attention-card] h3')].map((title) => title.textContent)
/**
 * The Dashboard's items once the Dashboard has been read. The greeting is on the page before the read answers (its name
 * is the frame's), so finding the heading doesn't say the items are there yet.
 */
const attentionRead = async (canvasElement: HTMLElement): Promise<(string | null)[]> => {
  await waitFor(() => expect(canvasElement.querySelector('[data-attention-list]')).not.toBeNull())
  return attentionTitles(canvasElement)
}

/**
 * The Dashboard's Card expiring: Replace card opens the popup. Saved: "Card replaced", the Dashboard is read again and
 * the item is gone (the popup slides away whole all the same); its button went with it, so the greeting takes the
 * focus. Your Info names the new card.
 */
export const FromDashboardExpiring: Story = {
  name: 'From the Dashboard’s Card expiring: Replace card',
  ...on('dashboard'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Update card' })).toBe(popup)
    await expect(attentionTitles(canvasElement)).toEqual(['Card expiring', 'Session Pass expiring soon'])
    await expect(world.walletOptions.apple_pay?.returnTo).toBe('/account')
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(['Session Pass expiring soon']))
    await expect(DASHBOARD_READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })))
    await expect(within(canvasElement.querySelector('[data-dashboard-card="info"]') as HTMLElement).getByText('Mastercard •••• 4444')).toBeVisible()
    await slidAway(popup)
    await expect(popup.isConnected).toBe(true)
  },
}

/** On a phone: the popup 80 down; saved, the toast in its place and the item gone. */
export const FromDashboardExpiringMobile: Story = {
  name: 'From the Dashboard’s Card expiring, on a phone',
  ...on('dashboard', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const popup = await opened(canvasElement, 'Replace card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await drawnOnPhone(popup, ['line', 'methods', 'buttons'])
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(['Session Pass expiring soon']))
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The Dashboard's failed payment with paying switched off: Update card (••••1234) opens W92h's popup. Saved: the card
 * expiring is no longer listed, and the failed payment still is (no payment is taken), its button naming the new card,
 * with the focus again. (W92i: with the switch on, the popup pays: "Paying a failed renewal" below.)
 */
export const FromDashboardFailed: Story = {
  name: 'From the Dashboard’s failed payment, paying switched off: saved, and still listed',
  ...on('dashboard'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION, quote: [PAYMENTS_OFF] }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const before = await attentionRead(canvasElement)
    await expect(before).toContain('Card expiring')
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await quoteRead(popup, 'none')
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(before.filter((title) => title !== 'Card expiring')))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Update card ending 4444' })))
    await expect(canvasElement.querySelector('[data-attention-card="payment_failed"]')).not.toBeNull()
    await expect(PAY_CALL).not.toHaveBeenCalled()
    await slidAway(popup)
  },
}

/** W93a item 0: the same popup from the Membership card, after the window's height changed. */
export const WholeAfterAMoveMembership: Story = {
  name: 'Opened after the window’s height changed, from the Membership card',
  ...on('membership'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => wholeAfterAMove(canvasElement, 'Update card (••••1234)'),
}

/** W93a item 0: and from the Dashboard's Card expiring. */
export const WholeAfterAMoveDashboard: Story = {
  name: 'Opened after the window’s height changed, from the Dashboard',
  ...on('dashboard'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => wholeAfterAMove(canvasElement, 'Replace card'),
}

// ---------------------------------------------------------------------------------------------------------------------
// W92i: paying a failed renewal (WQ224). None of it is drawn: drafted from the Add add-ons popup's pay step
// (AddOnsPayModal 1399:34508: the saved card as a way to pay, a note in Copy 12 above "Pay £15.00"), in this popup's
// own layout. Every word is a draft for Wayne.

/** The Membership page with Figma's failing card (the renewal of 12 November unpaid: £45). */
const FAILING: Script = { memberships: { memberships: [PAYMENT_FAILED] } }
/** The same with no card named by the read (the W92h report's noticed 5), and none saved. */
const FAILING_NO_CARD: Script = { memberships: { memberships: [{ ...PAYMENT_FAILED, card: null }] }, renewal: { card: null } }
const SAVE_AND_PAY = 'Save card and pay £45'
const PAY = 'Pay £45'
const SAVED_VISA = 'Saved Card (•••• 1234)'
const SAVED_MASTERCARD = 'Saved Card (•••• 4444)'
const CONFIRM_NEW = 'We’ll save your card, then take £45 from it now.'
const CONFIRM_VISA = 'We’ll take £45 from your Visa •••• 1234 now.'
const CONFIRM_MASTERCARD = 'We’ll take £45 from your Mastercard •••• 4444 now.'
const PAID_TOAST = 'Payment made. Your membership is active again.'
const DECLINED_WORDS = 'Your card was declined. Nothing has been taken.'
const BANK_WORDS = 'Your bank wants to confirm this payment. Please call us.'
const NOT_READY_WORDS = 'We’re still setting up your card with our payment provider. Please try again in a few minutes.'
const VISA: PayCard = { brand: 'visa', last4: '1234' }
const MASTERCARD: PayCard = { brand: 'mastercard', last4: '4444' }

/** The Membership card's state as the page draws it (`payment_failed`, `active`). */
const statusOf = (canvasElement: HTMLElement): string | null => membershipCard(canvasElement).getAttribute('data-membership-card')
/** The Membership card's title. */
const cardTitle = (canvasElement: HTMLElement): HTMLElement => within(membershipCard(canvasElement)).getByRole('heading', { level: 2 })
/** What was sent to pay: each press's login, membership and the figures it confirmed. */
const paymentsSent = () => (PAY_CALL.mock.calls as Parameters<AccountWrites['paymentRetry']>[]).map(([login, , membershipId, confirmed]) => [login, membershipId, confirmed])
const paymentKeys = () => (PAY_CALL.mock.calls as Parameters<AccountWrites['paymentRetry']>[]).map((call) => call[1])
/** How many of each press went: the card-save, the card's save, the payment. */
const sentCounts = () => [SETUP_CALL.mock.calls.length, SAVE_CALL.mock.calls.length, PAY_CALL.mock.calls.length]
/** The popup's parts, each 32 under the last. */
const partsApart = async (popup: HTMLElement, parts: string[]) => {
  await expect(partNames(popup)).toEqual([null, ...parts])
  const all = partsOf(popup)
  await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual(parts.map(() => 32))
}
/**
 * The popup a failing card's button opens, once its quote has been read. Not by its card's fields (`opened`): WQ227,
 * with a saved card that can pay they go as the quote is read.
 */
async function openedToPay(canvasElement: HTMLElement, name = 'Update card (••••1234)', offer: 'pay' | 'none' = 'pay'): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name: saidName(name) })
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await fontIn(within(popup).getByRole('heading', { level: 2 }))
  await within(popup).findByRole('radio', { name: 'Google Pay' })
  await quoteRead(popup, offer)
  return popup
}
/**
 * WQ229 (W92i3): the popup a failing card's button opens while its quote is still being read (the story holds the
 * answer: `hold: 'quote'`). No card's fields are there to wait for (`opened`): no way to pay is chosen yet. `wallets`:
 * the device has them, so there is a choice of ways to wait for.
 */
async function openedAsking(canvasElement: HTMLElement, name = 'Update card (••••1234)', wallets = true): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name: saidName(name) })
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await fontIn(within(popup).getByRole('heading', { level: 2 }))
  if (wallets) await within(popup).findByRole('radio', { name: 'Google Pay' })
  else await stripeHasSaid()
  await expect(offerOf(popup)).toBe('asking')
  return popup
}
/** WQ229: the quiet line that stands where the confirm line will, while the quote is read; null once it has been. */
const checkingOf = (popup: HTMLElement): string | null => partOf(popup, 'checking')?.textContent ?? null
const CHECKING_LINE = 'Checking your payment…'
/** The popup's height, to the pixel. */
const heightOf = (popup: HTMLElement): number => Math.round(box(modalOf(popup)).height)
/** The saved card chosen as the way to pay. */
async function chooseSaved(popup: HTMLElement, name = SAVED_VISA) {
  await userEvent.click(within(popup).getByRole('radio', { name }))
  await expect(chosenWay(popup)).toBe('saved_card')
}
/** New Card chosen as the way to pay: the card's fields are there to type in. */
async function chooseNew(popup: HTMLElement) {
  await userEvent.click(within(popup).getByRole('radio', { name: 'New Card' }))
  await expect(chosenWay(popup)).toBe('card')
  await within(popup).findByRole('textbox', { name: 'Card number' })
}
/** The main button, once its press is over. */
const settled = (popup: HTMLElement, name: string) => waitFor(() => expect(mainButton(popup, name)).not.toHaveAttribute('aria-busy'))
/**
 * Once the popup has had the answer to its quote asked for the `times`th time, and has drawn what it makes of it. An
 * answer that should change nothing leaves nothing on the page to wait for: the story's Worker answers at once, and
 * the popup is given a moment to draw.
 */
const quoteAnswered = async (times: number) => {
  await waitFor(() => expect(QUOTE_CALL.mock.results).toHaveLength(times))
  await QUOTE_CALL.mock.results[times - 1]?.value
  await new Promise((soon) => setTimeout(soon, 150))
}

/**
 * Update card pressed on the failing Membership card. The popup asks the Worker what there is to pay (a read: the login
 * and the membership, no key), then offers it. WQ227: the saved card can pay, so it is the way chosen as the popup
 * opens: on its own row above the ways to give a card (the checkout's saved card), no card's fields, a line saying what
 * the press takes and from which card, and "Pay £45" where Save card was. New Card is second, in the row beneath, to
 * choose instead. The choice is made without taking the focus (it is on Close, where the popup's opening put it).
 * Opening it sends nothing that changes anything. Left open, for the a11y check.
 */
export const PayOffered: Story = {
  name: 'A failed renewal: the saved card chosen first, Pay £45 (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Update card' })).toBe(popup)
    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', 'membership-failed']])
    await risen(popup, 'middle')
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    await expect(partOf(popup, 'line')).toHaveTextContent(UPDATE_LINE)

    // The ways: the saved card on its own row, chosen; then New Card, Apple Pay and Google Pay sharing the row beneath.
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card'])
    const methods = partOf(popup, 'methods') as HTMLElement
    const row = methods.querySelector('[data-checkout-methods-row]') as HTMLElement
    const savedRow = row.previousElementSibling as HTMLElement
    await expect(within(savedRow).getByRole('radio', { name: SAVED_VISA })).toBeChecked()
    await expect(within(row).getByRole('radio', { name: 'New Card' })).not.toBeChecked()
    await expect([gap(within(methods).getByText(SECURE), savedRow), gap(savedRow, row), ...round(box(savedRow).width, box(row).width)]).toEqual([16, 16, 544, 544])
    await expect([...row.children].map((option) => Math.round(box(option).width))).toEqual([180, 180, 180])
    // No card to give: the card's fields aren't there.
    await expect(fieldsOf(popup)).toEqual([])

    // What the press takes, and from which card: one line in Copy 12, as the note above it.
    const confirm = partOf(popup, 'confirm') as HTMLElement
    await expect(confirm).toHaveTextContent(CONFIRM_VISA)
    await expect([getComputedStyle(confirm).fontSize, getComputedStyle(confirm).color]).toEqual([getComputedStyle(within(methods).getByText(SECURE)).fontSize, getComputedStyle(within(methods).getByText(SECURE)).color])
    const [pay, cancel] = [mainButton(popup, PAY), within(popup).getByRole('button', { name: 'Cancel' })]
    await fontIn(pay)
    await expect(round(box(pay).width, box(cancel).width, box(pay).height)).toEqual([544, 544, 40])
    await expect(gap(pay, cancel)).toBe(8)
    await expect(pay).not.toHaveAttribute('aria-busy')
    await expect([within(popup).queryByRole('button', { name: 'Save card' }), within(popup).queryByRole('button', { name: SAVE_AND_PAY })]).toEqual([null, null])
    await expect(noticeOf(popup)).toBeNull()
    await expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' }))

    await expect(sentCounts()).toEqual([0, 0, 0])
    await expect(world.stripe.asked).toEqual([])
    await keptUnseen(popup, 'apple_pay')
    await keptUnseen(popup, 'google_pay')
  },
}

/**
 * On a phone: the checkout's phone layout, the saved card first in the stack and chosen (nothing for it to hold: no
 * card's fields), the line and "Pay £45" the popup's width. Left open, for the a11y check.
 */
export const PayOfferedMobile: Story = {
  name: 'A failed renewal: the saved card chosen first, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    const modal = modalOf(popup)
    await risen(popup, 80)
    await expect(round(box(modal).left, box(modal).width)).toEqual([16, 358])
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    const methods = partOf(popup, 'methods') as HTMLElement
    await expect(methods.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-methods', 'mobile')
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card'])
    await expect(within(methods).getByRole('radio', { name: SAVED_VISA })).toBeChecked()
    await expect([methods.querySelector('[data-selected-option]'), fieldsOf(popup)]).toEqual([null, []])
    const confirm = partOf(popup, 'confirm') as HTMLElement
    await expect(confirm).toHaveTextContent(CONFIRM_VISA)
    await expect(round(box(confirm).left - box(modal).left, box(confirm).width)).toEqual([16, 326])
    const [pay, cancel] = [mainButton(popup, PAY), within(popup).getByRole('button', { name: 'Cancel' })]
    await fontIn(pay)
    await expect(round(box(pay).width, box(cancel).width, box(pay).height)).toEqual([326, 326, 40])
    await expect(gap(pay, cancel)).toBe(8)
    await expect(sentCounts()).toEqual([0, 0, 0])
    await noSideways()
  },
}

/**
 * At 320 wide: "Pay £45" and the saved card's words whole. Then New Card chosen: "Save card and pay £45" on one line in
 * its button, Expiry above Security code (the W92h report's noticed 6). Nothing scrolls sideways.
 */
export const PayOfferedNarrow: Story = {
  name: 'A failed renewal, at 320 wide (not drawn)',
  ...on('membership', 'w320'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await risen(popup, 80)
    await expect(round(box(modalOf(popup)).left, box(modalOf(popup)).width)).toEqual([16, 288])
    const pay = mainButton(popup, PAY)
    await fontIn(pay)
    await expect(round(box(pay).width, box(pay).height)).toEqual([256, 40])
    const saved = within(popup).getByText(SAVED_VISA)
    await expect(saved).toBeVisible()
    await expect(saved.scrollWidth).toBeLessThanOrEqual(saved.clientWidth)
    await noSideways()

    await chooseNew(popup)
    const save = mainButton(popup, SAVE_AND_PAY)
    await fontIn(save)
    await expect(round(box(save).width, box(save).height)).toEqual([256, 40])
    await expect(save.scrollWidth).toBeLessThanOrEqual(save.clientWidth)
    await expect(expiryAndCode(popup).stacked).toBe(true)
    await expect(cutOffPrompts(popup)).toEqual([])
    await noSideways()
  },
}

/**
 * WQ227: New Card is second, to choose instead of the saved card. Chosen: the card's fields come, the line says the
 * card is saved first, and the button reads "Save card and pay £45". Choosing sends nothing. Left open, for the a11y
 * check.
 */
export const NewCardChosen: Story = {
  name: 'A failed renewal: New Card chosen instead, Save card and pay £45 (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'card'])
    const methods = partOf(popup, 'methods') as HTMLElement
    const row = methods.querySelector('[data-checkout-methods-row]') as HTMLElement
    const savedRow = row.previousElementSibling as HTMLElement
    await expect(within(savedRow).getByRole('radio', { name: SAVED_VISA })).not.toBeChecked()
    await expect(within(row).getByRole('radio', { name: 'New Card' })).toBeChecked()
    await expect([gap(within(methods).getByText(SECURE), savedRow), gap(savedRow, row), ...round(box(savedRow).width, box(row).width)]).toEqual([16, 16, 544, 544])
    await expect(fieldsOf(popup)).toEqual(FIELDS)
    await expect(confirmOf(popup)).toBe(CONFIRM_NEW)
    const [save, cancel] = [mainButton(popup, SAVE_AND_PAY), within(popup).getByRole('button', { name: 'Cancel' })]
    await fontIn(save)
    await expect(round(box(save).width, box(cancel).width, box(save).height)).toEqual([544, 544, 40])
    await expect(gap(save, cancel)).toBe(8)
    await expect(save).not.toHaveAttribute('aria-busy')
    await expect([within(popup).queryByRole('button', { name: 'Save card' }), within(popup).queryByRole('button', { name: PAY })]).toEqual([null, null])
    await expect(noticeOf(popup)).toBeNull()
    await expect(sentCounts()).toEqual([0, 0, 0])
    await expect(world.stripe.asked).toEqual([])
  },
}

/** On a phone: New Card chosen: opened in the stack to hold the card's fields, the saved card above it. Left open, for the a11y check. */
export const NewCardChosenMobile: Story = {
  name: 'A failed renewal: New Card chosen instead, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    const modal = modalOf(popup)
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    const methods = partOf(popup, 'methods') as HTMLElement
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'card'])
    const open = methods.querySelector('[data-selected-option]') as HTMLElement
    await expect(within(open).getByRole('radio', { name: 'New Card' })).toBeChecked()
    await expect(open.contains(methods.querySelector('[data-checkout-card-fields]'))).toBe(true)
    await expect(fieldsOf(popup)).toEqual(FIELDS)
    const confirm = partOf(popup, 'confirm') as HTMLElement
    await expect(confirm).toHaveTextContent(CONFIRM_NEW)
    await expect(round(box(confirm).left - box(modal).left, box(confirm).width)).toEqual([16, 326])
    const [save, cancel] = [mainButton(popup, SAVE_AND_PAY), within(popup).getByRole('button', { name: 'Cancel' })]
    await fontIn(save)
    await expect(round(box(save).width, box(cancel).width, box(save).height)).toEqual([326, 326, 40])
    await expect(gap(save, cancel)).toBe(8)
    await noSideways()
  },
}

/**
 * New Card chosen, a card typed and "Save card and pay £45" pressed. One press, three sends, each under its own key:
 * the card-save and the card's save (W92h's steps), then the payment, for this membership, with the amount the popup
 * showed and the card just saved. The card goes to Stripe once, to be saved; the payment is the Worker's to take. Then
 * the popup slides away, the toast says the payment was made, and the page reads again: active, with the new card.
 */
export const SavedAndPaid: Story = {
  name: 'Save card and pay: the card saved, then the payment taken (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))

    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'desktop')
    await expect(sentCounts()).toEqual([1, 1, 1])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]])
    const keys = [SETUP_CALL.mock.calls[0]?.[1] ?? '', SAVE_CALL.mock.calls[0]?.[1] ?? '', paymentKeys()[0] ?? '']
    await expect([new Set(keys).size, keys.every((key) => key.length >= 16)]).toEqual([3, true])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])

    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership'])
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2)
    // The failing card's Update card (primary) went as the card became active (its Update card is secondary): the
    // card's title takes the focus (the page's own rule, W92g).
    await waitFor(() => expect(document.activeElement).toBe(cardTitle(canvasElement)))
    await slidAway(popup)
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone: the toast 12 in from the top and each side; the card active again. */
export const SavedAndPaidMobile: Story = {
  name: 'Save card and pay, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(sentCounts()).toEqual([1, 1, 1])
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The saved card, chosen as the popup opens (WQ227; offered because the Worker's quote says it can be charged as
 * things stand): no card to give, so there are no card's fields; the button reads "Pay £45" and the line names the
 * card. One press sends only the payment, with the amount shown and that card; nothing is asked of Stripe by the page.
 * Paid: the toast, and the page active.
 */
export const PaidWithSavedCard: Story = {
  name: 'Pay with the saved card: Pay £45 (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await expect(chosenWay(popup)).toBe('saved_card')
    await expect(fieldsOf(popup)).toEqual([])
    await expect(confirmOf(popup)).toBe(CONFIRM_VISA)
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    const pay = mainButton(popup, PAY)
    await expect(within(popup).queryByRole('button', { name: SAVE_AND_PAY })).toBeNull()
    await expect(round(box(pay).width, box(pay).height)).toEqual([544, 40])
    await userEvent.click(pay)

    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'desktop')
    await expect(sentCounts()).toEqual([0, 0, 1])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: VISA }]])
    await expect(world.stripe.asked).toEqual([])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(membershipPresses(canvasElement)).toEqual(['Update card (••••1234)', 'Cancel membership'])
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2)
    // W94a: and the payments, so the renewal just paid is listed with its receipt.
    await waitFor(() => expect(PAYMENTS_READ).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.activeElement).toBe(cardTitle(canvasElement)))
    await slidAway(popup)
  },
}

/**
 * On a phone: New Card chosen and a card begun, then the saved card chosen again: the card's fields go, the line names
 * the saved card and the button reads "Pay £45" (the popup's width). Nothing was sent. Left open, for the a11y check.
 */
export const PayWithSavedCardMobile: Story = {
  name: 'New Card, then the saved card again, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await userEvent.type(within(popup).getByRole('textbox', { name: 'Name on card' }), 'Bob Test')
    await expect(mainButton(popup, SAVE_AND_PAY)).toBeVisible()
    await chooseSaved(popup)
    await expect(fieldsOf(popup)).toEqual([])
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    const [modal, confirm, pay] = [modalOf(popup), partOf(popup, 'confirm') as HTMLElement, mainButton(popup, PAY)]
    await expect(confirm).toHaveTextContent(CONFIRM_VISA)
    await expect(round(box(confirm).left - box(modal).left, box(confirm).width, box(pay).width)).toEqual([16, 326, 326])
    await expect(sentCounts()).toEqual([0, 0, 0])
    await noSideways()
  },
}

/** On a phone: pressed, paid; the toast in its place. */
export const PaidWithSavedCardMobile: Story = {
  name: 'Paid with the saved card, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: VISA }]])
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The bank declines the saved card: the bank's words, as the Worker gives them, above the buttons; nothing has changed
 * (the page behind, read again, still says Payment failed), and the popup offers what it did (it asks the Worker
 * again). Left open, for the a11y check.
 */
export const PayDeclined: Story = {
  name: 'Declined: the bank’s words, and nothing changed (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_DECLINED] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(DECLINED_WORDS))
    await expect(within(popup).getByRole('alert')).toHaveTextContent(DECLINED_WORDS)
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(toastSaysNow(canvasElement)).toBe('')

    await waitFor(() => expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2))
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await waitFor(() => expect(QUOTE_CALL).toHaveBeenCalledTimes(2))
    await settled(popup, PAY)
    await expect([chosenWay(popup), confirmOf(popup)]).toEqual(['saved_card', CONFIRM_VISA])
    await expect(sentCounts()).toEqual([0, 0, 1])
    // W94a: nothing was paid, so the payments are not read again.
    await expect(PAYMENTS_READ).toHaveBeenCalledTimes(1)
  },
}

/** On a phone: the words wrap in the popup's width. Pressed again it is a new press (a new key), and this time it is paid. */
export const PayDeclinedMobile: Story = {
  name: 'Declined, then paid on the next press, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_DECLINED] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(DECLINED_WORDS))
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect(gap(notice, partOf(popup, 'buttons') as HTMLElement)).toBe(32)
    await noSideways()

    await settled(popup, PAY)
    await userEvent.click(mainButton(popup, PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    const keys = paymentKeys()
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, false])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await slidAway(popup)
  },
}

/**
 * 3D Secure: the bank wants the customer to confirm the payment, which can't be done from here. The Worker's words
 * (the plan's draft). Asked again, the Worker says the payment can't be made online now, so the popup goes back to only
 * saving a card, the words still showing. Left open, for the a11y check.
 */
export const PayBankConfirmation: Story = {
  name: '3D Secure: Your bank wants to confirm this payment (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_BANK_CONFIRMATION], quote: [done(PAY_QUOTE), done(PAY_QUOTE_BANK_CONFIRMATION)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(BANK_WORDS))
    await quoteRead(popup, 'none')
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect([waysOf(popup), chosenWay(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', null])
    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await expect(noticeOf(popup)).toBe(BANK_WORDS)
    await partsApart(popup, ['line', 'methods', 'notice', 'buttons'])
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await expect(sentCounts()).toEqual([0, 0, 1])
    await expect(toastSaysNow(canvasElement)).toBe('')
    // The focus stays in the popup (the saved card's choice went).
    await expect(popup.contains(document.activeElement)).toBe(true)
  },
}

/**
 * On a phone, with a new card: the card is saved and the bank wants the payment confirmed. The popup says the card is
 * saved, then why the payment wasn't taken; behind it the Membership card names the new card, still unpaid.
 */
export const PayBankConfirmationMobile: Story = {
  name: '3D Secure after the card was saved, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_BANK_CONFIRMATION], quote: [done(PAY_QUOTE), done(PAY_QUOTE_BANK_CONFIRMATION)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    const words = `Your card is saved, but we couldn’t take your payment. ${BANK_WORDS}`
    await waitFor(() => expect(noticeOf(popup)).toBe(words))
    await quoteRead(popup, 'none')
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect(sentCounts()).toEqual([1, 1, 1])
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)']))
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await expect(toastSaysNow(canvasElement)).toBe('')
    // New Card again is another card: its fields are empty.
    await expect(await within(popup).findByRole('textbox', { name: 'Name on card' })).toHaveValue('')
    await expect(await within(popup).findByRole('textbox', { name: 'Card number' })).toHaveValue('')
    await noSideways()
  },
}

/**
 * The card saved, the payment refused (here the bank declines it). The popup says the card is saved, then why the
 * payment wasn't taken. The card just saved is now the saved card on offer, chosen: its fields are gone, the button
 * reads "Pay £45" and the line names it, so it is never given to Stripe a second time; behind the popup the Membership
 * card names the new card, still unpaid. "Pay £45" then sends only the payment, a new press, and it is paid.
 */
export const SavedNotPaid: Story = {
  name: 'Card saved but the payment refused: said so, then Pay £45 with it (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_DECLINED] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(`Your card is saved, but we couldn’t take your payment. ${DECLINED_WORDS}`))
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card'])
    await expect(within(popup).getByRole('radio', { name: SAVED_MASTERCARD })).toBeChecked()
    await expect(fieldsOf(popup)).toEqual([])
    await expect(confirmOf(popup)).toBe(CONFIRM_MASTERCARD)
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)']))
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await expect(sentCounts()).toEqual([1, 1, 1])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]])

    await settled(popup, PAY)
    await userEvent.click(mainButton(popup, PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    // Only the payment went again, under a new key: the card was given to Stripe once.
    await expect(sentCounts()).toEqual([1, 1, 2])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    await expect(paymentsSent()[1]).toEqual(['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }])
    await expect(paymentKeys()[0]).not.toBe(paymentKeys()[1])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await waitFor(() => expect(document.activeElement).toBe(cardTitle(canvasElement)))
    await slidAway(popup)
  },
}

/** On a phone, left open (for the a11y check): the words wrap in the popup's width, the saved card chosen in the stack. */
export const SavedNotPaidMobile: Story = {
  name: 'Card saved but the payment refused, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, pay: [PAY_DECLINED] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(`Your card is saved, but we couldn’t take your payment. ${DECLINED_WORDS}`))
    await settled(popup, PAY)
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect([chosenWay(popup), confirmOf(popup), fieldsOf(popup)]).toEqual(['saved_card', CONFIRM_MASTERCARD, []])
    await noSideways()
  },
}

/**
 * W92i2 (the batch 3 review's S1): the card saved, and its move of the membership still to be confirmed by Stripe (the
 * save says it is being confirmed), so the Worker refuses the payment before anything is sent: the card is still being
 * set up. The popup says the card is saved and to try again in a few minutes, and keeps that card on offer, chosen:
 * "Pay £45", no card's fields. It never asks for the card again, though the Worker's quote, asked again, names no
 * amount while the save is in hand (read alone, that quote would put the popup back to saving a card). Pressed again
 * too soon: the Worker's words alone, the card still on offer. Once the move is done, "Pay £45" is taken. One card-save
 * for the whole of it: the card was given to Stripe once, and each "Pay £45" is a press of its own.
 */
export const SavedNotReady: Story = {
  name: 'Card saved, not ready to charge yet: kept on offer, then Pay £45 once it is (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, save: [done(CARD_SAVED_CONFIRMING)], stepOpen: true }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(`Your card is saved, but we couldn’t take your payment. ${NOT_READY_WORDS}`))
    // Asked again, the Worker names the new card, not ready, and no amount: a save is in hand.
    await quoteAnswered(2)
    await settled(popup, PAY)
    await expect([waysOf(popup), chosenWay(popup), offerOf(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card', 'pay'])
    await expect(within(popup).getByRole('radio', { name: SAVED_MASTERCARD })).toBeChecked()
    await expect([fieldsOf(popup), confirmOf(popup)]).toEqual([[], CONFIRM_MASTERCARD])
    await expect([within(popup).queryByRole('button', { name: SAVE_AND_PAY }), within(popup).queryByRole('button', { name: 'Save card' })]).toEqual([null, null])
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(toastSaysNow(canvasElement)).toBe('')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)']))
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await expect(sentCounts()).toEqual([1, 1, 1])

    // Too soon: refused again before anything is sent, in the Worker's words alone; the card stays on offer.
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(NOT_READY_WORDS))
    await quoteAnswered(3)
    await settled(popup, PAY)
    await expect([chosenWay(popup), offerOf(popup), fieldsOf(popup), confirmOf(popup)]).toEqual(['saved_card', 'pay', [], CONFIRM_MASTERCARD])
    await expect(within(popup).queryByRole('button', { name: 'Save card' })).toBeNull()

    // Stripe has moved the membership to the card.
    cardStepDone()
    await userEvent.click(mainButton(popup, PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await expect(sentCounts()).toEqual([1, 1, 3])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    const sent = ['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]
    await expect(paymentsSent()).toEqual([sent, sent, sent])
    await expect(new Set(paymentKeys()).size).toBe(3)
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await slidAway(popup)
  },
}

/** On a phone, left open (for the a11y check): the words wrap in the popup's width, the card just saved chosen in the stack, no card's fields. */
export const SavedNotReadyMobile: Story = {
  name: 'Card saved, not ready to charge yet, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, save: [done(CARD_SAVED_CONFIRMING)], stepOpen: true }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe(`Your card is saved, but we couldn’t take your payment. ${NOT_READY_WORDS}`))
    await quoteAnswered(2)
    await settled(popup, PAY)
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect([chosenWay(popup), offerOf(popup), confirmOf(popup), fieldsOf(popup)]).toEqual(['saved_card', 'pay', CONFIRM_MASTERCARD, []])
    await expect(Math.round(box(mainButton(popup, PAY)).width)).toBe(326)
    await noSideways()
  },
}

/**
 * No payment without the card saved, 1: the bank refuses the typed card (its own words under the card's fields, as
 * W92h's). The Worker is never given the card-save and no payment is sent; the membership and its card are as they
 * were, and the button still reads "Save card and pay £45".
 */
export const CardRefusedNoPayment: Story = {
  name: 'The bank refuses the new card: nothing saved, no payment sent (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, stripe: { card: CARD_DECLINED } }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(popup.querySelector('[data-card-words]')).toHaveTextContent('Your card was declined.'))
    await settled(popup, SAVE_AND_PAY)
    await expect(sentCounts()).toEqual([1, 0, 0])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    await expect([noticeOf(popup), confirmOf(popup)]).toEqual([null, CONFIRM_NEW])
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect([statusOf(canvasElement), membershipPresses(canvasElement)]).toEqual(['payment_failed', ['Update card (••••1234)']])
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(1)
  },
}

/**
 * No payment without the card saved, 2: the Worker refuses to save the card (here one that can't be charged later). Its
 * words show; no payment is sent, from the new card or from the saved one; the button still reads "Save card and pay
 * £45", and the saved card is still the old one.
 */
export const SaveRefusedNoPayment: Story = {
  name: 'The Worker refuses to save the new card: no payment sent (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, save: [CARD_NOT_REUSABLE] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe('This card can’t be used for future payments, so it hasn’t been saved. Please use a different card.'))
    await settled(popup, SAVE_AND_PAY)
    await expect(sentCounts()).toEqual([1, 1, 0])
    await expect([chosenWay(popup), confirmOf(popup)]).toEqual(['card', CONFIRM_NEW])
    await expect(within(popup).getByRole('radio', { name: SAVED_VISA })).not.toBeChecked()
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect([statusOf(canvasElement), membershipPresses(canvasElement)]).toEqual(['payment_failed', ['Update card (••••1234)']])
  },
}

/**
 * No payment without the card saved, 3: the card's save gets no answer (and had gone through). The popup says so and
 * sends no payment: nobody has said the card is saved. Pressed again it is the same press for the save (the same
 * card-save under the same key: the card isn't given to Stripe again), the Worker answers that the card is saved, and
 * the payment follows, from that card, for the amount the button names.
 */
export const SaveNoAnswerThenPaid: Story = {
  name: 'The save gets no answer on the way to a payment: no payment until the card is saved (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, save: ['lost', done(CARD_SAVED)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t confirm that your card was saved. Please try again.'))
    await settled(popup, SAVE_AND_PAY)
    await expect(sentCounts()).toEqual([1, 1, 0])
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect(statusOf(canvasElement)).toBe('payment_failed')

    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await expect(sentCounts()).toEqual([1, 2, 1])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    const saves = SAVE_CALL.mock.calls as Parameters<AccountWrites['cardSave']>[]
    await expect([saves.map((call) => call[2]), saves[0]?.[1] === saves[1]?.[1]]).toEqual([['seti_story1', 'seti_story1'], true])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await slidAway(popup)
  },
}

/**
 * The W92h report's noticed 5: a membership whose read names no card. WQ228 (W92i2): its button reads "Add card" (there
 * is none to update), as the popup it opens does (Add card, no line under the title). Saved: "Card added", and the
 * button is Update card, naming the new card.
 */
export const AddFromMembership: Story = {
  name: 'From the Membership card with no card named: Add card, Card added',
  ...on('membership'),
  beforeEach: fresh({ memberships: { memberships: [{ ...ACTIVE, card: null }] } }),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Add card' })).toBeVisible()
    await expect(membershipPresses(canvasElement)).toEqual(['Add card', 'Cancel membership'])
    const popup = await opened(canvasElement, 'Add card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await expect(within(popup).getByRole('heading', { level: 2 })).toHaveTextContent('Add card')
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).not.toBeNull()
    await drawnOnDesktop(popup, ['methods', 'buttons'])
    await expect(partOf(popup, 'line')).toBeNull()
    await expect(modalOf(popup)).toHaveAttribute('data-mode', 'add')
    // No failed renewal: nothing is asked of a payment.
    await expect([offerOf(popup), QUOTE_CALL.mock.calls.length]).toEqual([null, 0])
    await saveTyped(popup)

    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Update card ending 4444' })))
    await slidAway(popup)
    await expect(PAY_CALL).not.toHaveBeenCalled()
  },
}

/** On a phone: Add card as its phone frame draws it (1180:24257); saved, "Card added" in its place. */
export const AddFromMembershipMobile: Story = {
  name: 'From the Membership card with no card named, on a phone',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ memberships: { memberships: [{ ...ACTIVE, card: null }] } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await drawnOnPhone(popup, ['methods', 'buttons'])
    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * W110, not drawn: a membership from Wix whose payment day came with no card. Saving the card takes the payment itself, so
 * the popup says so as it does for a failed renewal ("Save card and pay £45"), with nothing else asked of the Worker.
 */
export const AddFromWixDue: Story = {
  name: 'A membership from Wix, its payment due: Add card, Save card and pay (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ memberships: { memberships: [WAITING_PAYMENT_DUE] } }),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Add card' })).toBeVisible()
    const popup = await opened(canvasElement, 'Add card')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await partsApart(popup, ['methods', 'confirm', 'buttons'])
    await expect(confirmOf(popup)).toEqual(CONFIRM_NEW)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card added')
    // The card's two presses and no payment of its own.
    await expect([QUOTE_CALL.mock.calls.length, SAVE_CALL.mock.calls.length, PAY_CALL.mock.calls.length]).toEqual([0, 1, 0])
    await slidAway(popup)
  },
}

/**
 * A failed renewal and no card saved: the button reads "Add card" (WQ228) and opens Add card, with "Save card and pay
 * £45" and nothing else to choose but how the card is given (no saved card to offer, and nothing said of that: the
 * popup is how one is added). Saved and paid: the payment's toast (not "Card added"), and the card active with the new
 * card.
 */
export const AddAndPay: Story = {
  name: 'A failed renewal with no card saved: Add card, Save card and pay (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING_NO_CARD),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('button', { name: 'Add card' })).toBeVisible()
    await expect(membershipPresses(canvasElement)).toEqual(['Add card'])
    const popup = await openedToPay(canvasElement, 'Add card')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await partsApart(popup, ['methods', 'confirm', 'buttons'])
    await expect([waysOf(popup), chosenWay(popup), noticeOf(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', null, CONFIRM_NEW])
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))

    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await expect(sentCounts()).toEqual([1, 1, 1])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership'])
    await slidAway(popup)
  },
}

/** On a phone, left open (for the a11y check): Add card with the payment offered. */
export const AddAndPayMobile: Story = {
  name: 'A failed renewal with no card saved, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh(FAILING_NO_CARD),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement, 'Add card')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await partsApart(popup, ['methods', 'confirm', 'buttons'])
    await expect([waysOf(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], CONFIRM_NEW])
    await expect(Math.round(box(mainButton(popup, SAVE_AND_PAY)).width)).toBe(326)
    await noSideways()
  },
}

/**
 * The Dashboard's failed payment: Update card (••••1234) opens the same popup, for the membership the item names. Paid
 * with the saved card: the toast, the Dashboard is read again and the item is gone; its button went with it, so the
 * greeting takes the focus. The popup slides away whole all the same.
 */
export const PaidFromDashboard: Story = {
  name: 'From the Dashboard’s failed payment: paid, and the item gone (not drawn)',
  ...on('dashboard'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const before = await attentionRead(canvasElement)
    await expect(before).toContain('Membership payment failed')
    const popup = await openedToPay(canvasElement)
    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', 'membership-failed']])
    await expect(within(canvasElement).getByRole('dialog', { name: 'Update card' })).toBe(popup)
    await expect(chosenWay(popup)).toBe('saved_card')
    await userEvent.click(mainButton(popup, PAY))

    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'desktop')
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: VISA }]])
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(before.filter((title) => title !== 'Membership payment failed')))
    await expect(DASHBOARD_READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })))
    await slidAway(popup)
    await expect(popup.isConnected).toBe(true)
  },
}

/** On a phone, with a new card: saved and paid, so the failed payment and the card expiring are both gone. */
export const PaidFromDashboardMobile: Story = {
  name: 'From the Dashboard’s failed payment: Save card and pay, on a phone (not drawn)',
  ...on('dashboard', 'mobile'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const before = await attentionRead(canvasElement)
    // Both the items this press takes away were there to begin with.
    await expect(before).toContain('Membership payment failed')
    await expect(before).toContain('Card expiring')
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(before.filter((title) => title !== 'Membership payment failed' && title !== 'Card expiring')))
    await expect(sentCounts()).toEqual([1, 1, 1])
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The W92h report's noticed 5 on the Dashboard: the failed payment's item names no card. WQ230 (W92i3): its button
 * reads "Add card" (the Membership card's rule, WQ228; it read "Update card"), its line ends "Add a card to keep your
 * membership.", and it opens the popup as Add card, with the payment offered. Left open, for the a11y check.
 */
export const AddFromDashboard: Story = {
  name: 'From the Dashboard’s failed payment with no card named: Add card (not drawn)',
  ...on('dashboard'),
  beforeEach: fresh({
    dashboard: { ...EVERY_ATTENTION, attention: EVERY_ATTENTION.attention.map((item) => (item.kind === 'payment_failed' ? { ...item, card: null } : item)) },
    renewal: { card: null },
  }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const item = (await canvas.findByRole('heading', { level: 3, name: 'Membership payment failed' })).closest('[data-attention-card]') as HTMLElement
    await expect(within(item).getByText('We couldn’t take £45 on 12 November. We’ll try again on 13 November. Add a card to keep your membership.')).toBeVisible()
    await expect([...item.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Add card'])
    await expect(canvas.queryByRole('button', { name: /Update card/ })).toBeNull()
    const popup = await openedToPay(canvasElement, 'Add card')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await expect(partOf(popup, 'line')).toBeNull()
    await expect([waysOf(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], CONFIRM_NEW])
    await expect(mainButton(popup, SAVE_AND_PAY)).toBeVisible()
  },
}

/**
 * WQ229 (W92i3): while the Worker is asked what there is to pay, no way to pay is chosen for the customer: the ways to
 * give a card are offered with none chosen and no card's fields (they were opened, then taken away when the quote said
 * the saved card can pay: the popup changed shape under the customer), a quiet "Checking your payment…" stands where
 * the confirm line will (for the eye; a screen reader has the button's own words), and the button shows its ring. No
 * saved card is offered yet, and no press sends anything. Then the answer, nothing touched: the saved card chosen
 * (WQ227), "Pay £45", the focus still on Close. The popup takes its shape once: the saved card's row is added, and the
 * quiet line becomes the confirm line.
 */
export const QuoteAsking: Story = {
  name: 'While the payment is being checked: no way chosen, then the saved card (WQ229)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    await risen(popup, 'middle')
    const button = saveButton(popup)
    await expect(button).toHaveAttribute('aria-busy', 'true')
    await expect(busyWords(popup)).toEqual(['Checking your payment'])
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], null, []])
    await expect([confirmOf(popup), noticeOf(popup), checkingOf(popup)]).toEqual([null, null, CHECKING_LINE])
    await partsApart(popup, ['line', 'methods', 'checking', 'buttons'])
    // The quiet line: the note's size and colour (Copy 12, Text/Muted Primary), and not read out twice.
    const [checking, secure] = [partOf(popup, 'checking') as HTMLElement, within(popup).getByText(SECURE)]
    await expect([getComputedStyle(checking).fontSize, getComputedStyle(checking).color]).toEqual([getComputedStyle(secure).fontSize, getComputedStyle(secure).color])
    await expect(checking).toHaveAttribute('aria-hidden', 'true')
    // Nothing a way asks for is drawn: under the note, only the row of ways.
    const methods = partOf(popup, 'methods') as HTMLElement
    await expect([...(methods.querySelector('[data-checkout-methods]') as HTMLElement).children].map((part) => part.tagName)).toEqual(['P', 'DIV'])
    // The popup can still be left: only a press on its way holds it open.
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeEnabled()
    const close = within(popup).getByRole('button', { name: 'Close' })
    await expect(document.activeElement).toBe(close)
    const asking = heightOf(popup)

    held.answer()
    await quoteRead(popup, 'pay')
    await settled(popup, PAY)
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card', []])
    await expect([confirmOf(popup), checkingOf(popup), busyWords(popup).filter(Boolean)]).toEqual([CONFIRM_VISA, null, []])
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    await expect(document.activeElement).toBe(close)
    // One change of shape, and only by the saved card's own row (52 and the 16 above it): the card's fields were never there.
    await expect([asking, heightOf(popup)]).toEqual([355, 423])
    await expect([...sentCounts(), world.stripe.asked]).toEqual([0, 0, 0, []])
  },
}

/**
 * WQ229, with no card saved (Add card): there is no saved card for the quote to choose, so the popup opens on a card's
 * fields, as it always did, with the quiet line where the confirm line will stand. When the quote arrives it doesn't
 * change shape at all: the quiet line becomes the confirm line, and Save card "Save card and pay £45". (Holding the
 * fields back here, as Update card does, would make this popup grow by its fields; before W92i3 it grew by the confirm
 * line alone.)
 */
export const QuoteAskingNoSavedCard: Story = {
  name: 'While the payment is being checked, no card saved: a card’s fields from the start, nothing moves (WQ229)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING_NO_CARD, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement, 'Add card')
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await risen(popup, 'middle')
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup), checkingOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', FIELDS, CHECKING_LINE])
    await partsApart(popup, ['methods', 'checking', 'buttons'])
    await expect(saveButton(popup)).toHaveAttribute('aria-busy', 'true')
    const [asking, top] = [heightOf(popup), Math.round(box(modalOf(popup)).top)]

    held.answer()
    await quoteRead(popup, 'pay')
    await settled(popup, SAVE_AND_PAY)
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', FIELDS])
    await expect([confirmOf(popup), checkingOf(popup)]).toEqual([CONFIRM_NEW, null])
    await partsApart(popup, ['methods', 'confirm', 'buttons'])
    // Nothing moved: the same height, in the same place.
    await expect([heightOf(popup), Math.round(box(modalOf(popup)).top)]).toEqual([asking, top])
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * WQ229 on a device with neither wallet: there is no choice of ways to draw (WQ175), so while the quote is read the
 * popup holds the note and the quiet line only; then the saved card chosen, New Card under it.
 */
export const QuoteAskingNoWallets: Story = {
  name: 'While the payment is being checked, neither wallet: nothing to choose yet (WQ229)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, stripe: { wallets: { applePay: false, googlePay: false } }, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement, 'Update card (••••1234)', false)
    await expect([waysOf(popup), fieldsOf(popup), checkingOf(popup)]).toEqual([[], [], CHECKING_LINE])
    await expect(within(popup).getByText(SECURE)).toBeVisible()
    await partsApart(popup, ['line', 'methods', 'checking', 'buttons'])

    held.answer()
    await quoteRead(popup, 'pay')
    await settled(popup, PAY)
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup), confirmOf(popup)]).toEqual([['saved_card', 'card'], 'saved_card', [], CONFIRM_VISA])
  },
}

/**
 * A wallet picked while the quote is read is chosen at once (the customer's own choice: WQ229 only holds back the
 * popup's). Its own button doesn't stand in until its line can say what its press takes, and no press sends anything.
 * Then the answer: the wallet's button in place, its line naming the amount. WQ227: the saved card is offered then, but
 * not chosen over the way the customer picked: their choice is never changed under them.
 */
export const QuoteAskingWalletPicked: Story = {
  name: 'A wallet picked while the payment is checked: chosen at once, its button once the amount is known (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    await userEvent.click(within(popup).getByRole('radio', { name: 'Apple Pay' }))
    await stripeHasSaid()
    await expect([chosenWay(popup), fieldsOf(popup)]).toEqual(['apple_pay', []])
    await expect(popup.querySelector('[data-card-popup="save-place"] [data-wallet-chosen]')).toBeNull()
    await expect(saveButton(popup)).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(saveButton(popup))
    await expect([...sentCounts(), world.stripe.asked]).toEqual([0, 0, 0, []])

    held.answer()
    await quoteRead(popup, 'pay')
    await expect(await walletButton(popup, 'apple_pay')).toBeVisible()
    await expect(within(popup).getByText('Save your card and pay £45 with Apple Pay using the button below')).toBeVisible()
    await expect(busyWords(popup).filter(Boolean)).toEqual([])
    await expect([waysOf(popup), chosenWay(popup), checkingOf(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'apple_pay', null])
  },
}

/**
 * A card picked while the quote is read: its fields open at once (the customer's own doing), and they go into them.
 * WQ227: when the quote arrives they keep New Card: the saved card comes on offer above it, not chosen, and the field
 * they are in stays under their hands with the focus and what they typed. "Save card and pay £45".
 */
export const QuoteAskingCardPicked: Story = {
  name: 'A card picked while the payment is checked: its fields open then, and New Card is kept (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    await userEvent.click(within(popup).getByRole('radio', { name: 'Card' }))
    await expect([chosenWay(popup), fieldsOf(popup), checkingOf(popup)]).toEqual(['card', FIELDS, CHECKING_LINE])
    const name = within(popup).getByRole('textbox', { name: 'Name on card' })
    await userEvent.type(name, 'Bob Test')
    await expect(document.activeElement).toBe(name)
    const before = heightOf(popup)

    held.answer()
    await quoteRead(popup, 'pay')
    await settled(popup, SAVE_AND_PAY)
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'card'])
    await expect(within(popup).getByRole('radio', { name: SAVED_VISA })).not.toBeChecked()
    await expect(within(popup).getByRole('radio', { name: 'New Card' })).toBeChecked()
    await expect([fieldsOf(popup), confirmOf(popup), checkingOf(popup)]).toEqual([FIELDS, CONFIRM_NEW, null])
    await expect([document.activeElement, (name as HTMLInputElement).value]).toEqual([name, 'Bob Test'])
    // Only the saved card's row is added above what they are doing.
    await expect(heightOf(popup) - before).toBe(68)
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * WQ227: what a customer did with the ways to pay while the quote was read stands when it arrives, though the focus
 * has left them since (Safari gives a tapped choice no focus; a field tapped away from has none): `does`, then the
 * focus put on Close, then the quote. The saved card comes on offer, not chosen: `kept` is still the way chosen, what
 * was typed is still there, and nothing was sent.
 */
const keptThoughFocusLeft =
  (does: (popup: HTMLElement) => Promise<void>, kept: 'card' | 'apple_pay', opens = 'Update card (••••1234)'): NonNullable<Story['play']> =>
  async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement, opens)
    await does(popup)
    const close = within(popup).getByRole('button', { name: 'Close' })
    close.focus()
    await expect(document.activeElement).toBe(close)

    held.answer()
    await quoteRead(popup, 'pay')
    await stripeHasSaid()
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], kept])
    await expect(within(popup).getByRole('radio', { name: SAVED_VISA })).not.toBeChecked()
    await expect(sentCounts()).toEqual([0, 0, 0])
  }
/** What the card's own two fields hold (Name on card, Postcode), and Stripe's card number (the fake's). */
const typedIn = (popup: HTMLElement): string[] => ['Card number', 'Name on card', 'Postcode'].map((name) => (within(popup).getByRole('textbox', { name }) as HTMLInputElement).value)

/** WQ227: a way picked while the quote is read (Apple Pay), the focus elsewhere since: Apple Pay is still the way chosen. */
export const QuoteAskingWayPicked: Story = {
  name: 'A way picked while the payment is checked, the focus elsewhere since: kept (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: keptThoughFocusLeft(async (popup) => {
    await userEvent.click(within(popup).getByRole('radio', { name: 'Apple Pay' }))
    await expect(chosenWay(popup)).toBe('apple_pay')
  }, 'apple_pay'),
}

/**
 * WQ227: a card picked and begun while the quote is read (its number, the name, the postcode), the focus elsewhere
 * since: New Card kept, with what was typed. (WQ229: on Update card the card's fields are only there once the customer
 * has picked a card. A field typed in with nothing picked, W92i2's three stories, can only be on Add card now: below.)
 */
export const QuoteAskingCardBegun: Story = {
  name: 'A card picked and begun while the payment is checked, the focus elsewhere since: New Card kept (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async (context) => {
    await keptThoughFocusLeft(async (popup) => {
      await userEvent.click(within(popup).getByRole('radio', { name: 'Card' }))
      await userEvent.type(await within(popup).findByRole('textbox', { name: 'Card number' }), '4242')
      await userEvent.type(within(popup).getByRole('textbox', { name: 'Name on card' }), 'Bob Test')
      await userEvent.type(within(popup).getByRole('textbox', { name: 'Postcode' }), 'HX7 6AA')
    }, 'card')(context)
    const popup = popupOf(context.canvasElement)
    await expect([fieldsOf(popup), typedIn(popup)]).toEqual([FIELDS, ['4242', 'Bob Test', 'HX7 6AA']])
  },
}

/**
 * The page behind the popup said no card is saved (so it opened as Add card, on a card's fields: WQ229), and the quote
 * then names a saved card that can pay (one saved since the page was read).
 */
const FAILING_CARD_NOT_SHOWN: Script = { memberships: { memberships: [{ ...PAYMENT_FAILED, card: null }] } }
/**
 * WQ227 on Add card, whose fields are there from the start: `field` typed in while the quote is read, with no way
 * picked and the focus elsewhere since. The quote names a saved card that can pay: it comes on offer, not chosen, and
 * the card being typed is kept with what was typed. Typed by the keyboard alone (the focus put in the field, no press
 * on it): a press among the ways to pay counts by itself (the W92i2 report's noticed 9), and this is each field's own.
 */
const typedOnAddCard = (field: 'Card number' | 'Name on card' | 'Postcode', typed: string, holds: string[]): Pick<Story, 'beforeEach' | 'play'> => ({
  beforeEach: fresh({ ...FAILING_CARD_NOT_SHOWN, hold: 'quote' }),
  play: async (context) => {
    await keptThoughFocusLeft(
      async (popup) => {
        await expect([chosenWay(popup), fieldsOf(popup)]).toEqual(['card', FIELDS])
        const input = within(popup).getByRole('textbox', { name: field })
        input.focus()
        await userEvent.type(input, typed, { skipClick: true })
      },
      'card',
      'Add card',
    )(context)
    const popup = popupOf(context.canvasElement)
    await expect([fieldsOf(popup), typedIn(popup)]).toEqual([FIELDS, holds])
  },
})

/** A card number begun in Stripe's field on Add card while the quote is read: New Card kept, with what was typed. */
export const QuoteAskingAddCardNumberBegun: Story = {
  name: 'Add card: a card number begun while the payment is checked, the focus elsewhere since: New Card kept (not drawn)',
  ...on('membership'),
  ...typedOnAddCard('Card number', '4242', ['4242', '', '']),
}

/** A name typed on Add card while the quote is read: New Card kept, with the name. */
export const QuoteAskingAddCardNameTyped: Story = {
  name: 'Add card: a name typed while the payment is checked, the focus elsewhere since: New Card kept (not drawn)',
  ...on('membership'),
  ...typedOnAddCard('Name on card', 'Bob Test', ['', 'Bob Test', '']),
}

/** A postcode typed on Add card while the quote is read: New Card kept, with the postcode. */
export const QuoteAskingAddCardPostcodeTyped: Story = {
  name: 'Add card: a postcode typed while the payment is checked, the focus elsewhere since: New Card kept (not drawn)',
  ...on('membership'),
  ...typedOnAddCard('Postcode', 'HX7 6AA', ['', '', 'HX7 6AA']),
}

/**
 * W92i3 (the W92i2 report's noticed 9): a press among the ways to pay that picks none (here on the note; on Safari, a
 * tap that gives nothing the focus), the focus elsewhere since, counts as the customer's doing: the saved card comes on
 * offer, not chosen, and the popup is on New Card with its fields.
 */
export const QuoteAskingBoxPressed: Story = {
  name: 'A press among the ways to pay while the payment is checked, none picked: the saved card not chosen for them (noticed 9)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async (context) => {
    await keptThoughFocusLeft(async (popup) => {
      await userEvent.click(within(popup).getByText(SECURE))
      await expect([chosenWay(popup), fieldsOf(popup)]).toEqual([null, []])
    }, 'card')(context)
    const popup = popupOf(context.canvasElement)
    await expect([fieldsOf(popup), confirmOf(popup)]).toEqual([FIELDS, CONFIRM_NEW])
  },
}

/**
 * WQ227, by the keyboard: the focus on one of the ways (none chosen yet: Tab goes to the first) as the quote arrives.
 * The saved card comes on offer, not chosen; the popup is on New Card, and the focus stays where it was.
 */
export const QuoteAskingFocusInWays: Story = {
  name: 'The focus among the ways to pay as the payment is checked: the saved card not chosen for them (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    const card = within(popup).getByRole('radio', { name: 'Card' })
    card.focus()
    await expect([document.activeElement, chosenWay(popup)]).toEqual([card, null])

    held.answer()
    await quoteRead(popup, 'pay')
    await settled(popup, SAVE_AND_PAY)
    await expect([waysOf(popup), chosenWay(popup), fieldsOf(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'card', FIELDS])
    await expect(document.activeElement).toBe(within(popup).getByRole('radio', { name: 'New Card' }))
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * Left open while the Worker is still being asked (for the a11y check, and the W92i3 report's picture of what a
 * customer sees until the quote arrives): the ways to give a card, none chosen (WQ229), the quiet line and the button's
 * ring. The saved card is chosen (WQ227), or New Card, only once the quote is read: the stories above.
 */
export const QuoteStillAsking: Story = {
  name: 'While the payment is being checked, left open (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], null])
    await expect([fieldsOf(popup), checkingOf(popup), busyWords(popup)]).toEqual([[], CHECKING_LINE, ['Checking your payment']])
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * On a phone, left open (for the a11y check): the stack of ways with none opened, the quiet line and the buttons the
 * popup's width. Nothing scrolls sideways.
 */
export const QuoteStillAskingMobile: Story = {
  name: 'While the payment is being checked, on a phone, left open (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    const modal = modalOf(popup)
    await risen(popup, 80)
    await partsApart(popup, ['line', 'methods', 'checking', 'buttons'])
    const methods = partOf(popup, 'methods') as HTMLElement
    await expect(methods.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-methods', 'mobile')
    await expect([waysOf(popup), chosenWay(popup), methods.querySelector('[data-selected-option]'), fieldsOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], null, null, []])
    const checking = partOf(popup, 'checking') as HTMLElement
    await expect(checking).toHaveTextContent(CHECKING_LINE)
    await expect(round(box(checking).left - box(modal).left, box(checking).width)).toEqual([16, 326])
    await expect(sentCounts()).toEqual([0, 0, 0])
    await noSideways()
  },
}

/**
 * A wallet chosen while a payment is offered: its own button stands in (as on W92h's popup), the line over it naming
 * the amount, so the line above the buttons gives way. Its sheet still only saves the card (Stripe's sheet for a
 * card-save shows no amount); agreed, the card is saved and then the payment is taken from it, as a typed card's.
 */
export const WalletPays: Story = {
  name: 'A wallet while a payment is offered: its line names the amount (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(within(popup).getByRole('radio', { name: 'Google Pay' }))
    const button = await walletButton(popup, 'google_pay')
    await expect(within(popup).getByText('Save your card and pay £45 with Google Pay using the button below')).toBeVisible()
    await partsApart(popup, ['line', 'methods', 'buttons'])
    await expect(within(popup).queryByRole('button', { name: SAVE_AND_PAY })).toBeNull()
    await userEvent.click(button)

    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    // The sheet is for saving a card (nothing to pay in it); the payment is the Worker's, from the card it saved.
    await expect(world.stripe.asked.map((asked) => asked.replace(' recurring', ''))).toEqual(['sheet setup 0', 'wallet setup'])
    await expect(sentCounts()).toEqual([1, 1, 1])
    await expect(paymentsSent()).toEqual([['story-login', 'membership-failed', { amount: '45.00', card: MASTERCARD }]])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await slidAway(popup)
  },
}

/**
 * While the payment is being taken nothing closes the popup (its answer must be seen): the button shows its ring and
 * keeps the focus ("Taking your payment" for a screen reader), Close and Cancel can't be pressed, Esc and the shade do
 * nothing, the ways to pay can't be changed, and a second press sends nothing more.
 */
export const PayingNow: Story = {
  name: 'While the payment is being taken (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, hold: 'pay' }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    const pay = mainButton(popup, PAY)
    await userEvent.click(pay)
    await waitFor(() => expect(PAY_CALL).toHaveBeenCalledTimes(1))
    await expect(pay).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(pay)
    await expect(busyWords(popup)).toEqual(['Taking your payment'])
    await expect(within(popup).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(within(popup).getByRole('button', { name: 'Close' })).toHaveAttribute('aria-disabled', 'true')
    await expect((partOf(popup, 'methods') as HTMLElement).inert).toBe(true)

    await userEvent.keyboard('{Escape}')
    await userEvent.click(popup.parentElement as HTMLElement)
    await userEvent.click(within(popup).getByRole('button', { name: 'Close' }))
    await userEvent.click(pay)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(sentCounts()).toEqual([0, 0, 1])

    held.answer()
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await slidAway(popup)
  },
}

/**
 * The Worker says the renewal can't be paid from here (its last payment is still being confirmed): its words show
 * where a refusal's do, the popup only saves a card (W92h's own: "Save card", no saved card offered), and the page
 * behind, which showed a payment to make, reads again. Saving a card still works, and takes nothing.
 */
export const NothingToPayHere: Story = {
  name: 'Nothing to pay from here: the Worker’s words, and the popup only saves a card (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, quote: [done(PAY_QUOTE_STILL_CONFIRMING)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement, 'Update card (••••1234)', 'none')
    const words = 'We’re still confirming your last payment with our payment provider. You don’t need to pay again.'
    await expect(noticeOf(popup)).toBe(words)
    await expect(within(popup).getByRole('alert')).toHaveTextContent(words)
    await partsApart(popup, ['line', 'methods', 'notice', 'buttons'])
    await expect([waysOf(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], null])
    await expect(saveButton(popup)).not.toHaveAttribute('aria-busy')
    await waitFor(() => expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2))

    await saveTyped(popup)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Card replaced')
    await expect(sentCounts()).toEqual([1, 1, 0])
    await slidAway(popup)
  },
}

/** On a phone, left open (for the a11y check): the Worker's words wrap in the popup's width. */
export const NothingToPayHereMobile: Story = {
  name: 'Nothing to pay from here, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, quote: [done(PAY_QUOTE_STILL_CONFIRMING)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement, 'Update card (••••1234)', 'none')
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(notice).toHaveTextContent('We’re still confirming your last payment with our payment provider. You don’t need to pay again.')
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await expect(saveButton(popup)).toBeVisible()
    await noSideways()
  },
}

/**
 * W92i2 (the batch 3 review's S1): opened while the saved card is still being set up (a save of it is in hand: R4, it
 * can't be charged yet). The Worker names no amount, so the popup never reads "Save card and pay £45" over "try again
 * in a few minutes" (it did before W92i2): the Worker's words show, no payment is offered and no saved card, and the
 * popup is W92h's own (Update card, "Save card"). The page behind reads again. Left open, for the a11y check.
 */
export const CardNotReady: Story = {
  name: 'The saved card still being set up: the Worker’s words, and no payment offered (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, renewal: { settingUp: true } }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement, 'Update card (••••1234)', 'none')
    await expect(noticeOf(popup)).toBe(NOT_READY_WORDS)
    await expect(within(popup).getByRole('alert')).toHaveTextContent(NOT_READY_WORDS)
    await expect([waysOf(popup), chosenWay(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', null])
    await expect(saveButton(popup)).not.toHaveAttribute('aria-busy')
    await expect(within(popup).queryByRole('button', { name: SAVE_AND_PAY })).toBeNull()
    await partsApart(popup, ['line', 'methods', 'notice', 'buttons'])
    await waitFor(() => expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2))
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * The saved card isn't the membership's card and no save is in hand (R4: the old card is never charged), so it is
 * never offered to pay with, and only a card saved now can pay: "Save card and pay £45" alone. W92i2: nothing is said
 * over it (waiting a few minutes would change nothing). Left open, for the a11y check.
 */
export const CardNotMoved: Story = {
  name: 'The saved card can’t be charged, no save in hand: only a card saved now can pay (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, quote: [done(PAY_QUOTE_CARD_NOT_MOVED)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await expect([waysOf(popup), chosenWay(popup), confirmOf(popup), noticeOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card', CONFIRM_NEW, null])
    await expect(mainButton(popup, SAVE_AND_PAY)).not.toHaveAttribute('aria-busy')
    await partsApart(popup, ['line', 'methods', 'confirm', 'buttons'])
    // The quote is what the page shows: nothing to read again.
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(1)
  },
}

/**
 * The quote gets no answer: the popup says it will only save a card (it can't say what a payment would take), and is
 * W92h's own. Left open, for the a11y check.
 */
export const QuoteNoAnswer: Story = {
  name: 'The payment can’t be checked: the popup only saves a card, and says so (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, quote: [NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement, 'Update card (••••1234)', 'none')
    await expect(noticeOf(popup)).toBe('We couldn’t check your payment just now, so this will only save your card.')
    await expect([waysOf(popup), confirmOf(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], null])
    await expect(saveButton(popup)).not.toHaveAttribute('aria-busy')
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(1)
    await expect(sentCounts()).toEqual([0, 0, 0])
  },
}

/**
 * The amount changes between the quote and the press (R7): the press sends back the £45 the popup showed, the Worker
 * takes nothing and answers the figures as they now are, and the popup shows them at once (no second read): "Pay
 * £44.12", the line too. Pressed again, that amount is what is sent, a new press, and it is paid.
 */
export const FiguresChanged: Story = {
  name: 'The amount changed since it was shown: refused, with the new figures (not drawn)',
  ...on('membership'),
  beforeEach: fresh(FAILING),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    world.renewal = { ...world.renewal, owed: '44.12' }
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe('This payment has changed since you opened this. Please check it and try again.'))
    await settled(popup, 'Pay £44.12')
    await expect(confirmOf(popup)).toBe('We’ll take £44.12 from your Visa •••• 1234 now.')
    await expect(within(popup).queryByRole('button', { name: PAY })).toBeNull()
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(1)
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await expect(toastSaysNow(canvasElement)).toBe('')

    await userEvent.click(mainButton(popup, 'Pay £44.12'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    await expect(paymentsSent()).toEqual([
      ['story-login', 'membership-failed', { amount: '45.00', card: VISA }],
      ['story-login', 'membership-failed', { amount: '44.12', card: VISA }],
    ])
    await expect(paymentKeys()[0]).not.toBe(paymentKeys()[1])
    await slidAway(popup)
  },
}

/**
 * The payment gets no answer, and had gone through. The popup never says nothing was taken; behind it the page reads
 * again and shows the membership active. Pressed again it is the same press (the same key, the same figures), so the
 * Worker answers what it did: the toast, and nothing is taken twice.
 */
export const PayNoAnswer: Story = {
  name: 'The payment gets no answer, and had gone through (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t confirm that your payment was taken. Please try again.'))
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(toastSaysNow(canvasElement)).toBe('')
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    // No answer is no news of what the Worker would offer: the quote isn't asked again, and the offer stands.
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(1)

    await settled(popup, PAY)
    await userEvent.click(mainButton(popup, PAY))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(PAID_TOAST)
    const keys = paymentKeys()
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, true])
    await expect(paymentsSent()[1]).toEqual(paymentsSent()[0])
    await slidAway(popup)
  },
}

// W92i2 (the batch 3 review's S3): the page behind the popup can't be read again (a poor connection: the payment got no
// answer, and nor does the page's read after it).

const PAY_NO_ANSWER_WORDS = 'We couldn’t confirm that your payment was taken. Please try again.'
const FAULT_WORDS = 'We couldn’t load this just now. Please try again.'
/** A page's read with no answer the page can read. */
const READ_FAILS = async () => ({ kind: 'fault' }) as const
/** The page's own words when it couldn't be read, with its Try again; null while the page is drawn. */
const pageFault = (canvasElement: HTMLElement): HTMLElement | null => canvasElement.querySelector('[data-account-read="fault"]')
/** The toast (the page's "couldn't load" words are a status too, so the toast is found by its own mark). */
const toastOf = (canvasElement: HTMLElement): HTMLElement | null => canvasElement.querySelector('[data-toast="success"]')

/**
 * "Pay £45" pressed with the saved card: the payment gets no answer, and the page's read again behind the popup fails
 * (the story says which read with `readFails`, for the one ask). Given once the page says it couldn't be read.
 */
async function payUnansweredAndReadFails(canvasElement: HTMLElement, readFails: () => void): Promise<HTMLElement> {
  const popup = await openedToPay(canvasElement)
  readFails()
  await userEvent.click(mainButton(popup, PAY))
  await waitFor(() => expect(pageFault(canvasElement)).not.toBeNull())
  return popup
}

/**
 * The popup is still the page's, open over the page that couldn't be read: its words for the payment, the focus inside
 * it, what it offered standing (no answer is no news of what the Worker would offer), the page behind out of reach. The
 * wallets are still offered: what Apple Pay is told of the renewals is kept from the page's last answer.
 */
async function staysOverFault(canvasElement: HTMLElement, popup: HTMLElement) {
  await expect(popupOf(canvasElement)).toBe(popup)
  await expect(getComputedStyle(popup).visibility).toBe('visible')
  await expect(noticeOf(popup)).toBe(PAY_NO_ANSWER_WORDS)
  await expect(within(popup).getByRole('alert')).toHaveTextContent(PAY_NO_ANSWER_WORDS)
  await settled(popup, PAY)
  await expect(popup.contains(document.activeElement)).toBe(true)
  const fault = pageFault(canvasElement) as HTMLElement
  await expect(fault).toHaveTextContent(FAULT_WORDS)
  await expect(fault.closest('[inert]')).not.toBeNull()
  await expect([chosenWay(popup), offerOf(popup), confirmOf(popup)]).toEqual(['saved_card', 'pay', CONFIRM_VISA])
  await expect(waysOf(popup)).toEqual(['saved_card', 'card', 'apple_pay', 'google_pay'])
  await expect(sentCounts()).toEqual([0, 0, 1])
}

/**
 * W92i2 (the batch 3 review's S3). The payment gets no answer (it had gone through), and the page's read again behind
 * the popup fails too. The popup stays, with its words and the focus inside it; behind it the page says it couldn't be
 * read. (Before W92i2 the popup went with the page's cards: the customer was left with "couldn't load" and no word of
 * the payment, and the press's key was lost.) Pressed again it is the same press, so the Worker answers what it did:
 * the toast, and the page, read again, shows the membership active. The button that opened the popup went with the
 * cards while the page couldn't be read, so the popup has nothing to give the focus back to: the page's heading takes it.
 */
export const PayNoAnswerReadFails: Story = {
  name: 'The payment gets no answer and the page can’t be read again: the popup stays (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: ['lost'] }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await payUnansweredAndReadFails(canvasElement, () => MEMBERSHIPS_READ.mockImplementationOnce(READ_FAILS))
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2)
    await expect(canvasElement.querySelector('[data-membership-list]')).toBeNull()
    await staysOverFault(canvasElement, popup)

    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(toastOf(canvasElement)).toHaveTextContent(PAID_TOAST))
    const keys = paymentKeys()
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, true])
    await expect(paymentsSent()[1]).toEqual(paymentsSent()[0])
    await waitFor(() => expect(statusOf(canvasElement)).toBe('active'))
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(3)
    await expect(pageFault(canvasElement)).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Your membership' })))
    await slidAway(popup)
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone, left open over the page that couldn't be read (for the a11y check): the popup's words wrap in its width. */
export const PayNoAnswerReadFailsMobile: Story = {
  name: 'The payment gets no answer and the page can’t be read again, on a phone (not drawn)',
  ...on('membership', 'mobile'),
  beforeEach: fresh({ ...FAILING, pay: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await payUnansweredAndReadFails(canvasElement, () => MEMBERSHIPS_READ.mockImplementationOnce(READ_FAILS))
    await staysOverFault(canvasElement, popup)
    await partsApart(popup, ['line', 'methods', 'confirm', 'notice', 'buttons'])
    const [notice, modal] = [partOf(popup, 'notice') as HTMLElement, modalOf(popup)]
    await expect(round(box(notice).left - box(modal).left, box(notice).width)).toEqual([16, 326])
    await noSideways()
  },
}

/**
 * The same from the Dashboard's failed payment: the popup stays over the Dashboard that couldn't be read. Left with
 * Cancel: the item that opened it went with the page, so the greeting takes the focus (rather than the page losing
 * it), and the page's own Try again can be pressed. Read again, the Dashboard lists no failed payment: it had been
 * taken. The popup is still the page's, drawn shut, and nothing more was sent.
 */
export const PayNoAnswerReadFailsDashboard: Story = {
  name: 'From the Dashboard: the payment gets no answer and the Dashboard can’t be read again: the popup stays (not drawn)',
  ...on('dashboard'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION, pay: ['lost'] }),
  play: async ({ canvas, canvasElement }) => {
    const greeting = await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const before = await attentionRead(canvasElement)
    await expect(before).toContain('Membership payment failed')
    const popup = await payUnansweredAndReadFails(canvasElement, () => DASHBOARD_READ.mockImplementationOnce(READ_FAILS))
    await expect(DASHBOARD_READ).toHaveBeenCalledTimes(2)
    await expect(attentionTitles(canvasElement)).toEqual([])
    await staysOverFault(canvasElement, popup)

    await userEvent.click(within(popup).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(greeting))
    await slidAway(popup)
    await expect(popup.isConnected).toBe(true)
    const fault = pageFault(canvasElement) as HTMLElement
    await expect(fault.closest('[inert]')).toBeNull()
    await userEvent.click(within(fault).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(before.filter((title) => title !== 'Membership payment failed')))
    await expect(DASHBOARD_READ).toHaveBeenCalledTimes(3)
    await expect(sentCounts()).toEqual([0, 0, 1])
  },
}

/**
 * The payment went through and the membership isn't up to date yet: the toast is the Worker's words alone (it isn't
 * active again yet), in gold with the ⓘ rather than with the tick (WQ251, as WQ249's), and the page, read again, still
 * says Payment failed.
 */
export const PaidUpdating: Story = {
  name: 'Paid, the membership still being brought up to date: the Worker’s words (not drawn)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: [done(PAID_UPDATING)] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    const toast = await toastSaid(canvasElement)
    await expect(toast).toHaveTextContent('Your payment has gone through. We’re bringing your membership up to date.')
    await expect(toast).not.toHaveTextContent('active again')
    await toastAt(canvasElement, 'info', 'desktop')
    await expect(toastOf(canvasElement)).toBeNull()
    await waitFor(() => expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2))
    await expect(statusOf(canvasElement)).toBe('payment_failed')
    await slidAway(popup)
  },
}

/**
 * WQ251: the payment is still being confirmed (Stripe's answer wasn't clear), from the Dashboard's failed payment, on a
 * phone: the toast is the Worker's words, in gold with the ⓘ rather than with the tick, and the item stays (it isn't
 * paid as far as anyone knows yet).
 */
export const PayConfirmingDashboardMobile: Story = {
  name: 'From the Dashboard’s failed payment: still being confirmed, in gold, on a phone (WQ251, not drawn)',
  ...on('dashboard', 'mobile'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION, pay: [done(PAY_CONFIRMING)] }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await waitFor(() => expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent('We’re confirming this payment with our payment provider. You don’t need to pay again.'))
    await toastAt(canvasElement, 'info', 'mobile')
    await expect(toastOf(canvasElement)).toBeNull()
    await waitFor(() => expect(DASHBOARD_READ).toHaveBeenCalledTimes(2))
    await expect(attentionTitles(canvasElement)).toContain('Membership payment failed')
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The W92h report's noticed 9: a login the Worker won't take. The popup closes whatever it was doing (the frame asks
 * again who is signed in, and then asks them to sign in): here as the quote is read, before anything is sent. (The
 * story's Worker answers once the popup has risen, as a real one would, a moment after it opens.)
 */
export const SignedOutOnOpening: Story = {
  name: 'Signed out as the popup opens: it closes (noticed 9)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, quote: [{ kind: 'signed_out' }], hold: 'quote' }),
  play: async ({ canvasElement }) => {
    const popup = await openedAsking(canvasElement)
    await risen(popup, 'middle')
    await expect(CHECK).not.toHaveBeenCalled()
    held.answer()
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect([QUOTE_CALL.mock.calls.length, ...sentCounts()]).toEqual([1, 0, 0, 0])
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** The same on a press: Save card on Personal info, refused as signed out. The popup closes (it stayed open, saying nothing, before W92i). */
export const SignedOutOnSave: Story = {
  name: 'Signed out on Save card: the popup closes (noticed 9)',
  ...on('details'),
  beforeEach: fresh({ setup: [{ kind: 'signed_out' }] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect([SETUP_CALL.mock.calls.length, SAVE_CALL.mock.calls.length, world.stripe.asked]).toEqual([1, 0, []])
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
    await expect(cardSection(canvasElement).closest('[inert]')).toBeNull()
  },
}

/** On the card's save (the third step, the card already confirmed by Stripe): the popup closes, with no toast, and no payment follows. */
export const SignedOutOnTheSave: Story = {
  name: 'Signed out as the card is saved: the popup closes, no payment sent (noticed 9)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, save: [{ kind: 'signed_out' }] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(mainButton(popup, SAVE_AND_PAY))
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(sentCounts()).toEqual([1, 1, 0])
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect(statusOf(canvasElement)).toBe('payment_failed')
  },
}

/** And on the payment: the popup closes, with no toast. */
export const SignedOutOnPay: Story = {
  name: 'Signed out on the payment: the popup closes (noticed 9)',
  ...on('membership'),
  beforeEach: fresh({ ...FAILING, pay: [{ kind: 'signed_out' }] }),
  play: async ({ canvasElement }) => {
    const popup = await openedToPay(canvasElement)
    await userEvent.click(mainButton(popup, PAY))
    await slidAway(popup)
    await expect(CHECK).toHaveBeenCalledTimes(1)
    await expect(sentCounts()).toEqual([0, 0, 1])
    await expect(toastSaysNow(canvasElement)).toBe('')
    await expect(statusOf(canvasElement)).toBe('payment_failed')
  },
}
