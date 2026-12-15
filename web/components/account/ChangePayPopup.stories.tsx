import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe, type FakeStripe, type FakeStripeScript } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import { Button } from '@/components/ui/buttons/Button'
import { fieldRings, fontOf, heardNow } from '@/components/ui/story-kit'
import type { BookingChangePayAsk, BookingChangePayInput, BookingChangePayQuote, FinishBookingPaymentOutput } from '@/contracts/booking-payments'
import type { ChangeLine, ChangePayAnswer, ChangePayCalls, ChangePayClock } from '@/lib/account/change-pay'
import { ACCOUNT_CHANGE_PAY_COPY as WORDS } from '@/lib/account/words'
import type { AccountWrite } from '@/lib/account/writes'
import type { PaymentSeam, WalletKind, WalletOptions } from '@/lib/checkout/payment-seam'
import { CHECKOUT_COPY, PAYMENT_WORDS } from '@/lib/checkout/words'

import { AccountShell } from './AccountShell'
import { ChangePayPopup, type ChangeToPayFor } from './ChangePayPopup'
import { CHANGE_CONFIRMING, CHANGE_NOT_PAID, CHANGE_PAID, CHANGE_PAY_QUOTES, CHANGE_PAYMENT } from './sample-change-pay'
import { FULL_SECTIONS } from './sample-dashboard'

// W92k (WQ240, WQ241, WQ245): the one step that pays for a change to a booking in the browser (ChangePayPopup), which
// W92l to W92n's changes share: add-ons, a dearer move, a booking still waiting for its payment. The changes themselves,
// from a booking's page to the booking after, have stories of their own (AccountAddOns, AccountAddGuest).
// Figma draws the add-ons' popup with the saved card chosen (02 Designs - Stage 1: AddOnsPayModal 1399:34508), on a wide
// window only. Every other state is built from the nearest drawn pattern, the checkout's own rows, and marked "not drawn".
//
// The step is the real one. Stripe is the checkout stories' fake (components/checkout/sample-payment.ts). The story's
// Worker answers as the real one does: the figures for the store credit and gift card asked about; a press only for the
// figures it would quote now (R7); the same press again with what it did the first time, and never a second change. The
// page behind is the story's own: a button that opens the popup, and what the popup told it, in words.

const { addOns, storeCredit, lessStoreCredit, giftCard, giftCardUnknown, bothCover, plentyOffered, nothingLeft, noSavedCard } = CHANGE_PAY_QUOTES

/** A change as its page would give it: the popup's title, what it says of itself, and its own lines (which come with its quote). */
type StoryChange = { title: string; change: ChangeToPayFor; lines: readonly ChangeLine[] }

/** Figma's sample, word for word but for WQ123's whole pounds ("£3", where the frame has "£3.00"). */
const ADD_ONS: StoryChange = {
  title: 'Add add-ons',
  change: { note: 'Add-ons are paid as a separate order and show on your booking. They can’t be removed online.', confirm: 'Add add-ons' },
  lines: [
    { key: 'session', label: 'Contrast Therapy', value: '08:00 Thursday 12 November' },
    { key: 'towel', label: 'One Towel Hire × 1', value: '£3' },
    { key: 'smoothie', label: 'Smoothie, High Brown Knoll × 2', value: '£12' },
  ],
}

/** The other two changes' titles and lines are W92m's and W92n's to write: these only show that the step holds any change's. */
const MOVE: StoryChange = {
  title: 'Move booking',
  change: { note: null, confirm: 'Move booking' },
  lines: [
    { key: 'from', label: 'Contrast Therapy', value: '08:00 Thursday 12 November' },
    { key: 'to', label: 'New session', value: '18:00 Friday 13 November' },
    { key: 'difference', label: 'Difference in price', value: '£15' },
  ],
}
const SETTLE: StoryChange = {
  title: 'Pay for your booking',
  change: { note: null, confirm: 'Confirm booking' },
  lines: [
    { key: 'session', label: 'Contrast Therapy', value: '08:00 Thursday 12 November' },
    { key: 'price', label: 'Your booking', value: '£15' },
  ],
}

function done<Answer>(answer: Answer): AccountWrite<Answer> {
  return { kind: 'done', answer }
}
const NO_ANSWER = { kind: 'no_answer' } as const
const SIGNED_OUT = { kind: 'signed_out' } as const
const refused = (reason: string, message: string) => ({ kind: 'refused', message, reason, field: null }) as const
const DECLINED = 'Your card was declined.'
/** Refusals in a change's own words (W92l to W92n write them; these stand in). */
const FIGURES_CHANGED = refused('figures_changed', 'What there is to pay has changed. Please check it and try again.')
const SWITCHED_OFF = refused('switched_off', 'You can’t pay for this online just now. Nothing has been charged.')
const CANT_CHANGE = refused('booking_cancelled', 'This booking has been cancelled, so it can’t be changed.')

/** What £15 of add-ons comes to for what is chosen: £12 of store credit to use, some of it or all, and the one gift card these stories know. */
function addOnFigures({ storeCredit: credit, giftCard: code }: BookingChangePayAsk): BookingChangePayQuote {
  if (code !== null && code.toUpperCase() !== 'PADDOCKPKDS') return giftCardUnknown
  if (code !== null) return credit === null ? giftCard : bothCover
  if (credit === null) return addOns
  if (credit === '11.00') return lessStoreCredit
  if (credit === '10.00') return { ...lessStoreCredit, storeCredit: { available: '12.00', used: '10.00', most: '12.00' }, toPay: '5.00' }
  return storeCredit
}
/** The same for a customer with £40 of store credit: ticked, it covers all £15. */
const plentyFigures = ({ storeCredit: credit }: BookingChangePayAsk): BookingChangePayQuote => (credit === null ? plentyOffered : nothingLeft)

/** What a story's Worker and Stripe do. */
type Script = {
  stripe?: FakeStripeScript
  /** The figures as things stand (Figma's £15 of add-ons, unless said). */
  figures?: (ask: BookingChangePayAsk) => BookingChangePayQuote
  /** What the quote answers first, in order (`'now'`: as things stand); after them, and unless said, as things stand. */
  quote?: readonly (AccountWrite<never> | 'now')[]
  /**
   * What the press answers first, in order; after them, and unless said, as things stand (`payNow`). `'lost'`: the Worker
   * held the change and its answer never came.
   */
  pay?: readonly (AccountWrite<ChangePayAnswer> | 'lost')[]
  /** How the payment ended, in order (the last again): paid, unless said. */
  finish?: readonly AccountWrite<FinishBookingPaymentOutput>[]
  /** The quote (the first only, or the second only), the press, or how the payment ended, waits until the story lets it go (`held.answer`). */
  hold?: 'quote' | 'second_quote' | 'press' | 'finish'
  /** The login: none, for a customer who is no longer signed in. */
  login?: string | null
}

/** The story's Worker and Stripe as they stand: made afresh before each story (`fresh`). */
const world: {
  stripe: FakeStripe
  /** What Stripe answers: a story can change its mind between two presses. */
  stripeSays: FakeStripeScript
  walletOptions: Partial<Record<WalletKind, WalletOptions>>
  figures: (ask: BookingChangePayAsk) => BookingChangePayQuote
  /** The changes made, by their press key. */
  made: Map<string, ChangePayAnswer>
  login: string | null
  /** The story's clock: a wait takes no time, and moves it on by what was waited. */
  time: number
} = { stripe: fakeStripe(), stripeSays: {}, walletOptions: {}, figures: addOnFigures, made: new Map(), login: 'story-login', time: 0 }

