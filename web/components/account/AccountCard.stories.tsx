import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe, type FakeStripe, type FakeStripeScript } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { CustomerCardSaveOutput, CustomerCardSetupOutput, CustomerDashboardOutput, CustomerMembership, CustomerMembershipsOutput } from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'
import type { AccountAsks } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { PaymentSeam, WalletKind, WalletOptions } from '@/lib/checkout/payment-seam'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountDashboard } from './AccountDashboard'
import { AccountDetails } from './AccountDetails'
import { AccountMembership } from './AccountMembership'
import { AccountShell } from './AccountShell'
import { SAMPLE_ACCOUNT_PICTURES } from './sample-bookings'
import { EVERY_ATTENTION, FULL_DASHBOARD, FULL_SECTIONS } from './sample-dashboard'
import { ACTIVE, ONE_ACTIVE, PAYMENT_FAILED } from './sample-memberships'
import { CARD_CONFIRMED, CARD_DECLINED, CARD_NOT_CONFIRMED, CARD_NOT_FOUND, CARD_NOT_REUSABLE, CARD_SAVED, CARD_SAVED_CONFIRMING, CARD_SETUP, CARD_TRY_AGAIN, CARDS_OFF, NO_WRITES } from './sample-writes'

// W92h: Update card and Add card (Figma 02 Designs - Stage 1: Update card 1399:38281, on a phone 1177:20641; Add card
// 1399:38309, on a phone 1180:24257), the one popup (CardPopup) opened from each place that offers it: Personal info's
// Replace card and Add card, the Membership card's Update card, the Dashboard's Card expiring and failed payment. The
// card's fields and the ways to give a card are the checkout's own PaymentMethods. Stripe is the checkout stories' fake
// (components/checkout/sample-payment.ts) and the story's Worker answers at once with the samples
// (components/account/sample-writes.ts): a save that goes through moves its reads on (the new card on Personal info, on
// each membership and on the Dashboard), as the Worker's own would. No payment is taken by any of it.
//
// Not drawn: every state but the two popups as they open (the fields' words, the bank's, the Worker's refusals, a wallet
// chosen, hidden or gone, the toasts but "Card replaced", the popup at 320). The phone frames differ: Update card's
// draws the desktop row of ways squeezed, Add card's the checkout's phone layout; both are built as the checkout's (the
// W92h report asks).

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const REJOIN = '/memberships-and-passes#memberships'

/** A customer with no membership (the menu has none: Apple Pay is told of no renewal, and nothing is read for it). */
const NOT_A_MEMBER: AccountSection[] = ['dashboard', 'bookings', 'events', 'orders', 'store_credit', 'details', 'preferences']
/** A member: Personal info reads the memberships when the popup first opens (what Apple Pay is told of the renewals). */
const MEMBER: AccountSection[] = FULL_SECTIONS

const signedIn = (sections: AccountSection[]): Account => ({
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections } },
  check: fn(async () => ({ status: 'signed_out' as const })),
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
  /** The save, or the memberships' read, waits until the story lets it go (`held.answer`). */
  hold?: 'save' | 'memberships'
}

/** The story's Worker and Stripe as they stand: made afresh before each story (`fresh`). */
const world: {
  stripe: FakeStripe
  /** What each wallet's own button was made with (what Apple Pay is told, the page's address for Stripe). */
  walletOptions: Partial<Record<WalletKind, WalletOptions>>
  details: CustomerDetailsOutput
  memberships: CustomerMembershipsOutput
  dashboard: CustomerDashboardOutput
} = { stripe: fakeStripe(), walletOptions: {}, details: DETAILS, memberships: ONE_ACTIVE, dashboard: FULL_DASHBOARD }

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
const DASHBOARD_READ = fn<AccountAsks['dashboard']>()
const SETUP_CALL = fn<AccountWrites['cardSetup']>()
const SAVE_CALL = fn<AccountWrites['cardSave']>()
const WRITES: AccountWrites = { ...NO_WRITES, cardSetup: SETUP_CALL, cardSave: SAVE_CALL }

/** An answer the story gives when it is ready (to see the page while it is on its way). */
const held: { answer: () => void } = { answer: () => {} }

