import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { misfitsIn, panelInset } from '@/components/modules/booking/fits'
import { SAMPLE_ADD_ONS } from '@/components/modules/booking/sample-book'
import { fontOf, heardNow, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import type { CustomerBookingDetail } from '@/contracts/customer-account'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking } from './AccountBookingDetail'
import { AccountShell } from './AccountShell'
import { ADD_ON_UNAVAILABLE, ADD_ONS_TOO_LATE, AFTER_ADD_ONS, CHANGES_OFF } from './sample-booking-changes'
import { SAMPLE_ACCOUNT_PICTURES, UPCOMING_BOOKING } from './sample-bookings'
import { CHANGE_CONFIRMING, CHANGE_PAYMENT } from './sample-change-pay'
import { CHANGE_CLOCK, CHANGE_SEAM, CHANGE_TOKEN, CHANGE_WRITES, changeWorld, READ_BOOKING, story } from './sample-change-worker'
import { FULL_SECTIONS } from './sample-dashboard'

// W92l: Add add-ons, from a booking's own page to the booking after (Figma 02 Designs - Stage 1, drawn at 1440 only: the
// panel 1399:34483, its pay popup 1399:34496, the booking after 1399:34519, the toast 1180:24451), inside the account's
// layout. On a phone, and every state but those, is not drawn (WQ245): the booking panel's own phone layout, and the pay
// step's stories (ChangePayPopup.stories.tsx). The story's Worker and Stripe are sample-change-worker.ts's.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const PAGE = '/account/bookings/booking-1'

const meta = {
  title: 'Account/Add add-ons',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: PAGE } } },
  args: {
    children: (
      <AccountBooking
        bookingId={UPCOMING_BOOKING.bookingId}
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

const on = (device: 'desktop' | 'mobile' | 'w320' | 'w1279' | 'w1280') => ({ globals: { viewport: { value: device, isRotated: false } } })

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

const panelOf = (canvasElement: HTMLElement): HTMLElement => canvasElement.querySelector('[data-add-ons="panel"]') as HTMLElement
const summaryOf = (panel: HTMLElement): HTMLElement => panel.querySelector('[data-add-ons="summary"]') as HTMLElement
/** The summary's rows, as read: what each is, and its figure. */
const linesOf = (panel: HTMLElement): (string | null)[][] => [...summaryOf(panel).querySelectorAll('dt')].map((label) => [label.textContent, label.nextElementSibling?.textContent ?? null])
const totalOf = (panel: HTMLElement): string | null => linesOf(panel).at(-1)?.[1] ?? null
/** The summary's one button: Continue to payment, Continue or Try again. */
const goOnOf = (panel: HTMLElement): HTMLElement => within(summaryOf(panel)).getByRole('button')
const problemOf = (panel: HTMLElement): string | null => panel.querySelector('[data-add-ons="problem"]')?.textContent ?? null
const addOf = (panel: HTMLElement, name: string): HTMLElement => within(panel).getByRole('button', { name: `Add ${name}` })
const stepperOf = (panel: HTMLElement, name: string): HTMLElement => within(panel).getByRole('group', { name: `${name}: how many` })

const pressOf = (canvasElement: HTMLElement): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: 'Add Add-on' })

/** Presses the page's Add Add-on once the booking is read, and gives the panel once it has risen. */
async function opened(canvasElement: HTMLElement): Promise<HTMLElement> {
  const press = await pressOf(canvasElement)
  await fontIn(press)
  await userEvent.click(press)
  const panel = panelOf(canvasElement)
  await waitFor(() => expect(Math.round(box(panel).top)).toBe(panelInset()), { timeout: 3000 })
  return panel
}

const asked = async (panel: HTMLElement, total: string) => {
  await waitFor(() => expect(totalOf(panel)).toBe(total), { timeout: 3000 })
  await waitFor(() => expect(goOnOf(panel)).not.toHaveAttribute('aria-busy'))
}

/** Figma's choice: a towel and two smoothies, £15. */
async function figmasChoice(panel: HTMLElement) {
  await userEvent.click(addOf(panel, 'One Towel Hire'))
  await userEvent.click(addOf(panel, 'Smoothie High Brown Knoll'))
  await userEvent.click(within(stepperOf(panel, 'Smoothie High Brown Knoll')).getByRole('button', { name: 'One more' }))
  await asked(panel, '£15')
}