const TOKEN = async (): Promise<string | null> => world.login
const CLOCK: ChangePayClock = {
  now: () => world.time,
  wait: async (ms) => {
    world.time += ms
  },
}

/** Stripe as the step is given it: the story's own fake, whichever story is on. */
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

type Calls = ChangePayCalls<ChangePayAnswer>
const QUOTE_CALL = fn<(login: string, ask: BookingChangePayAsk) => Promise<AccountWrite<BookingChangePayQuote>>>()
const PAY_CALL = fn<Calls['pay']>()
const FINISH_CALL = fn<Calls['finish']>()
/** The frame asked again who is signed in (a login the Worker won't take), and what the step tells its page. */
const CHECK = fn<Account['check']>()
const ON_STALE = fn<() => void>()

/** An answer the story gives when it is ready (to see the step while it is on its way). */
const held: { answer: () => void } = { answer: () => {} }

/**
 * The Worker's answer to a press as things stand (R7): taken only when the figures sent back are the ones it would quote
 * now for the same choice; for any others, refused. Made, it is kept under its key, and the same press again is answered
 * with it.
 */
function payNow(key: string, sent: BookingChangePayInput): AccountWrite<ChangePayAnswer> {
  const now = world.figures({ storeCredit: sent.storeCredit, giftCard: sent.giftCard?.code ?? null })
  if (sent.confirmed.amountDue !== now.amountDue || sent.confirmed.toPay !== now.toPay) return FIGURES_CHANGED
  const answer: ChangePayAnswer = { payment: now.cardNeeded ? { ...CHANGE_PAYMENT, amount: now.toPay, savedCard: sent.payWith === 'saved_card' } : null }
  world.made.set(key, answer)
  return done(answer)
}

/** Before each story: the Worker and Stripe as the story says. */
const fresh =
  (script: Script = {}) =>
  () => {
    world.stripeSays = { ...script.stripe }
    world.stripe = fakeStripe(world.stripeSays)
    world.walletOptions = {}
    world.figures = script.figures ?? addOnFigures
    world.made = new Map()
    world.login = script.login === undefined ? 'story-login' : script.login
    world.time = 0
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })
    CHECK.mockReset()
    CHECK.mockImplementation(async () => ({ status: 'signed_out' }))
    ON_STALE.mockReset()

    const quotes = [...(script.quote ?? [])]
    let asked = 0
    QUOTE_CALL.mockReset()
    QUOTE_CALL.mockImplementation(async (_login, ask) => {
      asked += 1
      const said = quotes.shift() ?? 'now'
      if ((script.hold === 'quote' && asked === 1) || (script.hold === 'second_quote' && asked === 2)) await gate
      return said === 'now' ? done(world.figures(ask)) : said
    })

    const pays = [...(script.pay ?? [])]
    PAY_CALL.mockReset()
    PAY_CALL.mockImplementation(async (_login, key, sent) => {
      if (script.hold === 'press') await gate
      const before = world.made.get(key)
      if (before) return done(before)
      const said = pays.shift()
      if (said !== undefined && said !== 'lost') return said
      const answer = payNow(key, sent)
      return said === 'lost' ? NO_ANSWER : answer
    })

    const ends = script.finish ?? [done(CHANGE_PAID)]
    let turn = 0
    FINISH_CALL.mockReset()
    FINISH_CALL.mockImplementation(async () => {
      if (script.hold === 'finish') await gate
      return ends[Math.min(turn++, ends.length - 1)] ?? NO_ANSWER
    })
  }

const SIGNED_IN: Account = { state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } }, check: CHECK, logOut: fn(async () => {}) }

/** A page that offers the change: its button opens the popup, and what the popup tells it stands beneath in words (the pages' own toasts are W92l's to W92n's). */
function ChangePage({ title, change, lines }: StoryChange) {
  const [open, setOpen] = useState(false)
  const [told, setTold] = useState<string | null>(null)
  const [calls] = useState<Calls>(() => ({
    quote: async (login, ask) => {
      const read = await QUOTE_CALL(login, ask)
      return read.kind === 'done' ? done({ lines, pay: read.answer, agreed: null }) : read
    },
    pay: PAY_CALL,
    finish: FINISH_CALL,
  }))
  const closed = (words: string) => {
    setOpen(false)
    setTold(words)
  }
  return (
    <AccountContext value={SIGNED_IN}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell>
          <div data-story-page="" className="flex flex-col items-start gap-16">
            <Button onClick={() => setOpen(true)}>{title}</Button>
            <p role="status" data-story-told="" className="text-copy-14 text-text-primary">
              {told}
            </p>
          </div>
          <ChangePayPopup
            open={open}
            title={title}
            change={change}
            calls={calls}
            seam={SEAM}
            token={TOKEN}
            clock={CLOCK}
            onClose={() => setOpen(false)}
            onPaid={(answer) => closed(answer.payment ? `Paid ${answer.payment.amount}` : 'Made, with no card')}
            onWaiting={closed}
            onStale={ON_STALE}
          />
        </AccountShell>
      </main>
    </AccountContext>
  )
}

const meta = {
  title: 'Account/Pay for a change',
  component: ChangePage,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/bookings/booking-1' } } },
  args: ADD_ONS,
} satisfies Meta<typeof ChangePage>

export default meta
type Story = StoryObj<typeof meta>

const on = (device: 'desktop' | 'mobile' | 'w320') => ({ globals: { viewport: { value: device, isRotated: false } } })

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

const popupOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-change-pay="popup"]') as HTMLElement
const partOf = (within_: HTMLElement, name: string): HTMLElement | null => within_.querySelector<HTMLElement>(`[data-change-pay="${name}"]`)
const modalOf = (popup: HTMLElement): HTMLElement => partOf(popup, 'modal') as HTMLElement
/**
 * The popup's parts top to bottom: its header, the summary, the ways to pay, the note, a notice, Pay's place and Back.
 * W92z2: not its status while that is empty (it is there for a screen reader, and takes no room).
 */
const partsOf = (popup: HTMLElement): HTMLElement[] =>
  [...modalOf(popup).children].filter((part): part is HTMLElement => part instanceof HTMLElement && !(part.getAttribute('role') === 'status' && part.textContent === ''))