/** The card is saved: the Worker's reads show it from now on (no payment is taken, so a failed payment stays failed). */
function cardNowSaved(card: CustomerCardSaveOutput['card']) {
  const saved = { brand: card.brand, last4: card.last4 }
  const withCard = (membership: CustomerMembership): CustomerMembership => (membership.status === 'ended' ? membership : { ...membership, card: saved })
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
    const gate = new Promise<void>((resolve) => {
      held.answer = resolve
    })

    DETAILS_READ.mockReset()
    DETAILS_READ.mockImplementation(async () => ({ kind: 'answer', answer: world.details }))
    MEMBERSHIPS_READ.mockReset()
    MEMBERSHIPS_READ.mockImplementation(async () => {
      if (script.hold === 'memberships') await gate
      return { kind: 'answer', answer: world.memberships }
    })
    DASHBOARD_READ.mockReset()
    DASHBOARD_READ.mockImplementation(async () => ({ kind: 'answer', answer: world.dashboard }))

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
        cardNowSaved(CARD_SAVED.card)
        return NO_ANSWER
      }
      if (step.kind === 'done') cardNowSaved(step.answer.card)
      return step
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

type Device = 'desktop' | 'mobile' | 'w320'

/** The three pages that open the popup, each at its own address (the address Stripe is given for a wallet's return). */
const PAGES = {
  details: { pathname: '/account/details', page: <AccountDetails token={TOKEN} ask={DETAILS_READ} askMemberships={MEMBERSHIPS_READ} writes={WRITES} cardSeam={SEAM} /> },
  membership: { pathname: '/account/membership', page: <AccountMembership token={TOKEN} rejoinAddress={REJOIN} ask={MEMBERSHIPS_READ} writes={WRITES} cardSeam={SEAM} /> },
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
const cardSection = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-account-section="card"]') as HTMLElement
/** The saved card's lines on Personal info ("Visa •••• 1234", "Expires 08/28"); null with none. */
const savedCardOf = (canvasElement: HTMLElement): (string | null)[] | null => {
  const card = cardSection(canvasElement).querySelector('[data-saved-card]')
  return card ? [...card.querySelectorAll('p')].map((line) => line.textContent) : null
}

