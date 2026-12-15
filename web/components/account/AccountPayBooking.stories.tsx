import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { SAMPLE_ADD_ONS } from '@/components/modules/booking/sample-book'
import { fontOf, heardNow, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import type { CustomerDashboardOutput } from '@/contracts/customer-account'
import type { AccountAsks } from '@/lib/account/api'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking } from './AccountBookingDetail'
import { AccountDashboard } from './AccountDashboard'
import { AccountShell } from './AccountShell'
import {
  AFTER_SETTLE,
  AFTER_SETTLE_NO_CARD,
  CHANGES_OFF,
  PAY_BY_PASSED_BOOKING,
  SETTLE_NOTHING_TO_PAY,
  SETTLE_TOO_LATE,
} from './sample-booking-changes'
import { answered, PAYMENT_NEEDED_BOOKING, SAMPLE_ACCOUNT_PICTURES } from './sample-bookings'
import { CHANGE_CONFIRMING, CHANGE_NOT_PAID, CHANGE_PAYMENT } from './sample-change-pay'
import { CHANGE_CLOCK, CHANGE_SEAM, CHANGE_TOKEN, CHANGE_WRITES, changeWorld, READ_BOOKING, READ_DASHBOARD, story, type ChangeScript } from './sample-change-worker'
import { BOOKING_TO_PAY, FULL_SECTIONS } from './sample-dashboard'

// W92n (WQ241, G8): paying for a Payment needed booking, from its own page and from the Dashboard's item. Figma draws none
// of it: the tag and the pay-by are W92a's, Pay now stands with the booking's other buttons (1175:14194) or in the
// AttentionCard (1236:4120), and the popup is the add-ons' pay popup (1399:34508), whose own states are
// ChangePayPopup.stories.tsx's. The story's Worker and Stripe are sample-change-worker.ts's.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES

const meta = {
  title: 'Account/Pay for a booking',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/bookings/booking-5' } } },
  args: {
    children: (
      <AccountBooking
        bookingId={PAYMENT_NEEDED_BOOKING.bookingId}
        askPictures={PICTURES}
        token={CHANGE_TOKEN}
        ask={READ_BOOKING}
        writes={CHANGE_WRITES}
        addOns={SAMPLE_ADD_ONS}
        seam={CHANGE_SEAM}
        clock={CHANGE_CLOCK}
      />
    ),
  },
  render: (args) => (
    <AccountContext value={ACCOUNT}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell {...args} />
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

const on = (device: 'desktop' | 'mobile' | 'w320') => ({ globals: { viewport: { value: device, isRotated: false } } })
/** The Worker with the booking waiting for its payment, and an ordinary booking once it is paid for, unless the story says otherwise. */
const payWorld = (says: ChangeScript = {}) => changeWorld({ booking: PAYMENT_NEEDED_BOOKING, after: AFTER_SETTLE, ...says })
/** The Dashboard in the booking page's place, over the same booking. */
const dashboard = (ask: AccountAsks['dashboard'] = READ_DASHBOARD) => ({
  args: { children: <AccountDashboard askPictures={PICTURES} token={CHANGE_TOKEN} ask={ask} writes={CHANGE_WRITES} cardSeam={CHANGE_SEAM} clock={CHANGE_CLOCK} /> },
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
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

const pressOf = (canvasElement: HTMLElement): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: 'Pay now' })
const actionsIn = (canvasElement: HTMLElement): HTMLElement[] => [...(canvasElement.querySelector('[data-detail-actions]')?.children ?? [])] as HTMLElement[]
const noteOf = (canvasElement: HTMLElement): HTMLElement | null => canvasElement.querySelector('[data-detail-note]')
const sectionOf = (canvasElement: HTMLElement, key: string): HTMLElement => canvasElement.querySelector(`[data-detail-section="${key}"]`) as HTMLElement
const rowsOf = (place: Element): (string | null)[][] => [...place.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((words) => words.textContent))

/** The booking's pay popups, shut or open (one for each booking to pay for). */
const popupsOf = (canvasElement: HTMLElement): HTMLElement[] =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-change-pay="popup"]')].filter((popup) => popup.querySelector('h2')?.textContent === 'Pay for booking')
const popupOf = (canvasElement: HTMLElement): HTMLElement => popupsOf(canvasElement)[0] as HTMLElement
const payRowsOf = (popup: HTMLElement): (string | null)[][] => rowsOf(popup.querySelector('[data-change-pay="summary"]') as HTMLElement)
const saidIn = (popup: HTMLElement, part: 'note' | 'notice' | 'refused'): string | null => popup.querySelector(`[data-change-pay="${part}"]`)?.textContent ?? null
const button = (popup: HTMLElement, name: string): HTMLElement => within(popup).getByRole('button', { name })
/** What a screen reader hears of the popup's button while its press is on its way. */
const busyWordsOf = (popup: HTMLElement): string | null => popup.querySelector('[data-change-pay="pay-place"] [data-busy-note]')?.textContent ?? null

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, top: number | 'middle' = 'middle') =>
  waitFor(
    () => {
      const at = top === 'middle' ? Math.max((window.innerHeight - box(popup).height) / 2, 0) : top
      expect([getComputedStyle(popup).visibility, Math.abs(box(popup).top - at) < 1]).toEqual(['visible', true])
    },
    { timeout: 3000 }
  )