/** The pay popup of this change: the one the panel gives way to. */
const payOf = (canvasElement: HTMLElement): HTMLElement =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-change-pay="popup"]')].find((popup) => popup.querySelector('h2')?.textContent === 'Add add-ons') as HTMLElement
const rowsOf = (place: Element): (string | null)[][] => [...place.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((words) => words.textContent))
const payRowsOf = (popup: HTMLElement): (string | null)[][] => rowsOf(popup.querySelector('[data-change-pay="summary"]') as HTMLElement)
const noticeOf = (popup: HTMLElement): string | null => popup.querySelector('[data-change-pay="notice"]')?.textContent ?? null

/** The panel's button pressed, and the pay popup once it has its figures and stands still. */
async function paying(canvasElement: HTMLElement, panel: HTMLElement): Promise<HTMLElement> {
  await userEvent.click(goOnOf(panel))
  const popup = payOf(canvasElement)
  await waitFor(() => expect(popup.querySelector('[data-change-pay="summary"]')).not.toBeNull())
  await waitFor(() => expect(popup.querySelector('[data-change-pay="pay-place"] [aria-busy="true"]')).toBeNull())
  await waitFor(() => expect([getComputedStyle(popup).visibility, popup.getAnimations().length]).toEqual(['visible', 0]), { timeout: 3000 })
  return popup
}

const gone = async (place: HTMLElement) => waitFor(() => expect(getComputedStyle(place).visibility).toBe('hidden'), { timeout: 3000 })
const sectionOf = (canvasElement: HTMLElement, key: string): HTMLElement => canvasElement.querySelector(`[data-detail-section="${key}"]`) as HTMLElement
const noteOf = (canvasElement: HTMLElement): string | null => canvasElement.querySelector('[data-detail-note]')?.textContent ?? null

const WHOLE_NOTE = 'You can move or cancel until 08:00 on Wednesday 11 November, 24 hours before your session. You can add add-ons until 06:00 on Thursday 12 November.'

// ---------------------------------------------------------------------------------------------------------------------
// The panel

/** What Tab stops at inside a place, in the order it reaches them. */
const stopsIn = (place: HTMLElement): HTMLElement[] =>
  [...place.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
    (stop) => getComputedStyle(stop).visibility === 'visible' && stop.getClientRects().length > 0
  )

/**
 * W92z2 (M-a11y 7): Close is the first thing the panel has, as it is the first thing it gives the focus to. It was the
 * last, so the first Tab left the page for the browser, and a screen reader read Close after everything else. It is
 * placed by itself, so it stands where it stood: `at` from the panel's top and right, with nothing over it.
 */
const closeComesFirst =
  (at: [number, number]): NonNullable<Story['play']> =>
  async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    const close = within(panel).getByRole('button', { name: 'Close' })
    await expect(document.activeElement).toBe(close)
    await expect(round(box(close).top - box(panel).top, box(panel).right - box(close).right)).toEqual(at)
    await expect(close.contains(document.elementFromPoint(box(close).left + box(close).width / 2, box(close).top + box(close).height / 2))).toBe(true)
    await expect(stopsIn(panel)[0]).toBe(close)
    // Tab goes on into the panel, and Shift+Tab comes back to Close.
    await userEvent.tab()
    await expect([panel.contains(document.activeElement), document.activeElement === close]).toEqual([true, false])
    await userEvent.tab({ shift: true })
    await expect(document.activeElement).toBe(close)
  }

export const PanelCloseFirst: Story = {
  name: 'Add add-ons: Close is the first stop',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: closeComesFirst([12, 12]),
}

export const PanelCloseFirstMobile: Story = {
  name: 'Add add-ons, on a phone: Close is the first stop',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: closeComesFirst([24, 16]),
}

/**
 * Figma's panel (1399:34483) with its choice: 24 inside the window's every edge (W120, WQ410; Figma's 12) over the shade, "Close" at its top right;
 * "Add ons" over the cards, three to a row and 4 apart; at the right "Your booking" with who is on it ("You Booked", "1
 * Guest Booked"), the add-ons to add, the total, Continue to payment the card's whole width, and the note. Every figure
 * is the Worker's, as WQ123 writes money ("£3", where the frame has "£3.00"). Left open, for the a11y check.
 */