const partNames = (popup: HTMLElement): (string | null)[] => partsOf(popup).map((part) => part.getAttribute('data-change-pay'))
/** The summary's rows, as read: what each is, and its figure. */
const rowsOf = (popup: HTMLElement): (string | null)[][] => [...(partOf(popup, 'summary')?.querySelectorAll('[data-detail-row]') ?? [])].map((row) => [...row.children].map((words) => words.textContent))
const noticeOf = (popup: HTMLElement): string | null => partOf(popup, 'notice')?.textContent ?? null
/** The ways to pay that are offered, in order, and the one chosen. */
const waysOf = (popup: HTMLElement): string[] => [...popup.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((radio) => radio.value)
const chosenWay = (popup: HTMLElement): string | null => popup.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value ?? null
const errorsOf = (popup: HTMLElement): (string | null)[] => [...popup.querySelectorAll('[data-field-error]')].map((error) => error.textContent)
const cardWordsOf = (popup: HTMLElement): string | null => popup.querySelector('[data-card-words]')?.textContent ?? null
const button = (popup: HTMLElement, name: string): HTMLElement => within(popup).getByRole('button', { name })
/** What a screen reader hears of Pay while it shows its ring. */
const busyWordsOf = (popup: HTMLElement): (string | null)[] => [...(partOf(popup, 'pay-place')?.querySelectorAll('[data-busy-note]') ?? [])].map((busy) => busy.textContent)
const toldOf = (canvasElement: HTMLElement): string | null => canvasElement.querySelector('[data-story-told]')?.textContent || null
/** Everything the quote was asked about, in order. */
const asks = (): BookingChangePayAsk[] => QUOTE_CALL.mock.calls.map((call) => call[1])
/** What each press sent, and the keys they went under. */
const presses = (): { sent: BookingChangePayInput[]; keys: string[] } => ({ sent: PAY_CALL.mock.calls.map((call) => call[2]), keys: PAY_CALL.mock.calls.map((call) => call[1]) })

/**
 * Presses the page's button and gives the popup once its figures are there and it has finished rising: a part pressed
 * while it is still on its way up takes the focus, and the browser scrolls the layer to where that part is just then.
 */
async function opened(canvasElement: HTMLElement, name = 'Add add-ons'): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name })
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await waitFor(() => expect(partOf(popup, 'summary')).not.toBeNull())
  await waitFor(() => expect(partOf(popup, 'pay-place')?.querySelector('[aria-busy="true"]')).toBeNull())
  await fontIn(within(popup).getByRole('heading', { level: 2 }))
  await waitFor(() => expect(popup.getAnimations()).toHaveLength(0), { timeout: 3000 })
  return popup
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
      expect(partOf(popup, 'pay-place')).toBeNull()
    },
    { timeout: 3000 }
  )

/** A whole card typed into Stripe's fields (the fake's), with the step's own Name on card and Postcode. */
async function typeCard(popup: HTMLElement) {
  const inside = within(popup)
  await userEvent.type(await inside.findByRole('textbox', { name: 'Card number' }), '4242 4242 4242 4242')
  await userEvent.type(inside.getByRole('textbox', { name: 'Expiry (MM/YY)' }), '12 / 34')
  await userEvent.type(inside.getByRole('textbox', { name: 'Security code' }), '123')
  await userEvent.type(inside.getByRole('textbox', { name: 'Name on card' }), 'Bob Test')
  await userEvent.type(inside.getByRole('textbox', { name: 'Postcode' }), 'HX7 6AA')
}

const chooseNew = async (popup: HTMLElement) => userEvent.click(within(popup).getByRole('radio', { name: 'New Card' }))

/** A wallet's own button (the fake's), once its wallet is chosen and the button is in Pay's place. */
const walletButton = (popup: HTMLElement, wallet: WalletKind): Promise<HTMLElement> =>
  waitFor(() => {
    const drawn = popup.querySelector<HTMLElement>(`[data-change-pay="pay-place"] [data-wallet-button="${wallet}"][data-wallet-chosen] [data-fake-wallet="${wallet}"]`)
    if (!drawn) throw new Error(`${wallet}: its button is not in Pay's place`)
    return drawn
  })

const PARTS = ['summary', 'methods', 'note', 'pay-place']

/** As Figma draws the popup on a wide window: 576 in the middle, 16 inside, 32 between every two parts (Pay and Back included). */
async function drawnOnDesktop(popup: HTMLElement, parts: string[] = PARTS) {
  const modal = modalOf(popup)
  await risen(popup, 'middle')
  await expect(modal).toHaveAttribute('data-theme', 'dark')
  await expect(round(box(modal).left, box(modal).width)).toEqual([432, 576])
  await expect(partNames(popup)).toEqual([null, ...parts, null])
  const all = partsOf(popup)
  const [header, back] = [all[0] as HTMLElement, all.at(-1) as HTMLElement]
  await expect(round(box(header).top - box(modal).top, box(header).left - box(modal).left, box(header).width, box(header).height)).toEqual([16, 16, 544, 12])
  await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual([...parts, 'back'].map(() => 32))
  await expect(round(box(back).width, box(back).height, box(modal).bottom - box(back).bottom)).toEqual([544, 40, 16])
  await expect(back).toHaveTextContent('Back')
  await noSideways()
}

/** On a phone: 16 from its sides and 80 down, the same order and gaps. */
async function drawnOnPhone(popup: HTMLElement, width = 358, parts: string[] = PARTS) {
  const modal = modalOf(popup)
  await risen(popup, 80)
  await expect(round(box(modal).left, box(modal).width)).toEqual([16, width])
  await expect(partNames(popup)).toEqual([null, ...parts, null])
  const all = partsOf(popup)
  await expect(all.slice(1).map((part, index) => gap(all[index] as HTMLElement, part))).toEqual([...parts, 'back'].map(() => 32))
  await expect(partOf(popup, 'methods')?.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-methods', 'mobile')
  await noSideways()
}

/** The press went through: one change, one payment ended, the popup away and the page told; the focus back on the page's button. */
async function paidAndGone(canvasElement: HTMLElement, popup: HTMLElement, told: string, name = 'Add add-ons') {
  await waitFor(() => expect(toldOf(canvasElement)).toBe(told))
  await slidAway(popup)
  await expect(document.activeElement).toBe(within(canvasElement).getByRole('button', { name }))
  await expect(world.made.size).toBe(1)
}

// ---------------------------------------------------------------------------------------------------------------------
// As it opens

/**
 * Figma's AddOnsPayModal (1399:34508): the change's lines and "To pay" on Surface/Card, the saved card chosen, the note,
 * Pay £15 and Back, each 32 apart. The store credit row and the gift card's field are WQ240's, above the ways to pay (not
 * drawn here: the checkout's own). Store credit is offered and not ticked. Left open, for the a11y check.
 */
export const AddOns: Story = {
  name: 'Add add-ons: the saved card chosen',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add add-ons' })).toBe(popup)
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await expect(canvasElement.querySelector('[data-story-page]')?.closest('[inert]')).not.toBeNull()
    await drawnOnDesktop(popup)

    await expect(rowsOf(popup)).toEqual([
      ['Contrast Therapy', '08:00 Thursday 12 November'],
      ['One Towel Hire × 1', '£3'],
      ['Smoothie, High Brown Knoll × 2', '£12'],
      ['To pay', '£15'],
    ])
    const summary = partOf(popup, 'summary') as HTMLElement
    const rows = [...summary.querySelectorAll('[data-detail-row]')]
    await expect(rows.slice(1).map((row, index) => gap(rows[index] as Element, row))).toEqual([4, 4, 4])
    await expect(round(box(rows[0] as Element).left - box(summary).left, box(rows[0] as Element).top - box(summary).top)).toEqual([16, 16])

    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'apple_pay', 'google_pay'], 'saved_card'])
    await expect(within(popup).getByRole('checkbox', { name: 'Store Credit' })).not.toBeChecked()
    await expect(within(popup).getByText('£12 available')).toBeVisible()
    await expect(within(popup).getByRole('textbox', { name: 'Gift card code' })).toHaveValue('')
    const methods = [...(partOf(popup, 'methods') as HTMLElement).children]
    await expect(methods.slice(1).map((part, index) => gap(methods[index] as Element, part))).toEqual([16, 16])
    await expect(partOf(popup, 'note')).toHaveTextContent('Add-ons are paid as a separate order and show on your booking. They can’t be removed online.')
    await expect(button(popup, 'Pay £15')).toBeVisible()
    // No tick to keep a card, and no membership's agreement (L-A7).
    await expect(within(popup).getAllByRole('checkbox')).toHaveLength(1)

    await expect(QUOTE_CALL.mock.calls).toEqual([['story-login', { storeCredit: null, giftCard: null }]])
    await expect(PAY_CALL).not.toHaveBeenCalled()
    await expect(world.stripe.asked).toEqual([])
  },
}