/** Once the Worker has said what there is to pay (or refused), and nothing is on its way. */
const asked = async (popup: HTMLElement) => {
  await waitFor(() => expect(popup.querySelector('[data-change-pay="summary"], [data-change-pay="refused"]')).not.toBeNull())
  await waitFor(() => expect(popup.querySelector('[data-change-pay="pay-place"] [aria-busy="true"]')).toBeNull())
}

/** Presses the page's Pay now once it is read, and gives its popup once it has risen with what there is to pay. */
async function opened(canvasElement: HTMLElement, top: number | 'middle' = 'middle'): Promise<HTMLElement> {
  const press = await pressOf(canvasElement)
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await risen(popup, top)
  await asked(popup)
  return popup
}

const gone = async (popup: HTMLElement) => waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })

const ROWS = [
  ['Contrast Therapy', '10:00 - Sunday 15 November'],
  ['Your place', '£15'],
  ['To pay', '£15'],
]
const ON_THE_SAVED_CARD = { pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } } }

// ---------------------------------------------------------------------------------------------------------------------
// The booking's own page

/**
 * A booking waiting for its payment: Pay now is first of the card's buttons, as they are drawn (8 apart), and the note 16
 * under them says by when. It offers nothing else: no Move, Cancel, Add Add-on or Add Guest. Left as it is.
 */
export const Page: Story = {
  name: 'The booking’s page (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld(),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await pressOf(canvasElement))
    const actions = actionsIn(canvasElement)
    await expect(actions.map((press) => press.textContent)).toEqual(['Pay now', 'Add to calendar', 'View Order'])
    await expect(Math.round(box(actions[1] as HTMLElement).left - box(actions[0] as HTMLElement).right)).toBe(8)
    await expect(new Set(actions.map((press) => Math.round(box(press).height))).size).toBe(1)
    const note = noteOf(canvasElement) as HTMLElement
    await expect(note).toHaveTextContent('Pay by 12:00 on Thursday 12 November to keep this booking. After that it will be cancelled.')
    await expect(gap(actions[0] as HTMLElement, note)).toBe(16)
    await expect(canvas.getByText('Payment needed')).toBeVisible()
    await expect(rowsOf(sectionOf(canvasElement, 'payment'))[0]).toEqual(['Pay by', '12:00 - Thursday 12 November'])
    // Its popup is drawn shut, with nothing in it and nothing asked.
    await expect([getComputedStyle(popupOf(canvasElement)).visibility, story.quotes]).toEqual(['hidden', []])
  },
}