export const Panel: Story = {
  name: 'The panel, a towel and two smoothies chosen',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add add-ons' })).toBe(panel)
    await expect(document.activeElement).toBe(within(panel).getByRole('button', { name: 'Close' }))
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).not.toBeNull()
    await figmasChoice(panel)

    await expect(round(box(panel).left, box(panel).top, window.innerWidth - box(panel).right, window.innerHeight - box(panel).bottom)).toEqual([24, 24, 24, 24])
    await expect(panel).toHaveAttribute('data-theme', 'dark')
    const close = within(panel).getByRole('button', { name: 'Close' })
    await expect(round(box(close).top - box(panel).top, box(panel).right - box(close).right)).toEqual([12, 12])

    // The cards scroll by themselves, and the second row's were pressed: measured from the top.
    const column = panel.querySelector('[data-book="add-ons"]') as HTMLElement
    column.scrollTo(0, 0)
    const heading = within(panel).getByRole('heading', { level: 2, name: 'Add ons' })
    const cards = [...column.querySelectorAll<HTMLElement>('li')]
    await expect(cards).toHaveLength(6)
    const [first, second, third, fourth] = cards as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect(round(box(second).left - box(first).right, box(third).left - box(second).right, box(second).top - box(first).top, box(third).top - box(first).top)).toEqual([4, 4, 0, 0])
    await expect([gap(heading, first), Math.round(box(fourth).left - box(first).left)]).toEqual([12, 0])
    const summary = summaryOf(panel)
    await expect(Math.round(box(summary).top)).toBe(Math.round(box(heading).top))

    await expect(within(summary).getAllByRole('heading', { level: 2 }).map((words) => words.textContent)).toEqual(['Your booking', 'Add-ons to add'])
    for (const words of ['Contrast Therapy', '08:00 - Thursday 12 November', '60 min - Public - Off-Peak']) await expect(within(summary).getByText(words)).toBeVisible()
    // A booking already made: nothing to change its session here.
    await expect(within(summary).queryByRole('button', { name: /change/i })).toBeNull()
    await expect(linesOf(panel)).toEqual([
      ['You', 'Booked'],
      ['1 Guest', 'Booked'],
      ['One Towel Hire × 1', '£3'],
      ['Smoothie High Brown Knoll × 2', '£12'],
      ['Total to pay', '£15'],
    ])
    const [mine, toAdd, total, note] = [...summary.children] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]
    await expect([gap(mine, toAdd), gap(toAdd, total), gap(total, note)]).toEqual([12, 12, 12])
    const goOn = goOnOf(panel)
    await expect(goOn).toHaveTextContent('Continue to payment')
    await expect(round(box(goOn).width, box(total).bottom - box(goOn).bottom)).toEqual([Math.round(box(total).width) - 24, 12])
    await expect(note).toHaveTextContent('You can add add-ons until 06:00 on Thursday 12 November. Add-ons can’t be removed online.')

    // Asked with the login for this booking, and nothing but asked.
    await expect(story.quotes.at(-1)).toEqual({
      login: 'story-login',
      bookingId: 'booking-1',
      addOns: [
        { addOn: 'towel-one', quantity: 1 },
        { addOn: 'smoothie-knoll', quantity: 2 },
      ],
      pay: { storeCredit: null, giftCard: null },
    })
    await expect(story.presses).toEqual([])
    await noSideways()
  },
}

/** As it opens: nothing chosen, so nothing to add, £0 and nothing to go on to; the Worker isn't asked. Left open. */
export const NothingChosen: Story = {
  name: 'The panel as it opens (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await expect(within(summaryOf(panel)).queryByRole('heading', { name: 'Add-ons to add' })).toBeNull()
    await expect(linesOf(panel)).toEqual([
      ['You', 'Booked'],
      ['1 Guest', 'Booked'],
      ['Total to pay', '£0'],
    ])
    await expect(goOnOf(panel)).toBeDisabled()
    await expect(goOnOf(panel)).toHaveTextContent('Continue to payment')
    await expect(story.quotes).toEqual([])
  },
}

/** The same on a phone: what is seen first, the cards from the top. Left open. */
export const NothingChosenMobile: Story = {
  name: 'The panel as it opens, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await expect(within(panel).getByRole('heading', { level: 2, name: 'Add ons' })).toBeVisible()
    await expect(totalOf(panel)).toBe('£0')
    await noSideways()
  },
}

/**
 * W120 (WQ410): the panel is as far inside the window's edges as the booking panel, turning at the same width: 12px at
 * 1279, 24px at 1280, with nothing overlapping or cut off at either; shut, it is wholly below the window.
 */