/** On a phone (no frame draws it): the popup as the card popup's on a phone, the ways to pay in the checkout's phone layout. */
export const AddOnsMobile: Story = {
  name: 'Add add-ons, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await drawnOnPhone(popup)
    await expect(round(box(button(popup, 'Pay £15')).width, box(button(popup, 'Back')).width)).toEqual([326, 326])
    await expect(chosenWay(popup)).toBe('saved_card')
  },
}

/** On the narrowest phone, a new card chosen: taller than the window, so its layer scrolls; Expiry stands above Security code; nothing scrolls sideways. */
export const AddOnsNarrow: Story = {
  name: 'At 320 wide, a new card (not drawn)',
  ...on('w320'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await drawnOnPhone(popup, 288)
    await chooseNew(popup)
    await within(popup).findByRole('textbox', { name: 'Card number' })
    const [expiry, code] = ['cardExpiry', 'cardCvc'].map((field) => popup.querySelector(`[data-stripe-field="${field}"]`) as HTMLElement) as [HTMLElement, HTMLElement]
    await expect([gap(expiry, code), ...round(box(expiry).width, box(code).width)]).toEqual([8, 232, 232])
    const [modal, layer] = [modalOf(popup), partOf(canvasElement, 'layer') as HTMLElement]
    await expect(layer.scrollHeight).toBeGreaterThan(layer.clientHeight)
    await expect(layer.scrollWidth).toBe(layer.clientWidth)
    layer.scrollTo(0, layer.scrollHeight)
    await waitFor(() => expect(Math.round(window.innerHeight - box(modal).bottom)).toBe(16))
    await noSideways()
  },
}

/** Before the first answer (WQ229's way): the quiet line, Pay's ring in its place, Back; then the figures. */
export const Checking: Story = {
  name: 'While what there is to pay is read (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ hold: 'quote' }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'checking')).toHaveTextContent('Checking what there is to pay…'))
    await expect(partNames(popup)).toEqual([null, 'checking', 'pay-place', null])
    const pay = button(popup, 'Pay')
    await expect(pay).toHaveAttribute('aria-busy', 'true')
    await expect(busyWordsOf(popup)).toEqual([WORDS.checking])
    await userEvent.click(pay)
    await expect(button(popup, 'Back')).toBeEnabled()
    // Nothing is made of Stripe before a card is asked for.
    await expect(world.stripe.made).toEqual({ apple_pay: 0, google_pay: 0 })

    held.answer()
    await waitFor(() => expect(button(popup, 'Pay £15')).toBeVisible())
    await expect(partOf(popup, 'checking')).toBeNull()
    await expect(PAY_CALL).not.toHaveBeenCalled()
  },
}

/** The same, left as it is while it is read: for its picture and the a11y check. */
export const StillChecking: Story = {
  name: 'Still reading what there is to pay (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ hold: 'quote' }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'checking')).toBeVisible())
    await risen(popup, 'middle')
  },
}

/** No store credit and no saved card: the card's fields are there at once, and the gift card's field stays (WQ240). */
export const NoSavedCard: Story = {
  name: 'No saved card and no store credit (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ figures: () => noSavedCard }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['card', 'apple_pay', 'google_pay'], 'card'])
    await expect(within(popup).queryByRole('checkbox')).toBeNull()
    await expect(await within(popup).findByRole('textbox', { name: 'Card number' })).toHaveValue('')
    await expect(within(popup).getByRole('textbox', { name: 'Gift card code' })).toBeVisible()
    await drawnOnDesktop(popup)
  },
}

/** A dearer move pays by the same step (WQ240): its own title and lines, no note. */
export const Move: Story = {
  name: 'A dearer move’s lines (not drawn)',
  ...on('desktop'),
  args: MOVE,
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Move booking')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await expect(within(canvasElement).getByRole('dialog', { name: 'Move booking' })).toBe(popup)
    await drawnOnDesktop(popup, ['summary', 'methods', 'pay-place'])
    await expect(rowsOf(popup).map(([label]) => label)).toEqual(['Contrast Therapy', 'New session', 'Difference in price', 'To pay'])
  },
}

/** A booking still waiting for its payment pays by it too (WQ241). */
export const PaymentNeeded: Story = {
  name: 'A booking still to be paid for (not drawn)',
  ...on('desktop'),
  args: SETTLE,
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Pay for your booking')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await drawnOnDesktop(popup, ['summary', 'methods', 'pay-place'])
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00', 'Pay for your booking')
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Paying

/**
 * The saved card: the change is pressed with the figures shown (R7) under one key, Stripe confirms the saved card in the
 * browser (so it can ask for 3D Secure), and the Worker is asked how it ended. Then the popup slides away, the page is
 * told, and its button has the focus again.
 */
export const PaidWithSavedCard: Story = {
  name: 'Paid with the saved card',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(PAY_CALL).toHaveBeenCalledTimes(1)
    await expect(presses().sent).toEqual([{ storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } }])
    await expect((presses().keys[0] ?? '').length >= 16).toBe(true)
    await expect(world.stripe.asked).toEqual(['saved card payment'])
    await expect(FINISH_CALL.mock.calls).toEqual([['story-login', CHANGE_PAYMENT.pendingId]])
    await expect(ON_STALE).not.toHaveBeenCalled()
  },
}

/** A new card typed: Stripe is given the card's own name and postcode; the number never passes through the page. */
export const PaidWithNewCard: Story = {
  name: 'Paid with a new card',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(presses().sent).toEqual([{ storeCredit: null, giftCard: null, payWith: 'card', confirmed: { amountDue: '15.00', toPay: '15.00' } }])
    // The number as typed, and as digits alone. Not four digits by themselves: the press's random key can hold those.
    for (const number of ['4242 4242', '42424242']) await expect(JSON.stringify(PAY_CALL.mock.calls)).not.toContain(number)
    await expect(world.stripe.asked).toEqual(['card payment Bob Test HX7 6AA'])
  },
}

/** Pay pressed with the card's fields empty: each says what it needs, the first has the focus, and nothing is sent. */
export const EmptyFields: Story = {
  name: 'A new card, its fields left empty (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await chooseNew(popup)
    await within(popup).findByRole('textbox', { name: 'Card number' })
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(errorsOf(popup)).toHaveLength(5))
    await expect(errorsOf(popup)).toEqual([PAYMENT_WORDS.cardNumber, PAYMENT_WORDS.cardExpiry, PAYMENT_WORDS.cardCvc, PAYMENT_WORDS.cardName, PAYMENT_WORDS.cardPostcode])
    await expect(document.activeElement).toBe(within(popup).getByRole('textbox', { name: 'Card number' }))
    await expect(PAY_CALL).not.toHaveBeenCalled()
    await expect(world.stripe.asked).toEqual([])
  },
}

/**
 * While the payment is on its way nothing closes the popup (its answer must be seen): Pay shows its ring and keeps the
 * focus, Close and Back can't be pressed, Esc and the shade do nothing, nothing in it can be changed, and a second press
 * sends nothing more.
 */