/** On a phone: the buttons one under another, each the card's width. Left as it is. */
export const PageMobile: Story = {
  name: 'The booking’s page, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: payWorld(),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await pressOf(canvasElement))
    const actions = actionsIn(canvasElement)
    await expect(actions.map((press) => Math.round(box(press).width))).toEqual([326, 326, 326])
    await expect(gap(actions[0] as HTMLElement, actions[1] as HTMLElement)).toBe(8)
    // The tag beside the heading, 16 from the card's edge, as drawn.
    const tag = canvas.getByText('Payment needed')
    await expect(box(tag).top).toBeLessThan(box(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })).bottom)
    await expect(Math.round(box(tag.closest('[data-booking-detail]') as HTMLElement).right - box(tag.parentElement as HTMLElement).right)).toBe(16)
    await noSideways()
  },
}

/** On the narrowest phone (320): nothing wider than the window; the tag goes under the heading, as there's no room for both on a line. */
export const PageNarrow: Story = {
  name: 'The booking’s page, at 320 wide (not drawn)',
  ...on('w320'),
  beforeEach: payWorld(),
  play: async ({ canvas, canvasElement }) => {
    await fontIn(await pressOf(canvasElement))
    for (const press of actionsIn(canvasElement)) await expect(press.scrollWidth).toBeLessThanOrEqual(press.clientWidth)
    const heading = canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await expect(heading.scrollWidth).toBeLessThanOrEqual(heading.clientWidth)
    await expect(box(canvas.getByText('Payment needed')).top).toBeGreaterThanOrEqual(box(heading).bottom)
    await noSideways()
  },
}

/** Its pay-by has gone by and the Worker's next check hasn't cancelled it yet: no Pay now, and the note says whom to ask. */
export const PayByPassed: Story = {
  name: 'The booking’s page once its pay-by has passed (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ booking: PAY_BY_PASSED_BOOKING }),
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { level: 1, name: 'Contrast Therapy' })
    await expect(actionsIn(canvasElement).map((press) => press.textContent)).toEqual(['Add to calendar', 'View Order'])
    await expect(noteOf(canvasElement)).toHaveTextContent('The time to pay for this booking online has passed. Please contact us if you need help.')
    await expect(canvas.getByRole('link', { name: 'contact us' })).toHaveAttribute('href', '/contact')
    await expect(popupsOf(canvasElement)).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The pay popup

/**
 * Pay now: the add-ons' pay popup, its lines the booking and their own place, at what the Worker says it costs; the saved
 * card chosen; the note; Pay £15 and Back. The focus is on Close, with the page behind it out of reach. Left open.
 */
export const Popup: Story = {
  name: 'The pay popup (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Pay for booking' })).toBe(popup)
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).not.toBeNull()
    await expect(payRowsOf(popup)).toEqual(ROWS)
    await expect(saidIn(popup, 'note')).toBe('Your booking is confirmed once it’s paid for.')
    await expect(within(popup).getByRole('checkbox', { name: 'Store Credit' })).not.toBeChecked()
    await expect([button(popup, 'Pay £15'), button(popup, 'Back')].every((press) => box(press).width > 0)).toBe(true)
    await expect(story.quotes).toEqual([{ login: 'story-login', bookingId: 'booking-5', addOns: null, pay: { storeCredit: null, giftCard: null } }])
    await expect(story.presses).toEqual([])
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await risen(popup)
  },
}

/** On a phone: 16 from its sides and 80 down. Left open. */
export const PopupMobile: Story = {
  name: 'The pay popup, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: payWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await expect(round(box(popup).left, box(popup).width)).toEqual([16, 358])
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await noSideways()
  },
}