const insetAt =
  (inset: number): NonNullable<Story['play']> =>
  async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    await expect(round(box(panel).left, box(panel).top, window.innerWidth - box(panel).right, window.innerHeight - box(panel).bottom)).toEqual([inset, inset, inset, inset])
    await expect(misfitsIn(panel)).toEqual([])
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(panel).not.toBeVisible(), { timeout: 3000 })
    await expect(Math.round(box(panel).top)).toBe(window.innerHeight)
  }

export const PanelAt1279: Story = {
  name: 'The panel at 1279, 12px inside the window',
  ...on('w1279'),
  beforeEach: changeWorld(),
  play: insetAt(12),
}

export const PanelAt1280: Story = {
  name: 'The panel at 1280, 24px inside the window',
  ...on('w1280'),
  beforeEach: changeWorld(),
  play: insetAt(24),
}

/** On a phone, the booking panel's own phone layout: the cards, then "Your booking" under them, in one column that scrolls. Left open. */
export const PanelMobile: Story = {
  name: 'The panel, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    await expect(round(box(panel).left, box(panel).top, window.innerWidth - box(panel).right, window.innerHeight - box(panel).bottom)).toEqual([12, 12, 12, 12])
    const cards = [...panel.querySelectorAll<HTMLElement>('[data-book="add-ons"] li')]
    const [first, second, third] = cards as [HTMLElement, HTMLElement, HTMLElement]
    await expect(round(box(second).left - box(first).right, box(third).top - box(first).top)).toEqual([4, 0])
    await expect(gap(panel.querySelector('[data-book="add-ons"]') as HTMLElement, summaryOf(panel))).toBe(32)
    const choice = panel.querySelector('[data-add-ons="choice"]') as HTMLElement
    await expect(choice.scrollWidth).toBe(choice.clientWidth)
    choice.scrollTo(0, choice.scrollHeight)
    // The note, its last part, can be brought into view, 32 above the panel's end.
    await waitFor(() => expect(Math.round(box(panel).bottom - box(summaryOf(panel)).bottom)).toBe(32))
    await noSideways()
  },
}

/** On the narrowest phone (320): the cards wrap to as many as fit; nothing is wider than the panel. Left open. */
export const PanelNarrow: Story = {
  name: 'The panel, at 320 wide (not drawn)',
  ...on('w320'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const choice = panel.querySelector('[data-add-ons="choice"]') as HTMLElement
    await expect(choice.scrollWidth).toBe(choice.clientWidth)
    for (const card of panel.querySelectorAll('[data-book="add-ons"] li')) await expect(card.scrollWidth).toBe(card.clientWidth)
    await noSideways()
  },
}

/**
 * Esc, Close and the shade each close it and give the focus back to Add Add-on, with nothing sent. Opened again, nothing
 * is chosen: the choice goes with the opening it was made in.
 */
export const Closes: Story = {
  name: 'Closing the panel',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    const closes: ((panel: HTMLElement) => Promise<unknown>)[] = [
      async () => userEvent.keyboard('{Escape}'),
      async (panel) => userEvent.click(within(panel).getByRole('button', { name: 'Close' })),
      // The shade: a press on the layer round the panel.
      async (panel) => userEvent.click(panel.parentElement as HTMLElement),
    ]
    for (const close of closes) {
      const panel = await opened(canvasElement)
      await expect(totalOf(panel)).toBe('£0')
      await userEvent.click(addOf(panel, 'One Towel Hire'))
      await asked(panel, '£3')
      await close(panel)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await gone(panel)
    }
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).toBeNull()
    await expect(story.presses).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// The figures

/**
 * While the Worker is asked: the button shows its ring and can't be gone on with, so what is paid for is always what was
 * shown. The stepper's presses are asked about once, when they have stopped; the figures before them stand meanwhile.
 */
export const Checking: Story = {
  name: 'While the price is checked (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    const goOn = goOnOf(panel)
    await waitFor(() => expect(goOn).toHaveAttribute('aria-busy', 'true'))
    await expect([...panel.querySelectorAll('[data-busy-note]')].map((busy) => busy.textContent)).toEqual(['Checking the price'])
    await userEvent.click(goOn)
    await expect([getComputedStyle(panel).visibility, getComputedStyle(payOf(canvasElement)).visibility]).toEqual(['visible', 'hidden'])
    await expect(totalOf(panel)).toBe('£0')
    story.letGo()
    await asked(panel, '£3')

    await userEvent.click(addOf(panel, 'Smoothie High Brown Knoll'))
    await asked(panel, '£9')
    const before = story.quotes.length
    const stepper = within(stepperOf(panel, 'Smoothie High Brown Knoll'))
    for (const name of ['One more', 'One fewer', 'One more']) await userEvent.click(stepper.getByRole('button', { name }))
    await expect([totalOf(panel), goOn.getAttribute('aria-busy')]).toEqual(['£9', 'true'])
    await asked(panel, '£15')
    await expect(story.quotes.length).toBe(before + 1)
  },
}