export const Paying: Story = {
  name: 'While the payment is taken (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(FINISH_CALL).toHaveBeenCalledTimes(1))
    const pay = button(popup, 'Pay £15')
    await expect(pay).toHaveAttribute('aria-busy', 'true')
    await expect(document.activeElement).toBe(pay)
    await expect(button(popup, 'Back')).toBeDisabled()
    await expect(button(popup, 'Close')).toHaveAttribute('aria-disabled', 'true')
    await expect((partOf(popup, 'methods') as HTMLElement).inert).toBe(true)
    await expect(busyWordsOf(popup)).toEqual([WORDS.paying])

    await userEvent.keyboard('{Escape}')
    await userEvent.click(partOf(canvasElement, 'layer') as HTMLElement)
    await userEvent.click(button(popup, 'Close'))
    await userEvent.click(pay)
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(PAY_CALL).toHaveBeenCalledTimes(1)
    await expect(world.stripe.asked).toEqual(['saved card payment'])

    held.answer()
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
  },
}

/** The same, left as it is while the payment is taken: for its picture and the a11y check. */
export const StillPaying: Story = {
  name: 'The payment still being taken (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await risen(popup, 'middle')
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(FINISH_CALL).toHaveBeenCalledTimes(1))
    await expect(button(popup, 'Pay £15')).toHaveAttribute('aria-busy', 'true')
  },
}

/**
 * The bank refuses the card (WQ174): its own line under the card's fields, and above Pay that nothing was charged and the
 * booking hasn't changed (the Worker was asked, so the change is undone at once). The figures are read again, and Pay is a
 * new press under a new key.
 */
export const Declined: Story = {
  name: 'The card is refused, then another press pays (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { card: { cardWords: DECLINED } }, finish: [done(CHANGE_NOT_PAID), done(CHANGE_PAID)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await chooseNew(popup)
    await typeCard(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.cardRefused))
    await expect(cardWordsOf(popup)).toBe(DECLINED)
    await expect(FINISH_CALL).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(2)
    await expect(toldOf(canvasElement)).toBeNull()

    world.stripeSays.card = { cardWords: null }
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(toldOf(canvasElement)).toBe('Paid 15.00'))
    await expect(PAY_CALL).toHaveBeenCalledTimes(2)
    await expect(new Set(presses().keys).size).toBe(2)
    await slidAway(popup)
  },
}

/** The same, left as the refusal leaves it: for its picture and the a11y check. */
export const CardRefused: Story = {
  name: 'The card is refused (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { card: { cardWords: DECLINED } }, finish: [done(CHANGE_NOT_PAID)], figures: () => noSavedCard }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeCard(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.cardRefused))
    await expect(cardWordsOf(popup)).toBe(DECLINED)
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect(partNames(popup)).toEqual([null, 'summary', 'methods', 'note', 'notice', 'pay-place', null])
    await expect(gap(partOf(popup, 'notice') as HTMLElement, partOf(popup, 'pay-place') as HTMLElement)).toBe(32)
  },
}

/** 3D Secure left or failed: the bank has no line for the card, so the Worker's words stand above Pay. */
export const NotConfirmed: Story = {
  name: 'The bank’s check isn’t finished (3D Secure) (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ finish: [done(CHANGE_NOT_PAID)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(CHANGE_NOT_PAID.message))
    await expect(cardWordsOf(popup)).toBeNull()
    await expect(world.stripe.asked).toEqual(['saved card payment'])
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    // Answered, so another way to pay can be chosen.
    await expect((partOf(popup, 'methods') as HTMLElement).inert).toBe(false)
  },
}

/**
 * Whatever Stripe.js says, the Worker (which reads Stripe) is the one believed. Here Stripe.js said the card was refused,
 * and the payment had gone through all the same. (NotConfirmed is the other way round: no words from Stripe.js, not paid.)
 */
export const StripeNotTakenAtItsWord: Story = {
  name: 'Stripe.js is never taken at its word',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { card: { cardWords: DECLINED } }, finish: [done(CHANGE_PAID)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
  },
}

/** Still being confirmed after 30 seconds: the popup closes and its page says so; nothing says it was or wasn't charged. */
export const StillConfirming: Story = {
  name: 'Still being confirmed: the page says so',
  ...on('desktop'),
  beforeEach: fresh({ finish: [done(CHANGE_CONFIRMING)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, CHANGE_CONFIRMING.message ?? '')
    // Asked at once, then every two seconds for thirty.
    await expect(FINISH_CALL).toHaveBeenCalledTimes(16)
    await expect(PAY_CALL).toHaveBeenCalledTimes(1)
  },
}

/**
 * The press got no answer: the change may have been made, so the words never say it wasn't, and the page reads the
 * booking again. Until it is answered it is the only press that can be sent: nothing in the ways to pay can be changed,
 * which would make a new press of it. Pressed again it goes under the same key and is answered with what the Worker did:
 * one change, one payment.
 */
export const NoAnswer: Story = {
  name: 'No answer, then pressed again: one change, one payment (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ pay: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.noAnswer))
    await expect(ON_STALE).toHaveBeenCalledTimes(1)
    await expect(world.stripe.asked).toEqual([])
    // The figures aren't asked for again: the change may be held, and the Worker would refuse it.
    await expect(QUOTE_CALL).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect((partOf(popup, 'methods') as HTMLElement).inert).toBe(true)

    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(PAY_CALL).toHaveBeenCalledTimes(2)
    await expect(new Set(presses().keys).size).toBe(1)
    await expect(world.stripe.asked).toEqual(['saved card payment'])
  },
}

/** The same, left as the lost answer leaves it: for its picture and the a11y check. */
export const NoAnswerWords: Story = {
  name: 'No answer (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ pay: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.noAnswer))
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
  },
}

/** The same press answered 15 minutes on has no client secret: nothing is given to Stripe, and the Worker says how it ended. */
export const AnsweredLate: Story = {
  name: 'The same press, 15 minutes on: nothing is given to Stripe',
  ...on('desktop'),
  beforeEach: fresh({
    pay: [done({ payment: { pendingId: CHANGE_PAYMENT.pendingId, paymentIntentId: CHANGE_PAYMENT.paymentIntentId, amount: '15.00', savedCard: true } })],
    finish: [done(CHANGE_NOT_PAID)],
  }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(CHANGE_NOT_PAID.message))
    await expect(world.stripe.asked).toEqual([])
    await expect(FINISH_CALL).toHaveBeenCalledTimes(1)
  },
}

/** Stripe isn't there (blocked, or its key missing): the press says so and sends nothing, so no change is held that couldn't be paid for. */
export const StripeNotThere: Story = {
  name: 'Stripe isn’t there: nothing is sent (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { ready: false } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(waysOf(popup)).toEqual(['saved_card', 'card'])
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(PAYMENT_WORDS.cardUnavailable))
    await expect(PAY_CALL).not.toHaveBeenCalled()

    // A new card says so under its first field.
    await chooseNew(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(errorsOf(popup)).toEqual([PAYMENT_WORDS.cardUnavailable]))
    await expect(PAY_CALL).not.toHaveBeenCalled()
    await expect(world.stripe.asked).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Store credit and a gift card (WQ240)

/**
 * Store credit ticked: asked about at once, all £12 of it; its row above "To pay" and Pay £3. The stepper lowers it: two
 * presses, one ask, once they have stopped. What is sent is what the Worker quoted for it.
 */