/** Esc, Close, Back and the shade each close it, with nothing sent, and give the focus back to Pay now. */
export const Closes: Story = {
  name: 'Closing it',
  ...on('desktop'),
  beforeEach: payWorld(),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    const closes: ((popup: HTMLElement) => Promise<unknown>)[] = [
      async () => userEvent.keyboard('{Escape}'),
      async (popup) => userEvent.click(button(popup, 'Close')),
      async (popup) => userEvent.click(button(popup, 'Back')),
      // The shade: a press on the layer round the popup.
      async (popup) => userEvent.click(popup.parentElement as HTMLElement),
    ]
    for (const close of closes) {
      const popup = await opened(canvasElement)
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await gone(popup)
    }
    await expect(noteOf(canvasElement)).toHaveTextContent('Pay by 12:00 on Thursday 12 November to keep this booking.')
    await expect(story.presses).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Paid for

/**
 * Paid on the saved card: one press with the figures shown. The popup slides away, "Booking confirmed" slides in, and the
 * booking read again is an ordinary one: Upcoming, its payment's order, every change offered. Pay now has gone, so the
 * card's heading has the focus.
 */
export const Paid: Story = {
  name: 'Paid on the saved card: the booking after (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ hold: 'finish' }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(busyWordsOf(popup)).toBe('Taking your payment'))
    story.letGo()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking confirmed')
    await expect(story.presses.map((press) => [press.bookingId, press.sent])).toEqual([['booking-5', ON_THE_SAVED_CARD]])
    await expect((story.presses[0]?.key ?? '').length).toBeGreaterThanOrEqual(16)
    await expect(story.finishes).toEqual([CHANGE_PAYMENT.pendingId])
    await waitFor(() => expect(actionsIn(canvasElement).map((press) => press.textContent)).toEqual(['Add to calendar', 'Move Booking', 'Cancel Booking', 'View Order']))
    await expect([canvas.queryByText('Payment needed'), canvas.queryByText('Pay by')]).toEqual([null, null])
    await expect(rowsOf(sectionOf(canvasElement, 'people'))).toEqual([['Your place (Waiver accepted)', '£15']])
    await expect(rowsOf(sectionOf(canvasElement, 'payment'))).toEqual([
      ['Order PAD-10490', '£0'],
      ['Order PAD-10522', '£15'],
      ['Total paid', '£15'],
    ])
    await expect(noteOf(canvasElement)).toHaveTextContent('You can move or cancel until 10:00 on Saturday 14 November, 24 hours before your session. You can add add-ons until 08:00 on Sunday 15 November.')
    await gone(popup)
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
  },
}

/**
 * W92z2 (M-a11y 2): the page is given back before the toast speaks: its words arrive in the page behind the popup,
 * which the open popup holds inert (a screen reader doesn't read what arrives in an inert part). Asked at the very
 * moment the words arrive.
 */
export const PaidToastHeard: Story = {
  name: 'Paid: the page is given back before the toast speaks',
  ...on('desktop'),
  beforeEach: payWorld({ hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(story.finishes).toHaveLength(1))
    const said = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    await expect([said.textContent, heardNow(said)]).toEqual(['', false])
    const arrives = whenWordsArrive(said)
    story.letGo()
    await expect(await arrives).toEqual({ words: 'Booking confirmed', heard: true })
  },
}

/**
 * Store credit and a gift card pay all of it: no card, so the button says what it does, and Stripe is asked to take nothing
 * (only the wallets' buttons are told of the £3 the store credit alone left). While it is on its way a screen reader is told
 * the booking is being confirmed (W92lmn2), not a change to it. There is no order for such a payment (Q36), so the booking's
 * own row says what it was for.
 */