/** An older choice's price, answered late, never takes the place of the newer one's: what is shown is what was chosen. */
export const LatePrice: Story = {
  name: 'An older price, answered late',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(story.quotes).toHaveLength(1))
    await userEvent.click(addOf(panel, 'Smoothie High Brown Knoll'))
    await asked(panel, '£9')
    story.letGo()
    // Long enough for the towel's own £3 to have been drawn.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await expect([totalOf(panel), goOnOf(panel).getAttribute('aria-busy')]).toEqual(['£9', null])
    await expect(story.quotes).toHaveLength(2)
  },
}

/** A change takes 20 of one add-on at the most (contracts/booking-changes.ts): its stepper stops there. */
export const MostOfOne: Story = {
  name: 'Twenty of one add-on is the most',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    const more = within(stepperOf(panel, 'One Towel Hire')).getByRole('button', { name: 'One more' })
    for (let press = 0; press < 22; press += 1) await userEvent.click(more)
    await asked(panel, '£60')
    await expect(more).toHaveAttribute('aria-disabled', 'true')
    await expect(story.quotes.at(-1)?.addOns).toEqual([{ addOn: 'towel-one', quantity: 20 }])
  },
}

/** A Herd member: their towel is on an add-on credit and their smoothies at the member's price; the cards show everyone's. Left open. */
export const MembersPrices: Story = {
  name: 'An add-on credit and a member’s price (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ member: true }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(goOnOf(panel)).toHaveTextContent(/^Continue$/))
    await userEvent.click(addOf(panel, 'Smoothie High Brown Knoll'))
    await userEvent.click(within(stepperOf(panel, 'Smoothie High Brown Knoll')).getByRole('button', { name: 'One more' }))
    await asked(panel, '£10')
    await expect(linesOf(panel).slice(2)).toEqual([
      ['One Towel Hire × 1', '1 add-on credit'],
      ['Smoothie High Brown Knoll × 2', '£10'],
      ['Total to pay', '£10'],
    ])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// When it can't be bought (not drawn): the Worker's words under the button

/**
 * Less than 2 hours to go by the time something is chosen: the Worker's words, nothing to go on to. The page, read again
 * behind it, offers Add Add-on no more; closed, the card's heading takes the focus, as the button it came from has gone.
 */
export const TooLate: Story = {
  name: 'Refused: less than 2 hours to go (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [ADD_ONS_TOO_LATE], afterRefusal: { ...UPCOMING_BOOKING, offers: { pay: false, move: false, cancel: false, addOns: false, addGuest: false } } }),
  play: async ({ canvas, canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(problemOf(panel)).toBe(ADD_ONS_TOO_LATE.message))
    await expect(goOnOf(panel)).toBeDisabled()
    await waitFor(() => expect(canvasElement.querySelector('[data-detail-section="addons"] button')).toBeNull())
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })))
    await gone(panel)
    await expect(story.presses).toEqual([])
  },
}

/** The same, left open: for its picture and the a11y check. */
export const Unavailable: Story = {
  name: 'Refused: an add-on no longer on sale (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [ADD_ON_UNAVAILABLE] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(problemOf(panel)).toBe(ADD_ON_UNAVAILABLE.message))
    await expect(goOnOf(panel)).toBeDisabled()
  },
}

/** Another choice asks again, and the words go. */
export const ChosenAgain: Story = {
  name: 'Refused, then another choice',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [ADD_ON_UNAVAILABLE] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(problemOf(panel)).toBe(ADD_ON_UNAVAILABLE.message))
    await userEvent.click(within(stepperOf(panel, 'One Towel Hire')).getByRole('button', { name: 'One fewer' }))
    await waitFor(() => expect(problemOf(panel)).toBeNull())
    await userEvent.click(addOf(panel, 'Smoothie High Brown Knoll'))
    await asked(panel, '£6')
    await expect(goOnOf(panel)).toBeEnabled()
  },
}