export const StoreCredit: Story = {
  name: 'Store credit, some of it (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await expect(rowsOf(popup).slice(-2)).toEqual([
      ['Store credit', '−£12'],
      ['To pay', '£3'],
    ])
    await expect(within(popup).getByRole('spinbutton', { name: CHECKOUT_COPY.storeCreditAmount })).toHaveValue('12')
    // Stripe's wallet buttons are told the figure a card now pays.
    await expect(world.stripe.asked).toEqual(['amount 300', 'amount 300'])

    await userEvent.click(within(popup).getByRole('button', { name: 'One pound less' }))
    await userEvent.click(within(popup).getByRole('button', { name: 'One pound less' }))
    await waitFor(() => expect(button(popup, 'Pay £5')).not.toHaveAttribute('aria-busy'))
    await expect(within(popup).getByRole('spinbutton', { name: CHECKOUT_COPY.storeCreditAmount })).toHaveValue('10')
    await expect(asks()).toEqual([
      { storeCredit: null, giftCard: null },
      { storeCredit: '12.00', giftCard: null },
      { storeCredit: '10.00', giftCard: null },
    ])

    await userEvent.click(button(popup, 'Pay £5'))
    await paidAndGone(canvasElement, popup, 'Paid 5.00')
    await expect(presses().sent).toEqual([{ storeCredit: '10.00', giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '5.00' } }])
  },
}

/** Store credit ticked, left as it is: for its picture and the a11y check. */
export const StoreCreditTicked: Story = {
  name: 'Store credit ticked (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await drawnOnDesktop(popup)
  },
}

/** The same on a phone: the stepper beside the words, the note under nothing cut off. */
export const StoreCreditTickedMobile: Story = {
  name: 'Store credit ticked, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await drawnOnPhone(popup)
  },
}

/**
 * A gift card: typed and applied, its chip shows its last four only, with what it pays and what that leaves on it, its row
 * stands above "To pay", and the field goes (one gift card a change). The chip's × brings the field back, empty. The focus
 * stays in the gift card's part both times.
 */
export const GiftCard: Story = {
  name: 'A gift card, taken off again and used (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const part = partOf(popup, 'gift-card') as HTMLElement
    const apply = async () => {
      await userEvent.type(within(popup).getByRole('textbox', { name: 'Gift card code' }), 'paddockpkds{Enter}')
      await waitFor(() => expect(button(popup, 'Pay £9.50')).not.toHaveAttribute('aria-busy'))
    }
    await apply()
    await expect(rowsOf(popup).slice(-2)).toEqual([
      ['Gift card: ••••PKDS', '−£5.50'],
      ['To pay', '£9.50'],
    ])
    await expect(within(popup).queryByRole('textbox', { name: 'Gift card code' })).toBeNull()
    await expect(within(part).getByText('Gift card ••••PKDS: £5.50 used - £0 left on this card')).toBeVisible()
    await expect(part.textContent).not.toContain('PADDOCKPKDS')
    await waitFor(() => expect(document.activeElement).toBe(part))

    await userEvent.click(within(popup).getByRole('button', { name: 'Remove ••••PKDS' }))
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect(within(popup).getByRole('textbox', { name: 'Gift card code' })).toHaveValue('')
    await waitFor(() => expect(document.activeElement).toBe(part))

    await apply()
    await userEvent.click(button(popup, 'Pay £9.50'))
    await paidAndGone(canvasElement, popup, 'Paid 9.50')
    await expect(presses().sent).toEqual([{ storeCredit: null, giftCard: { code: 'PADDOCKPKDS', amount: '5.50' }, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '9.50' } }])
  },
}

/** A gift card on, left as it is: for its picture and the a11y check. */
export const GiftCardOn: Story = {
  name: 'A gift card on (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await userEvent.type(within(popup).getByRole('textbox', { name: 'Gift card code' }), 'PADDOCKPKDS{Enter}')
    await waitFor(() => expect(button(popup, 'Pay £9.50')).not.toHaveAttribute('aria-busy'))
    await drawnOnDesktop(popup)
  },
}

/** A code that is no gift card: the Worker's words under the field, which keeps what was typed; nothing is taken off. */
export const GiftCardRefused: Story = {
  name: 'A code that isn’t a gift card (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const field = within(popup).getByRole('textbox', { name: 'Gift card code' })
    await userEvent.type(field, 'NOTACARD{Enter}')
    await waitFor(() => expect(within(popup).getByText('We don’t recognise this code.')).toBeVisible())
    await expect(field).toHaveValue('NOTACARD')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(rowsOf(popup).at(-1)).toEqual(['To pay', '£15'])
    // Let go: the next ask (and a press) is without it.
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await expect(asks().at(-1)).toEqual({ storeCredit: '12.00', giftCard: null })
  },
}

/**
 * Store credit covers all of it: no card is asked for, "Nothing left to pay" in the ways' place, and the button makes the
 * change. Stripe is never asked, and while it is on its way a screen reader is told the change is being confirmed.
 */
export const NothingLeft: Story = {
  name: 'Store credit covers it: no card (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ figures: plentyFigures, hold: 'press' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(within(popup).getByText(WORDS.nothingLeft('Add add-ons'))).toBeVisible())
    await expect(rowsOf(popup).slice(-2)).toEqual([
      ['Store credit', '−£15'],
      ['To pay', '£0'],
    ])
    await expect(waysOf(popup)).toEqual([])
    const add = button(popup, 'Add add-ons')
    await waitFor(() => expect(add).not.toHaveAttribute('aria-busy'))
    await userEvent.click(add)
    await waitFor(() => expect(busyWordsOf(popup)).toEqual(['Confirming your change']))
    held.answer()
    await paidAndGone(canvasElement, popup, 'Made, with no card')
    await expect(presses().sent).toEqual([{ storeCredit: '15.00', giftCard: null, payWith: null, confirmed: { amountDue: '15.00', toPay: '0.00' } }])
    await expect(world.stripe.asked).toEqual([])
    await expect(FINISH_CALL).not.toHaveBeenCalled()
  },
}

/** Store credit and then a gift card cover it between them, left as it is: for its picture and the a11y check. */
export const BothCover: Story = {
  name: 'Store credit and a gift card cover it (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await userEvent.type(within(popup).getByRole('textbox', { name: 'Gift card code' }), 'PADDOCKPKDS{Enter}')
    await waitFor(() => expect(within(popup).getByText('Nothing left to pay')).toBeVisible())
    await expect(rowsOf(popup).slice(-3)).toEqual([
      ['Store credit', '−£12'],
      ['Gift card: ••••PKDS', '−£3'],
      ['To pay', '£0'],
    ])
    await waitFor(() => expect(button(popup, 'Add add-ons')).not.toHaveAttribute('aria-busy'))
    await drawnOnDesktop(popup)
  },
}

/**
 * Every figure is the Worker's (WQ123): given figures that don't add up, the row, the button, the wallet's sheet and the
 * press all have "To pay" as it came, and none is worked out here.
 */