export const PaidWithNoCard: Story = {
  name: 'Paid with store credit and a gift card (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ after: AFTER_SETTLE_NO_CARD, hold: 'press' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(button(popup, 'Pay £3')).not.toHaveAttribute('aria-busy'))
    await userEvent.type(within(popup).getByRole('textbox', { name: 'Gift card code' }), 'PADDOCKPKDS{Enter}')
    await waitFor(() => expect(payRowsOf(popup).slice(2)).toEqual([
      ['Store credit', '−£12'],
      ['Gift card: ••••PKDS', '−£3'],
      ['To pay', '£0'],
    ]))
    await expect(within(popup).getByText('No card is needed. Press Pay for booking to confirm.')).toBeVisible()
    await userEvent.click(button(popup, 'Pay for booking'))
    await waitFor(() => expect(busyWordsOf(popup)).toBe('Confirming your booking'))
    story.letGo()
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking confirmed')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { pay: { storeCredit: '12.00', giftCard: { code: 'PADDOCKPKDS', amount: '3.00' }, payWith: null, confirmed: { amountDue: '15.00', toPay: '0.00' } } },
    ])
    await expect([story.stripe.asked.filter((one) => !one.startsWith('amount ')), story.finishes]).toEqual([[], []])
    await waitFor(() => expect(rowsOf(sectionOf(canvasElement, 'payment'))).toEqual([
      ['Order PAD-10490', '£0'],
      ['Booking paid for (Store credit and gift card)', '£15'],
      ['Total paid', '£15'],
    ]))
    await gone(popup)
  },
}