/** Switched off (`website_flows`, until the lead turns it on): the Worker's words. */
export const SwitchedOff: Story = {
  name: 'Refused: switched off (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld({ quote: [CHANGES_OFF] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(problemOf(panel)).toBe(CHANGES_OFF.message))
    const choice = panel.querySelector('[data-add-ons="choice"]') as HTMLElement
    choice.scrollTo(0, choice.scrollHeight)
  },
}

/** No answer: the words, and the same button asks again (it keeps the focus). */
export const NoPrice: Story = {
  name: 'The price couldn’t be checked (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(problemOf(panel)).toBe('We couldn’t check the price just now. Please try again.'))
    const again = goOnOf(panel)
    await expect(again).toHaveTextContent('Try again')
    await userEvent.click(again)
    await asked(panel, '£3')
    await expect(problemOf(panel)).toBeNull()
    await expect(document.activeElement).toBe(goOnOf(panel))
    await expect(goOnOf(panel)).toHaveTextContent('Continue to payment')
  },
}

/** The same, left as it is: for its picture and the a11y check. */
export const NoPriceWords: Story = {
  name: 'The price couldn’t be checked, left as it is (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(goOnOf(panel)).toHaveTextContent('Try again'))
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Paying, and the booking after

/**
 * Continue to payment (1399:34496): the panel slides away and the pay popup rises over the page, "Add add-ons", with the
 * session, the same lines and the total. Back goes to the panel with the choice as it was left, and its price asked again.
 */
export const PayAndBack: Story = {
  name: 'Continue to payment, and Back',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await gone(panel)
    await expect(within(popup).getByRole('heading', { level: 2, name: 'Add add-ons' })).toBeVisible()
    await expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Close' }))
    await expect(payRowsOf(popup)).toEqual([
      ['Contrast Therapy', '08:00 - Thursday 12 November'],
      ['One Towel Hire × 1', '£3'],
      ['Smoothie High Brown Knoll × 2', '£12'],
      ['To pay', '£15'],
    ])
    await expect(popup.querySelector('[data-change-pay="note"]')).toHaveTextContent('Add-ons are paid as a separate order and show on your booking. They can’t be removed online.')
    await expect(within(popup).getByRole('button', { name: 'Pay £15' })).toBeVisible()

    const before = story.quotes.length
    await userEvent.click(within(popup).getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(Math.round(box(panel).top)).toBe(panelInset()), { timeout: 3000 })
    await gone(popup)
    await asked(panel, '£15')
    await expect(linesOf(panel).slice(2, 4)).toEqual([
      ['One Towel Hire × 1', '£3'],
      ['Smoothie High Brown Knoll × 2', '£12'],
    ])
    await expect(story.quotes.length).toBe(before + 1)
    await expect(document.activeElement).toBe(within(panel).getByRole('button', { name: 'Close' }))
    await expect(story.presses).toEqual([])
  },
}

/** The pay popup over the booking's page, left open: its picture beside Figma's 1399:34496. */
export const Pay: Story = {
  name: 'The pay popup',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await gone(panel)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await waitFor(() => expect(Math.abs(box(popup).top - (window.innerHeight - box(popup).height) / 2)).toBeLessThan(1))
  },
}

/**
 * Paid with the saved card: one press, with the add-ons, the credits and the figures shown; the payment confirmed and its
 * end asked of the Worker. The popup slides away, "Add-ons added to your booking" slides in, and the booking read again
 * has the new add-ons as rows of their own and their order beside the booking's, with the total (1399:34519). Add Add-on
 * is still there, and has the focus.
 */