export const FiguresAreTheWorkers: Story = {
  name: 'Every figure is the Worker’s, none is summed here',
  ...on('desktop'),
  beforeEach: fresh({ figures: () => ({ ...storeCredit, toPay: '2.75' }) }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(rowsOf(popup).slice(-2)).toEqual([
      ['Store credit', '−£12'],
      ['To pay', '£2.75'],
    ])
    await expect(button(popup, 'Pay £2.75')).toBeVisible()
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await userEvent.click(await walletButton(popup, 'apple_pay'))
    await paidAndGone(canvasElement, popup, 'Paid 2.75')
    await expect(world.stripe.asked).toEqual(['sheet payment 275', 'wallet payment'])
    await expect(presses().sent).toEqual([{ storeCredit: '12.00', giftCard: null, payWith: 'card', confirmed: { amountDue: '15.00', toPay: '2.75' } }])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Apple Pay and Google Pay

/**
 * Apple Pay chosen: its own button takes Pay's place (WQ128), its sheet for the figure a card pays, with no renewal in it
 * and nothing kept. The change is pressed once the sheet is agreed, and the sheet confirms its payment.
 */
export const ApplePay: Story = {
  name: 'Apple Pay (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    const pays = await walletButton(popup, 'apple_pay')
    await expect(within(popup).queryByRole('button', { name: 'Pay £15' })).toBeNull()
    await expect(within(popup).getByText('Pay with Apple Pay using the button below')).toBeVisible()
    await drawnOnDesktop(popup)
    await expect(round(box(pays.parentElement as HTMLElement).width, box(pays.parentElement as HTMLElement).height)).toEqual([544, 40])
    await expect([world.walletOptions.apple_pay?.returnTo, world.walletOptions.apple_pay?.keepCard, world.walletOptions.apple_pay?.recurring()]).toEqual(['/account/bookings/booking-1', false, null])
    await expect(PAY_CALL).not.toHaveBeenCalled()

    await userEvent.click(pays)
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(world.stripe.asked).toEqual(['sheet payment 1500', 'wallet payment'])
    await expect(presses().sent).toEqual([{ storeCredit: null, giftCard: null, payWith: 'card', confirmed: { amountDue: '15.00', toPay: '15.00' } }])
  },
}

/** Google Pay chosen on a phone, left as it is: for its picture and the a11y check. */
export const GooglePayMobile: Story = {
  name: 'Google Pay, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Google Pay' }))
    const pays = await walletButton(popup, 'google_pay')
    await drawnOnPhone(popup)
    await expect(round(box(pays.parentElement as HTMLElement).width, box(pays.parentElement as HTMLElement).height)).toEqual([326, 40])
  },
}

/** The bank refuses the wallet's card: its line has no fields to stand under, so the words above the button are the step's; the button stays to try again. */
export const WalletRefused: Story = {
  name: 'The bank refuses the wallet’s card (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { wallet: { cardWords: DECLINED } }, finish: [done(CHANGE_NOT_PAID)] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Google Pay' }))
    await userEvent.click(await walletButton(popup, 'google_pay'))
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.cardRefused))
    await expect(world.stripe.asked).toEqual(['sheet payment 1500', 'wallet payment'])
    await expect(FINISH_CALL).toHaveBeenCalledTimes(1)
    await waitFor(() => expect((popup.querySelector('[data-wallet-button="google_pay"]') as HTMLElement).inert).toBe(false))
    await expect(await walletButton(popup, 'google_pay')).toBeVisible()
  },
}

/** The sheet is agreed and the Worker refuses the press: nothing was given to Stripe to confirm, so the sheet closes as not paid. */
export const WalletNotSent: Story = {
  name: 'A wallet, and the Worker refuses: the sheet closes as not paid (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ pay: [SWITCHED_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await userEvent.click(await walletButton(popup, 'apple_pay'))
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF.message))
    await expect(world.stripe.asked).toEqual(['sheet payment 1500', 'sheet failed'])
    await expect(FINISH_CALL).not.toHaveBeenCalled()
  },
}

/**
 * A wallet is offered only once its own button says it is here (WQ175). Google Pay's says it isn't; Apple Pay's never says
 * anything, as when Stripe refuses what its button was asked: neither is offered, and the saved card pays.
 */
export const NoWallets: Story = {
  name: 'Neither wallet is here: neither is offered (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ stripe: { wallets: { applePay: true, googlePay: false }, silent: ['apple_pay'] } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    // Each button has been made, so each has had its chance to say.
    await waitFor(() => expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 }))
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card'], 'saved_card'])
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(world.stripe.asked).toEqual(['saved card payment'])
  },
}

/** The wallet chosen goes (Stripe says it can't be used here after all): the saved card again, Pay back in its place, and the step says so. */
export const WalletGone: Story = {
  name: 'The wallet chosen goes: the saved card again (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await walletButton(popup, 'apple_pay')
    world.stripe.lose('apple_pay')
    await waitFor(() => expect(noticeOf(popup)).toBe(PAYMENT_WORDS.walletGone('Apple Pay')))
    await expect([waysOf(popup), chosenWay(popup)]).toEqual([['saved_card', 'card', 'google_pay'], 'saved_card'])
    await expect(button(popup, 'Pay £15')).toBeVisible()
    // Apple Pay's choice, which had the focus, went with its wallet: Close takes it.
    await waitFor(() => expect(document.activeElement).toBe(button(popup, 'Close')))
    await expect(PAY_CALL).not.toHaveBeenCalled()

    // Choosing a way again takes the line away.
    await userEvent.click(within(popup).getByRole('radio', { name: 'Google Pay' }))
    await expect(noticeOf(popup)).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Refused, and not answered

/** The figures moved while the customer looked at them (R7): the press is refused, nothing is held, and Pay has the new figure. */
export const FiguresChanged: Story = {
  name: 'The figures have changed: nothing is taken (not drawn)',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    world.figures = () => ({ ...addOns, amountDue: '18.00', toPay: '18.00' })
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(button(popup, 'Pay £18')).not.toHaveAttribute('aria-busy'))
    await expect(noticeOf(popup)).toBe(FIGURES_CHANGED.message)
    await expect(rowsOf(popup).at(-1)).toEqual(['To pay', '£18'])
    await expect(ON_STALE).toHaveBeenCalledTimes(1)
    await expect([world.made.size, world.stripe.asked]).toEqual([0, ['amount 1800', 'amount 1800']])

    await userEvent.click(button(popup, 'Pay £18'))
    await paidAndGone(canvasElement, popup, 'Paid 18.00')
    await expect(new Set(presses().keys).size).toBe(2)
  },
}

/** The switch is off (`website_flows`): the Worker's words, and nothing is taken. As it is until Wayne turns it on. */
export const SwitchedOff: Story = {
  name: 'Switched off (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ pay: [SWITCHED_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(noticeOf(popup)).toBe(SWITCHED_OFF.message))
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect([world.made.size, world.stripe.asked]).toEqual([0, []])
  },
}

/** The change can't be made at all, said before anything is shown: the Worker's words and Back, with no figures and no Pay. */
export const CantBeChanged: Story = {
  name: 'The change can’t be made (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ quote: [CANT_CHANGE] }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'refused')).toHaveTextContent(CANT_CHANGE.message))
    await expect(partNames(popup)).toEqual([null, 'refused', null])
    await expect(within(popup).getAllByRole('button').map((one) => one.textContent)).toEqual(['Close', 'Back'])
    await expect(ON_STALE).toHaveBeenCalledTimes(1)
    await risen(popup, 'middle')
  },
}

/**
 * W92z2 (M-a11y 1): a refusal, or figures that couldn't be read, are read out. The step's status element is there from
 * its opening, drawn and empty while the figures are read, so a screen reader already knows it when the words are put
 * into it (made together with its words, as it was, it was often skipped). Empty, it takes no room: the quiet line is
 * 32 under the title, as the words then are.
 */