/** Still being confirmed after 30 seconds: the popup closes, the gold toast says so (WQ249), and the booking, held meanwhile, offers nothing. */
export const StillConfirming: Story = {
  name: 'Its payment is still being confirmed (not drawn)',
  ...on('mobile'),
  beforeEach: payWorld({ finish: [CHANGE_CONFIRMING] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await waitFor(() => expect(noteOf(canvasElement)).toHaveTextContent('A payment for this booking is still being confirmed. You can change your booking once it’s done, usually within 15 minutes.'))
    await expect(actionsIn(canvasElement).map((press) => press.textContent)).toEqual(['Add to calendar', 'View Order'])
    await gone(popup)
    await noSideways()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Not paid

/** Its time to be paid for passes as the popup opens: the Worker's words and Back alone. The page, read again behind it, has no Pay now. Left open. */
export const TooLate: Story = {
  name: 'Refused: its time to be paid for has passed (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ quote: [SETTLE_TOO_LATE], afterRefusal: PAY_BY_PASSED_BOOKING }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(saidIn(popup, 'refused')).toBe(SETTLE_TOO_LATE.message)
    await expect([popup.querySelector('[data-change-pay="summary"]'), popup.querySelector('[data-change-pay="pay-place"]')]).toEqual([null, null])
    await waitFor(() => expect(actionsIn(canvasElement).map((press) => press.textContent)).toEqual(['Add to calendar', 'View Order']))
    await expect(story.presses).toEqual([])
  },
}

/** And closed: the note says whom to ask, and the card's heading has the focus, as Pay now has gone. */
export const TooLateClosed: Story = {
  name: 'Refused as too late, then closed (not drawn)',
  ...on('mobile'),
  beforeEach: payWorld({ quote: [SETTLE_TOO_LATE], afterRefusal: PAY_BY_PASSED_BOOKING }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Pay now' })).toBeNull())
    await userEvent.click(button(popup, 'Back'))
    await gone(popup)
    await expect(noteOf(canvasElement)).toHaveTextContent('The time to pay for this booking online has passed.')
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
  },
}

/** Switched off (`website_flows`, until the lead turns it on): the Worker's words. Left open. */
export const SwitchedOff: Story = {
  name: 'Switched off (not drawn)',
  ...on('mobile'),
  beforeEach: payWorld({ quote: [CHANGES_OFF] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await expect(saidIn(popup, 'refused')).toBe(CHANGES_OFF.message)
  },
}

/** The bank doesn't confirm it: the popup keeps its figures with the Worker's words, and the booking still waits for its payment. */
export const NotPaid: Story = {
  name: 'The bank doesn’t confirm it (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ finish: [CHANGE_NOT_PAID] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(saidIn(popup, 'notice')).toBe(CHANGE_NOT_PAID.message))
    await asked(popup)
    await expect(payRowsOf(popup)).toEqual(ROWS)
    await userEvent.click(button(popup, 'Back'))
    await gone(popup)
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    await expect(noteOf(canvasElement)).toHaveTextContent('Pay by 12:00 on Thursday 12 November to keep this booking.')
  },
}

/** No answer to the press: it may have been paid for, so the same press again goes whole, under the same key, and is never a second payment. */
export const NoAnswer: Story = {
  name: 'No answer, then the same press again (not drawn)',
  ...on('desktop'),
  beforeEach: payWorld({ press: ['lost'] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(saidIn(popup, 'notice')).toBe('We couldn’t confirm that this went through. Please try again.'))
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking confirmed')
    await expect(story.presses).toHaveLength(2)
    await expect(story.presses[1]).toEqual(story.presses[0])
    await expect(story.made.size).toBe(1)
    await gone(popup)
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// From the Dashboard

const itemsOf = (canvasElement: HTMLElement): (string | undefined)[] => [...canvasElement.querySelectorAll<HTMLElement>('[data-attention-card]')].map((card) => card.dataset.attentionCard)
const greetingOf = (canvasElement: HTMLElement): HTMLElement => within(canvasElement).getByRole('heading', { level: 1, name: 'Hey Bob' })

/** The Dashboard's item (first, L-A14) has Pay now, which opens the same popup over the Dashboard. Left open. */
export const DashboardPopup: Story = {
  name: 'From the Dashboard (not drawn)',
  ...on('desktop'),
  ...dashboard(),
  beforeEach: payWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(itemsOf(canvasElement)).toEqual(['payment_needed', 'card_expiring', 'pass_expiring'])
    await expect(canvasElement.querySelector('[data-account="dashboard"]')?.closest('[inert]')).not.toBeNull()
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await expect(payRowsOf(popup)).toEqual(ROWS)
    await expect(story.quotes).toEqual([{ login: 'story-login', bookingId: 'booking-5', addOns: null, pay: { storeCredit: null, giftCard: null } }])
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await risen(popup)
  },
}

/** Paid from the Dashboard: the popup slides away, the toast says so, the item goes and the visit is an ordinary one. The greeting has the focus, as the button that had it has gone. */
export const DashboardPaid: Story = {
  name: 'Paid from the Dashboard (not drawn)',
  ...on('desktop'),
  ...dashboard(),
  beforeEach: payWorld(),
  play: async ({ canvasElement }) => {
    const visit = () => canvasElement.querySelector('[data-dashboard-section="next-visit"]') as HTMLElement
    const popup = await opened(canvasElement)
    await expect(within(visit()).getByText('Payment needed')).toBeInTheDocument()
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Booking confirmed')
    await expect(story.presses.map((press) => [press.bookingId, press.sent])).toEqual([['booking-5', ON_THE_SAVED_CARD]])
    await waitFor(() => expect(itemsOf(canvasElement)).toEqual(['card_expiring', 'pass_expiring']))
    await expect(within(visit()).getByText('In 5 days')).toBeVisible()
    await gone(popup)
    await expect(document.activeElement).toBe(greetingOf(canvasElement))
  },
}

/** On a phone, its payment still being confirmed: the pay step's words in the gold toast (WQ249), never that it is confirmed; the item goes while it is. */
export const DashboardStillConfirming: Story = {
  name: 'From the Dashboard, still being confirmed, on a phone (not drawn)',
  ...on('mobile'),
  ...dashboard(),
  beforeEach: payWorld({ finish: [CHANGE_CONFIRMING] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await waitFor(() => expect(itemsOf(canvasElement)).toEqual(['card_expiring', 'pass_expiring']))
    await gone(popup)
    await noSideways()
  },
}

/** A second booking waiting for its payment, a week later. */
const TWO_TO_PAY: CustomerDashboardOutput = {
  ...BOOKING_TO_PAY,
  attention: BOOKING_TO_PAY.attention.flatMap((item): CustomerDashboardOutput['attention'] => (item.kind === 'payment_needed' ? [item, { ...item, bookingId: 'booking-6', startsAt: '2026-11-22T10:00:00+00:00' }] : [item])),
}

/** Two bookings to pay for: each Pay now opens its own booking's popup, and only that one. */
export const DashboardTwo: Story = {
  name: 'Two bookings to pay for (not drawn)',
  ...on('desktop'),
  ...dashboard(answered(TWO_TO_PAY)),
  beforeEach: payWorld(),
  play: async ({ canvas, canvasElement }) => {
    const [first, second] = await waitFor(() => {
      const presses = canvas.getAllByRole('button', { name: 'Pay now' })
      expect(presses).toHaveLength(2)
      return presses as [HTMLElement, HTMLElement]
    })
    const popups = popupsOf(canvasElement) as [HTMLElement, HTMLElement]
    await expect(popups).toHaveLength(2)
    for (const [press, popup, other, when] of [
      [second, popups[1], popups[0], '10:00 - Sunday 22 November'],
      [first, popups[0], popups[1], '10:00 - Sunday 15 November'],
    ] as const) {
      await userEvent.click(press)
      await risen(popup)
      await asked(popup)
      await expect(payRowsOf(popup)[0]).toEqual(['Contrast Therapy', when])
      await expect(getComputedStyle(other).visibility).toBe('hidden')
      await userEvent.click(button(popup, 'Back'))
      await gone(popup)
      await expect(document.activeElement).toBe(press)
    }
    await expect(story.quotes.map((quote) => quote.bookingId)).toEqual(['booking-6', 'booking-5'])
  },
}

/**
 * Their membership's payment goes through while the popup is open: Pay is refused in the Worker's words, with nothing
 * taken. The Dashboard read again behind it no longer lists the booking, but the popup stays with its words until it is
 * closed; then the greeting has the focus.
 */
export const DashboardConfirmedMeanwhile: Story = {
  name: 'From the Dashboard, confirmed by its membership meanwhile (not drawn)',
  ...on('desktop'),
  ...dashboard(),
  beforeEach: payWorld({ press: [SETTLE_NOTHING_TO_PAY], quote: ['now', SETTLE_NOTHING_TO_PAY], afterRefusal: AFTER_SETTLE }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(saidIn(popup, 'notice')).toBe(SETTLE_NOTHING_TO_PAY.message))
    await waitFor(() => expect(itemsOf(canvasElement)).toEqual(['card_expiring', 'pass_expiring']))
    await asked(popup)
    await expect([popup.isConnected, getComputedStyle(popup).visibility, saidIn(popup, 'notice')]).toEqual([true, 'visible', SETTLE_NOTHING_TO_PAY.message])
    await expect([story.made.size, story.stripe.asked]).toEqual([0, []])
    await userEvent.click(button(popup, 'Back'))
    await gone(popup)
    await expect(document.activeElement).toBe(greetingOf(canvasElement))
  },
}

/**
 * The press gets no answer, and the Dashboard can't be read again either: the popup stays over it with its words and its
 * press's key, so the same press again is answered with what the first one did.
 */
export const DashboardNoAnswer: Story = {
  name: 'From the Dashboard, no answer and no Dashboard (not drawn)',
  ...on('desktop'),
  ...dashboard(),
  beforeEach: payWorld({ press: ['lost'], dashboardFails: true }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(saidIn(popup, 'notice')).toBe('We couldn’t confirm that this went through. Please try again.'))
    await waitFor(() => expect(canvas.getByText('We couldn’t load this just now. Please try again.')).toBeInTheDocument())
    await waitFor(() => expect(button(popup, 'Pay £15')).not.toHaveAttribute('aria-busy'))
    await userEvent.click(button(popup, 'Pay £15'))
    // The page's own words are a status too, so the toast is found by its part.
    await waitFor(() => expect(canvasElement.querySelector('[data-toast="success"]')).toHaveTextContent('Booking confirmed'))
    await expect(story.presses).toHaveLength(2)
    await expect(story.presses[1]).toEqual(story.presses[0])
    await expect(story.made.size).toBe(1)
    await gone(popup)
    await expect(document.activeElement).toBe(greetingOf(canvasElement))
  },
}