export const Paid: Story = {
  name: 'Paid: the booking after',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £15' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Add-ons added to your booking')
    await expect(story.presses).toHaveLength(1)
    await expect(story.presses[0]).toMatchObject({
      bookingId: 'booking-1',
      sent: {
        addOns: [
          { addOn: 'towel-one', quantity: 1 },
          { addOn: 'smoothie-knoll', quantity: 2 },
        ],
        credits: 0,
        pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } },
      },
    })
    await expect((story.presses[0]?.key ?? '').length).toBeGreaterThanOrEqual(16)
    await expect(story.stripe.asked).toContain('saved card payment')
    await expect(story.finishes).toEqual([CHANGE_PAYMENT.pendingId])

    await waitFor(() => expect(rowsOf(sectionOf(canvasElement, 'addons'))).toHaveLength(3))
    await expect(rowsOf(sectionOf(canvasElement, 'addons'))).toEqual([
      ['One Towel Hire × 1 (Ready on arrival)', '£3'],
      ['One Towel Hire × 1 (Ready on arrival)', '£3'],
      ['Smoothie High Brown Knoll × 2 (Ready on arrival)', '£12'],
    ])
    await expect(rowsOf(sectionOf(canvasElement, 'payment'))).toEqual([
      ['Order PAD-10482 (Visa •••• 1234)', '£18 + 1 session credit'],
      ['Order PAD-10519 - Add-ons', '£15'],
      ['Total paid', '£33 + 1 session credit'],
    ])
    await expect(noteOf(canvasElement)).toBe(WHOLE_NOTE)
    await gone(popup)
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    await waitFor(() => expect(round(box(toast).left, box(toast).width, box(toast).top)).toEqual([1440 - 12 - 405, 405, 12]), { timeout: 3000 })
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
  beforeEach: changeWorld({ hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £15' }))
    await waitFor(() => expect(story.finishes).toHaveLength(1))
    const said = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    await expect([said.textContent, heardNow(said)]).toEqual(['', false])
    const arrives = whenWordsArrive(said)
    story.letGo()
    await expect(await arrives).toEqual({ words: 'Add-ons added to your booking', heard: true })
  },
}

/** The same, on a phone: the toast 12 in from the top and each side; the buttons under their sections, as wide as their words. */
export const PaidMobile: Story = {
  name: 'Paid: the booking after, on a phone (not drawn)',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £15' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Add-ons added to your booking')
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    await waitFor(() => expect(round(box(toast).left, box(toast).width, box(toast).top)).toEqual([12, 390 - 24, 12]), { timeout: 3000 })
    await waitFor(() => expect(rowsOf(sectionOf(canvasElement, 'payment'))).toHaveLength(3))
    await gone(popup)
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    const press = await pressOf(canvasElement)
    await expect(Math.round(box(press).left - box(card).left)).toBe(16)
    await expect(box(press).width).toBeLessThan(box(card).width - 32)
    await noSideways()
  },
}

/** Store credit ticked in the pay popup (WQ240): £12 of it, £3 on the card; the press sends what the Worker quoted for it. */
export const WithStoreCredit: Story = {
  name: 'Paid with store credit and the saved card',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(within(popup).getByRole('button', { name: 'Pay £3' })).not.toHaveAttribute('aria-busy'))
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £3' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Add-ons added to your booking')
    await expect(story.presses).toHaveLength(1)
    await expect(story.presses[0]?.sent).toMatchObject({ credits: 0, pay: { storeCredit: '12.00', giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '3.00' } } })
  },
}

/** UPCOMING_BOOKING once a towel was added on an add-on credit: its own order, which took no money. */
const AFTER_CREDIT: CustomerBookingDetail = {
  ...UPCOMING_BOOKING,
  addons: [...UPCOMING_BOOKING.addons, { name: 'One Towel Hire', sanityAddonId: 'towel-one', quantity: 1, price: '0.00', credit: true, ready: true }],
  payments: [...UPCOMING_BOOKING.payments, { orderId: 'order-10', orderNumber: 'PAD-10519', change: null, amount: '0.00', paidWith: [], card: null, sessionCredits: 0, addOnCredits: 1, addOnsOnly: true }],
  paidInAll: { amount: '18.00', sessionCredits: 1, addOnCredits: 1 },
}

/**
 * Nothing to pay (an add-on credit covers it): Continue, then the pay popup says no card is needed and its button is Add
 * add-ons. The press sends the one credit the quote used, so a credit spent meanwhile is refused rather than charged for.
 */