/** Presses what opens the popup (by its name) and gives the popup once its fields are there. */
async function opened(canvasElement: HTMLElement, name: string): Promise<HTMLElement> {
  const press = await within(canvasElement).findByRole('button', { name })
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
const toastAt = async (canvasElement: HTMLElement, tone: 'success' | 'error', device: 'desktop' | 'mobile') => {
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
 * page behind doesn't): Cancel can be reached, 16 from the foot. Nothing scrolls sideways.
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
    await expect(layer.scrollHeight).toBeGreaterThan(layer.clientHeight)
    await expect(layer.scrollWidth).toBe(layer.clientWidth)
    layer.scrollTo(0, layer.scrollHeight)
    await waitFor(() => expect(Math.round(window.innerHeight - box(modal).bottom)).toBe(16))
    await expect(Math.round(box(within(popup).getByRole('button', { name: 'Cancel' })).width)).toBe(256)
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

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card added')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await saveTyped(popup)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card added')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced. We’re confirming this with our payment provider.')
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
 * card says so under Card number. Nothing is sent.
 */
export const StripeNotThere: Story = {
  name: 'Stripe can’t be loaded (not drawn)',
  ...on('details'),
  beforeEach: fresh({ stripe: { ready: false, wallets: { applePay: false, googlePay: false } } }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await stripeHasSaid()
    await expect(waysOf(popup)).toEqual([])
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t start saving your card just now. Nothing has changed. Please try again.'))
    await expect(world.stripe.asked).toEqual([])
    await expect(SAVE_CALL).not.toHaveBeenCalled()

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    const keys = SETUP_CALL.mock.calls.map((call) => call[1])
    await expect([keys.length, keys[0] === keys[1]]).toEqual([2, true])
    await expect(world.stripe.asked).toEqual(['card setup Bob Test HX7 6AA'])
    await slidAway(popup)
  },
}

/** A save refused with words that end that card-save: the popup stays, nothing is saved, and the next press starts a new one. */
const refusedThenNew = (refusal: AccountWrite<CustomerCardSaveOutput>, words: string): Pick<Story, 'beforeEach' | 'play'> => ({
  beforeEach: fresh({ save: [refusal, done(CARD_SAVED)] }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe(words))
    await expect(getComputedStyle(popup).visibility).toBe('visible')
    await expect(savedCardOf(canvasElement)).toEqual(['Visa •••• 1234', 'Expires 08/28'])
    await expect(canvas.queryByRole('status')).toBeNull()
    // What was typed is still there, to change or send again.
    await expect(within(popup).getByRole('textbox', { name: 'Name on card' })).toHaveValue('Bob Test')

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t save your card just now. Nothing has changed. Please try again.'))

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Add card')
    await saveTyped(popup)
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t confirm that your card was saved. Please try again.'))
    await waitFor(() => expect(savedCardOf(canvasElement)).toEqual(['Mastercard •••• 4444', 'Expires 04/30']))
    await expect(DETAILS_READ).toHaveBeenCalledTimes(2)
    // Still the popup that was opened, over the page as it now is.
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add card' })).toBe(popup)
    await expect(canvas.queryByRole('status')).toBeNull()

    await waitFor(() => expect(saveButton(popup)).not.toHaveAttribute('aria-busy'))
    await userEvent.click(saveButton(popup))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card added')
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
  play: async ({ canvas, canvasElement }) => {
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
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Replace card')
    await waitFor(() => expect(MEMBERSHIPS_READ.mock.calls).toEqual([['story-login']]))
    await stripeHasSaid()
    await expect(waysOf(popup)).toEqual([])
    await expect(world.stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })

    held.answer()
    await userEvent.click(await within(popup).findByRole('radio', { name: 'Apple Pay' }))
    await expect(waysOf(popup)).toEqual(['card', 'apple_pay', 'google_pay'])
    await userEvent.click(await walletButton(popup, 'apple_pay'))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
  play: async ({ canvas, canvasElement }) => {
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
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'desktop')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await expect(MEMBERSHIPS_READ).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Update card (••••4444)' })))
    await slidAway(popup)
    await expect(canvasElement.querySelector('[data-membership-list]')?.closest('[inert]')).toBeNull()
  },
}

/** On a phone: the popup 80 down, the toast in its place, the card's button naming the new card. */
export const FromMembershipMobile: Story = {
  name: 'From the Membership card, on a phone',
  ...on('membership', 'mobile'),
  beforeEach: fresh(),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await drawnOnPhone(popup, ['line', 'methods', 'buttons'])
    await saveTyped(popup)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)', 'Cancel membership']))
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * A failed renewal's card: Update card is its one button. The card is saved and no payment is taken (Q45): read again,
 * the membership still says Payment failed (paying it then and there is W92i's).
 */
export const FromFailedPayment: Story = {
  name: 'From a failed payment’s card: saved, and still owed (no payment taken)',
  ...on('membership'),
  beforeEach: fresh({ memberships: { memberships: [PAYMENT_FAILED] } }),
  play: async ({ canvas, canvasElement }) => {
    const tag = () => membershipCard(canvasElement).querySelector('[data-status-tag]')?.textContent
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await expect(tag()).toBe('Payment failed')
    // The popup's own buttons (each wallet's unseen button aside): Save card and Cancel, and none that pays (W92i's).
    const buttons = [...(partOf(popup, 'buttons') as HTMLElement).querySelectorAll('button')].filter((button) => !button.closest('[data-wallet-button]'))
    await expect(buttons.map((button) => button.textContent)).toEqual(['Save card', 'Cancel'])
    await saveTyped(popup)

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    await waitFor(() => expect(membershipPresses(canvasElement)).toEqual(['Update card (••••4444)']))
    await expect(tag()).toBe('Payment failed')
    // Only the two card presses were sent: nothing that pays.
    await expect([SETUP_CALL.mock.calls.length, SAVE_CALL.mock.calls.length]).toEqual([1, 1])
    await slidAway(popup)
  },
}

const attentionTitles = (canvasElement: HTMLElement): (string | null)[] => [...canvasElement.querySelectorAll('[data-attention-card] h3')].map((title) => title.textContent)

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

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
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
    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    await toastAt(canvasElement, 'success', 'mobile')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(['Session Pass expiring soon']))
    await slidAway(popup)
    await noSideways()
  },
}

/**
 * The Dashboard's failed payment: Update card (••••1234) opens the popup. Saved: the card expiring is no longer listed,
 * and the failed payment still is (no payment is taken), its button naming the new card, with the focus again.
 */
export const FromDashboardFailed: Story = {
  name: 'From the Dashboard’s failed payment: saved, and still listed',
  ...on('dashboard'),
  beforeEach: fresh({ dashboard: EVERY_ATTENTION }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    const before = attentionTitles(canvasElement)
    await expect(before).toContain('Card expiring')
    const popup = await opened(canvasElement, 'Update card (••••1234)')
    await saveTyped(popup)

    await expect(await canvas.findByRole('status')).toHaveTextContent('Card replaced')
    await waitFor(() => expect(attentionTitles(canvasElement)).toEqual(before.filter((title) => title !== 'Card expiring')))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('button', { name: 'Update card (••••4444)' })))
    await expect(canvasElement.querySelector('[data-attention-card="payment_failed"]')).not.toBeNull()
    await slidAway(popup)
  },
}