const readOut =
  (words: string, kind: 'refused' | 'fault'): NonNullable<Story['play']> =>
  async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'checking')).not.toBeNull())
    const header = modalOf(popup).firstElementChild as HTMLElement
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    await expect(gap(header, partOf(popup, 'checking') as HTMLElement)).toBe(32)
    held.answer()
    await waitFor(() => expect(status).toHaveTextContent(words))
    // The element that was there, and the popup's only one: the words were put into it.
    await expect([status.getAttribute('data-change-pay'), within(popup).getAllByRole('status')]).toEqual([kind, [status]])
    await expect(gap(header, status)).toBe(32)
  }

export const CantBeChangedReadOut: Story = {
  name: 'The change can’t be made: read out (its status is there before its words)',
  ...on('desktop'),
  beforeEach: fresh({ quote: [CANT_CHANGE], hold: 'quote' }),
  play: readOut(CANT_CHANGE.message, 'refused'),
}

export const QuoteFaultReadOut: Story = {
  name: 'What there is to pay couldn’t be read: read out (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ quote: [NO_ANSWER], hold: 'quote' }),
  play: readOut(WORDS.noQuote, 'fault'),
}

/** What there is to pay couldn't be read: the words, and Try again asks again. */
export const QuoteNoAnswer: Story = {
  name: 'What there is to pay couldn’t be read, then asked again (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ quote: [NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'fault')).toHaveTextContent(WORDS.noQuote))
    await expect(within(popup).queryByRole('button', { name: /^Pay/ })).toBeNull()
    await userEvent.click(button(popup, 'Try again'))
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    // Try again, which had the focus, has gone: Close takes it.
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await expect(partOf(popup, 'fault')).toBeNull()
  },
}

/** The same, left as it is: for its picture and the a11y check. */
export const QuoteFault: Story = {
  name: 'What there is to pay couldn’t be read (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ quote: [NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    const popup = popupOf(canvasElement)
    await waitFor(() => expect(partOf(popup, 'fault')).toBeVisible())
    await risen(popup, 'middle')
  },
}

/** Store credit ticked and the Worker can't be reached: the tick goes back, so what is shown and what Pay sends are still one quote's. */
export const LaterQuoteNoAnswer: Story = {
  name: 'Store credit ticked, and no answer: as it was (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ quote: ['now', NO_ANSWER] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const tick = within(popup).getByRole('checkbox', { name: 'Store Credit' })
    await userEvent.click(tick)
    await waitFor(() => expect(noticeOf(popup)).toBe(WORDS.noQuote))
    await expect(tick).not.toBeChecked()
    await expect(rowsOf(popup).at(-1)).toEqual(['To pay', '£15'])
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(presses().sent[0]?.storeCredit).toBeNull()
  },
}

/**
 * Store credit ticked, then unticked before its figures were back: those come last, for a choice since changed, and change
 * nothing. What stands, and what Pay sends, is the newest ask's.
 */
export const LateQuote: Story = {
  name: 'Store credit ticked and unticked, the first answer coming last: not shown (not drawn)',
  ...on('desktop'),
  beforeEach: fresh({ hold: 'second_quote' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const tick = within(popup).getByRole('checkbox', { name: 'Store Credit' })
    await userEvent.click(tick)
    await waitFor(() => expect(QUOTE_CALL).toHaveBeenCalledTimes(2))
    await userEvent.click(tick)
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await expect(asks()).toEqual([
      { storeCredit: null, giftCard: null },
      { storeCredit: '12.00', giftCard: null },
      { storeCredit: null, giftCard: null },
    ])

    held.answer()
    // It should change nothing, so nothing on the page says it has come: once it is in, the popup is given a moment to draw.
    await QUOTE_CALL.mock.results[1]?.value
    await new Promise((soon) => setTimeout(soon, 150))
    await expect(tick).not.toBeChecked()
    await expect(rowsOf(popup).at(-1)).toEqual(['To pay', '£15'])
    await userEvent.click(button(popup, 'Pay £15'))
    await paidAndGone(canvasElement, popup, 'Paid 15.00')
    await expect(presses().sent).toEqual([{ storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } }])
  },
}

/** A login the Worker won't take, as the step opens: the popup closes and the frame asks who is signed in. */
export const SignedOutOnOpening: Story = {
  name: 'Signed out as it opens: it closes, and the frame asks again',
  ...on('desktop'),
  beforeEach: fresh({ login: null }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Add add-ons' }))
    await waitFor(() => expect(CHECK).toHaveBeenCalledTimes(1))
    await slidAway(popupOf(canvasElement))
    await expect(QUOTE_CALL).not.toHaveBeenCalled()
  },
}

/** The same at the press: nothing was held or taken. */
export const SignedOutOnPay: Story = {
  name: 'Signed out at the press: it closes, and the frame asks again',
  ...on('desktop'),
  beforeEach: fresh({ pay: [SIGNED_OUT] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(CHECK).toHaveBeenCalledTimes(1))
    await slidAway(popup)
    await expect([world.made.size, world.stripe.asked]).toEqual([0, []])
    await expect(toldOf(canvasElement)).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Closing

/**
 * Closed without paying: Esc, Back, Close and the shade each close it, send nothing and give the focus back to the page's
 * button. Opened again it starts afresh: what was typed and ticked is gone, and what there is to pay is asked for again.
 */
export const Closing: Story = {
  name: 'Closed without paying, and opened again afresh',
  ...on('desktop'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    const closes: ((popup: HTMLElement) => Promise<void>)[] = [
      async () => {
        await userEvent.keyboard('{Escape}')
      },
      async (popup) => userEvent.click(button(popup, 'Back')),
      async (popup) => userEvent.click(button(popup, 'Close')),
      // The shade: a press on the layer round the popup.
      async () => userEvent.click(partOf(canvasElement, 'layer') as HTMLElement),
    ]
    for (const [index, close] of closes.entries()) {
      const popup = await opened(canvasElement)
      await expect(asks().at(-1)).toEqual({ storeCredit: null, giftCard: null })
      await expect(within(popup).getByRole('checkbox', { name: 'Store Credit' })).not.toBeChecked()
      await expect(chosenWay(popup)).toBe('saved_card')
      await expect(world.stripe.made).toEqual({ apple_pay: index + 1, google_pay: index + 1 })
      await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
      await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
      await chooseNew(popup)
      await typeCard(popup)
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Add add-ons' })))
      await slidAway(popup)
    }
    await expect(canvasElement.querySelector('[data-story-page]')?.closest('[inert]')).toBeNull()
    await expect(PAY_CALL).not.toHaveBeenCalled()
    await expect(toldOf(canvasElement)).toBeNull()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2: the W92z audit's M-a11y 6

/**
 * The keyboard's ring on the gift card's field is there and whole: round the field's whole box (it holds the arrow),
 * 2px and 2px out, and nothing it stands in cuts it off.
 */
const giftCardRing = (device: 'desktop' | 'mobile' | 'w320'): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  ...on(device),
  beforeEach: fresh(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    // By keyboard: Tab says so.
    await userEvent.tab()
    await expect(fieldRings(partOf(popup, 'gift-card') as HTMLElement)).toEqual([{ field: 'Gift card code', ring: 'solid 2px 2px', cutOffBy: [] }])
  },
})

export const GiftCardRing: Story = { name: 'The keyboard’s ring on the gift card’s field is whole (W92z2)', ...giftCardRing('desktop') }
export const GiftCardRingMobile: Story = { name: 'The keyboard’s ring on the gift card’s field is whole, on a phone (W92z2)', ...giftCardRing('mobile') }
export const GiftCardRingNarrow: Story = { name: 'The keyboard’s ring on the gift card’s field is whole, at 320 (W92z2)', ...giftCardRing('w320') }