export const OnACredit: Story = {
  name: 'An add-on credit: nothing to pay (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ member: true, after: AFTER_CREDIT }),
  play: async ({ canvasElement }) => {
    const panel = await opened(canvasElement)
    await userEvent.click(addOf(panel, 'One Towel Hire'))
    await waitFor(() => expect(linesOf(panel).slice(2)).toEqual([['One Towel Hire × 1', '1 add-on credit'], ['Total to pay', '£0']]))
    await expect(goOnOf(panel)).toHaveTextContent(/^Continue$/)
    const popup = await paying(canvasElement, panel)
    await expect(payRowsOf(popup)).toEqual([
      ['Contrast Therapy', '08:00 - Thursday 12 November'],
      ['One Towel Hire × 1', '1 add-on credit'],
      ['To pay', '£0'],
    ])
    await expect(within(popup).getByText('No card is needed. Press Add add-ons to confirm.')).toBeVisible()
    await expect(within(popup).queryByRole('radio')).toBeNull()
    await userEvent.click(within(popup).getByRole('button', { name: 'Add add-ons' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Add-ons added to your booking')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { addOns: [{ addOn: 'towel-one', quantity: 1 }], credits: 1, pay: { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } } },
    ])
    await expect([story.stripe.asked, story.finishes]).toEqual([[], []])
    await waitFor(() => expect(rowsOf(sectionOf(canvasElement, 'addons')).at(-1)).toEqual(['One Towel Hire × 1 (Ready on arrival)', '1 add-on credit']))
    await expect(rowsOf(sectionOf(canvasElement, 'payment')).slice(1)).toEqual([
      ['Order PAD-10519 - Add-ons', '1 add-on credit'],
      ['Total paid', '£18 + 1 session credit + 1 add-on credit'],
    ])
    await gone(popup)
  },
}

/**
 * The payment is still being confirmed after 30 seconds: the popup closes and the Worker's words are in the toast, in gold
 * with the ⓘ rather than the tick (W92lmn2, WQ249). Read again, the booking offers nothing (the W92k review's item 4): no
 * Move, Cancel, Add Guest or Add Add-on, nor the waiver email (W92lmn2), and the note says why. The button that opened it
 * has gone, so the card's heading has the focus. Left as it is.
 */
export const StillConfirming: Story = {
  name: 'Its payment is still being confirmed (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ finish: [CHANGE_CONFIRMING] }),
  play: async ({ canvas, canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £15' }))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await waitFor(() => expect(noteOf(canvasElement)).toBe('A payment for this booking is still being confirmed. You can change your booking once it’s done, usually within 15 minutes.'))
    await gone(popup)
    const card = canvasElement.querySelector('[data-booking-detail]') as HTMLElement
    await expect(within(card).getAllByRole('button').map((press) => press.textContent)).toEqual(['Add to calendar'])
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    await expect(story.presses).toHaveLength(1)
  },
}

/**
 * The press got no answer. Back then closes the popup rather than going to the panel: from there the same add-ons would
 * be a new press, and could be bought twice. The page, read again, shows what happened (here their payment is still open).
 */
export const NoAnswerThenBack: Story = {
  name: 'No answer, then Back: the page, never the panel',
  ...on('desktop'),
  beforeEach: changeWorld({ press: ['lost'] }),
  play: async ({ canvas, canvasElement }) => {
    const panel = await opened(canvasElement)
    await figmasChoice(panel)
    const popup = await paying(canvasElement, panel)
    await gone(panel)
    await userEvent.click(within(popup).getByRole('button', { name: 'Pay £15' }))
    await waitFor(() => expect(noticeOf(popup)).toBe('We couldn’t confirm that this went through. Please try again.'))
    await waitFor(() => expect(within(popup).getByRole('button', { name: 'Back' })).toBeEnabled())
    await userEvent.click(within(popup).getByRole('button', { name: 'Back' }))
    await gone(popup)
    await expect(getComputedStyle(panel).visibility).toBe('hidden')
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).toBeNull()
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    await expect(noteOf(canvasElement)).toContain('A payment for this booking is still being confirmed.')
    await expect(story.made.size).toBe(1)
  },
}

/** The booking after, as it is read on its own (1399:34519). */
export const After: Story = {
  name: 'The booking with its add-ons added',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: AFTER_ADD_ONS }),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    await fontIn(press)
    const section = sectionOf(canvasElement, 'addons')
    const rows = [...section.querySelectorAll('[data-detail-row]')] as HTMLElement[]
    await expect([rows.length, gap(rows.at(-1) as HTMLElement, press)]).toEqual([3, 16])
    await expect(rowsOf(sectionOf(canvasElement, 'payment')).map(([label]) => label)).toEqual(['Order PAD-10482 (Visa •••• 1234)', 'Order PAD-10519 - Add-ons', 'Total paid'])
  },
}

/** Not drawn: a booking with no add-ons yet. Its section is its title and the button, 16 under it. */
export const NoneYet: Story = {
  name: 'A booking with no add-ons yet (not drawn)',
  ...on('desktop'),
  beforeEach: changeWorld({ booking: { ...UPCOMING_BOOKING, addons: [] } }),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    await fontIn(press)
    const section = sectionOf(canvasElement, 'addons')
    await expect(section.querySelector('ul')).toBeNull()
    await expect(gap(within(section).getByRole('heading', { level: 2, name: 'Add-ons' }), press)).toBe(16)
  },
}
