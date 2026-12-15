import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { SAMPLE_ADD_ONS } from '@/components/modules/booking/sample-book'
import { fieldRings, fontOf, heardNow, toastSaid, whenWordsArrive } from '@/components/ui/story-kit'
import { CHECKOUT_COPY } from '@/lib/checkout/words'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking } from './AccountBookingDetail'
import { AccountShell } from './AccountShell'
import { AFTER_GUEST, GUEST_QUOTE_NOTHING, SESSION_FULL } from './sample-booking-changes'
import { SAMPLE_ACCOUNT_PICTURES, UPCOMING_BOOKING } from './sample-bookings'
import { CHANGE_CONFIRMING, CHANGE_PAYMENT } from './sample-change-pay'
import { CHANGE_CLOCK, CHANGE_SEAM, CHANGE_TOKEN, CHANGE_WRITES, changeWorld, READ_BOOKING, story } from './sample-change-worker'
import { FULL_SECTIONS } from './sample-dashboard'

// W92lmn (WQ195, WQ245): Add Guest, from a booking's own page to the booking after. Figma draws its button alone (Booking
// detail 1060:7473, on a phone 1176:15739), so everything here is not drawn: the popup is the pay popup every change
// stands in, with the checkout's own fields for a guest, then the pay step (ChangePayPopup.stories.tsx has its states).
// The story's Worker and Stripe are sample-change-worker.ts's.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES

const meta = {
  title: 'Account/Add guest',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account/bookings/booking-1' } } },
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

const popupOf = (canvasElement: HTMLElement): HTMLElement =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-change-pay="popup"]')].find((popup) => popup.querySelector('h2')?.textContent === 'Add a guest') as HTMLElement
const modalOf = (popup: HTMLElement): HTMLElement => popup.querySelector('[data-change-pay="modal"]') as HTMLElement
const partOf = (popup: HTMLElement, name: string): HTMLElement | null => popup.querySelector(`[data-add-guest="${name}"]`)
const rowsOf = (place: Element): (string | null)[][] => [...place.querySelectorAll('[data-detail-row]')].map((row) => [...row.children].map((words) => words.textContent))
const button = (popup: HTMLElement, name: string): HTMLElement => within(popup).getByRole('button', { name })
const field = (popup: HTMLElement, name: string): HTMLInputElement => within(popup).getByRole('textbox', { name })
const errorsOf = (popup: HTMLElement): (string | null)[] => [...popup.querySelectorAll('[data-field-error], [data-checkbox-error]')].map((error) => error.textContent)
const tickOf = (popup: HTMLElement): HTMLElement => within(popup).getByRole('checkbox', { name: CHECKOUT_COPY.over18Booking })
const payRowsOf = (popup: HTMLElement): (string | null)[][] => rowsOf(popup.querySelector('[data-change-pay="summary"]') as HTMLElement)
const sectionOf = (canvasElement: HTMLElement, key: string): HTMLElement => canvasElement.querySelector(`[data-detail-section="${key}"]`) as HTMLElement

const pressOf = (canvasElement: HTMLElement): Promise<HTMLElement> => within(canvasElement).findByRole('button', { name: 'Add Guest' })

/** Once it has risen: in the middle of a wider window, 80 down on a phone. */
const risen = async (popup: HTMLElement, top: number | 'middle' = 'middle') =>
  waitFor(
    () => {
      const at = top === 'middle' ? Math.max((window.innerHeight - box(popup).height) / 2, 0) : top
      expect([getComputedStyle(popup).visibility, Math.abs(box(popup).top - at) < 1]).toEqual(['visible', true])
    },
    { timeout: 3000 }
  )

/** Presses the page's Add Guest once the booking is read, and gives the popup once it has risen. */
async function opened(canvasElement: HTMLElement, top: number | 'middle' = 'middle'): Promise<HTMLElement> {
  const press = await pressOf(canvasElement)
  await fontIn(press)
  await userEvent.click(press)
  const popup = popupOf(canvasElement)
  await risen(popup, top)
  return popup
}

/** Ann, typed and ticked. */
async function typeAnn(popup: HTMLElement) {
  await userEvent.type(field(popup, 'First name'), 'Ann')
  await userEvent.type(field(popup, 'Last name'), 'Test')
  await userEvent.type(field(popup, 'Email'), 'ann@gmail.com')
  await userEvent.click(tickOf(popup))
}

/** The popup's button pressed, and its pay step once it has its figures. */
async function paying(popup: HTMLElement, name = 'Continue to payment') {
  await userEvent.click(button(popup, name))
  await waitFor(() => expect(popup.querySelector('[data-change-pay="summary"]')).not.toBeNull())
  await waitFor(() => expect(popup.querySelector('[data-change-pay="pay-place"] [aria-busy="true"]')).toBeNull())
}

const gone = async (popup: HTMLElement) => waitFor(() => expect(getComputedStyle(popup).visibility).toBe('hidden'), { timeout: 3000 })

/** A booking read again once it can take nobody more. */
const FULL = { ...UPCOMING_BOOKING, offers: { ...UPCOMING_BOOKING.offers, addGuest: false } }

// ---------------------------------------------------------------------------------------------------------------------
// Who the guest is

/**
 * As it opens: "Add a guest" and Close; the booking and what one more person costs, on Surface/Card; the checkout's
 * fields (First name and Last name side by side, Email with its ⓘ), the tick, Continue to payment and Cancel. 576 wide
 * in the middle of the window, 16 inside, 32 between its parts, as the pay popup is drawn. Left open, for the a11y check.
 */
export const Details: Story = {
  name: 'Who the guest is',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await expect(within(canvasElement).getByRole('dialog', { name: 'Add a guest' })).toBe(popup)
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).not.toBeNull()
    const summary = partOf(popup, 'summary') as HTMLElement
    await waitFor(() =>
      expect(rowsOf(summary)).toEqual([
        ['Contrast Therapy', '08:00 - Thursday 12 November'],
        ['1 guest', '£15'],
      ])
    )
    const modal = modalOf(popup)
    await expect(modal).toHaveAttribute('data-theme', 'dark')
    await expect(round(box(modal).left, box(modal).width)).toEqual([432, 576])
    const [first, last, email] = [field(popup, 'First name'), field(popup, 'Last name'), field(popup, 'Email')]
    await expect([first.value, last.value, email.value]).toEqual(['', '', ''])
    await expect(Math.round(box(first).top)).toBe(Math.round(box(last).top))
    await expect(tickOf(popup)).not.toBeChecked()
    const [goOn, cancel] = [button(popup, 'Continue to payment'), button(popup, 'Cancel')]
    await expect([gap(goOn, cancel), Math.round(box(modal).bottom - box(cancel).bottom), Math.round(box(goOn).width)]).toEqual([32, 16, 544])
    await expect(story.quotes).toEqual([{ login: 'story-login', bookingId: 'booking-1', addOns: null, pay: { storeCredit: null, giftCard: null } }])
    await expect(story.presses).toEqual([])
  },
}

/** On a phone: 16 from its sides and 80 down, the same order; the two names still side by side. Left open. */
export const DetailsMobile: Story = {
  name: 'Who the guest is, on a phone',
  ...on('mobile'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    await expect(round(box(modalOf(popup)).left, box(modalOf(popup)).width, box(button(popup, 'Cancel')).width)).toEqual([16, 358, 326])
    await expect(Math.round(box(field(popup, 'First name')).top)).toBe(Math.round(box(field(popup, 'Last name')).top))
    await noSideways()
  },
}

/** On the narrowest phone (320), with the words each field needs: nothing wider than the popup. Left open. */
export const DetailsNarrow: Story = {
  name: 'Its fields left empty, at 320 wide',
  ...on('w320'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    await userEvent.click(button(popup, 'Continue to payment'))
    await waitFor(() => expect(errorsOf(popup)).toHaveLength(4))
    await expect(modalOf(popup).scrollWidth).toBe(modalOf(popup).clientWidth)
    await noSideways()
  },
}

/**
 * Continue with something missing: each field says what it needs in the checkout's words, the first has the focus, and
 * nothing is gone on to. From then on each goes as soon as it is right. Enter in a field is the same press.
 */
export const EmptyFields: Story = {
  name: 'Its fields left empty',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    await userEvent.click(button(popup, 'Continue to payment'))
    const { own } = CHECKOUT_COPY
    await waitFor(() => expect(errorsOf(popup)).toEqual([own.firstName, own.lastName, own.emailRequired, 'Please confirm everyone else is 18 or over.']))
    await expect(document.activeElement).toBe(field(popup, 'First name'))
    await userEvent.type(field(popup, 'First name'), 'Ann')
    await userEvent.type(field(popup, 'Last name'), 'Test')
    await userEvent.type(field(popup, 'Email'), 'ann@{Enter}')
    await waitFor(() => expect(errorsOf(popup)).toEqual([own.emailInvalid, 'Please confirm everyone else is 18 or over.']))
    await expect(document.activeElement).toBe(field(popup, 'Email'))
    await expect(popup.querySelector('[data-change-pay="pay-place"]')).toBeNull()
    await expect(story.presses).toEqual([])
  },
}

/** The same, left with every field's words: for its picture and the a11y check. */
export const EmptyFieldsWords: Story = {
  name: 'What each field needs',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    await userEvent.click(button(popup, 'Continue to payment'))
    await waitFor(() => expect(errorsOf(popup)).toHaveLength(4))
  },
}

/** Esc, Close, Cancel and the shade each close it and give the focus back to Add Guest; opened again, its fields are empty. */
export const Closes: Story = {
  name: 'Closing it',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const press = await pressOf(canvasElement)
    const closes: ((popup: HTMLElement) => Promise<unknown>)[] = [
      async () => userEvent.keyboard('{Escape}'),
      async (popup) => userEvent.click(button(popup, 'Close')),
      async (popup) => userEvent.click(button(popup, 'Cancel')),
      // The shade: a press on the layer round the popup.
      async (popup) => userEvent.click(popup.parentElement as HTMLElement),
    ]
    for (const close of closes) {
      const popup = await opened(canvasElement)
      await expect(field(popup, 'First name').value).toBe('')
      await userEvent.type(field(popup, 'First name'), 'Ann')
      await close(popup)
      await waitFor(() => expect(document.activeElement).toBe(press))
      await gone(popup)
    }
    await expect(canvasElement.querySelector('[data-booking-detail]')?.closest('[inert]')).toBeNull()
    await expect(story.presses).toEqual([])
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// What a place costs

/** While the Worker is asked what one more person costs: no figure, and the button's ring; pressed, nothing is gone on to. Left as it is. */
export const Checking: Story = {
  name: 'While the price is checked',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1 }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const goOn = button(popup, 'Continue to payment')
    await expect(goOn).toHaveAttribute('aria-busy', 'true')
    await expect(rowsOf(partOf(popup, 'summary') as HTMLElement)).toEqual([['Contrast Therapy', '08:00 - Thursday 12 November'], ['1 guest']])
    await typeAnn(popup)
    await userEvent.click(goOn)
    await userEvent.type(field(popup, 'Email'), '{Enter}')
    await expect(popup.querySelector('[data-change-pay="pay-place"]')).toBeNull()
    await expect(errorsOf(popup)).toEqual([])
  },
}

/**
 * The session filled up meanwhile: the Worker's words in the form's place, before anything is typed, and Close. The page,
 * read again behind it, offers Add Guest no more, so once closed the card's heading has the focus.
 */
export const SessionFull: Story = {
  name: 'Refused: the session is full',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [SESSION_FULL], afterRefusal: FULL }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(partOf(popup, 'refused')).toHaveTextContent(SESSION_FULL.message))
    await expect([partOf(popup, 'form'), partOf(popup, 'summary')]).toEqual([null, null])
    await expect(document.activeElement).toBe(within(popup).getAllByRole('button', { name: 'Close' })[0])
    await waitFor(() => expect(within(sectionOf(canvasElement, 'people')).queryByText('Add Guest')).toBeNull())
    await userEvent.click(within(popup).getAllByRole('button', { name: 'Close' })[1] as HTMLElement)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' })))
    await gone(popup)
    await expect(story.presses).toEqual([])
  },
}

/** The same, left open: for its picture and the a11y check. */
export const SessionFullWords: Story = {
  name: 'The session is full, on a phone',
  ...on('mobile'),
  beforeEach: changeWorld({ quote: [SESSION_FULL], afterRefusal: FULL }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await waitFor(() => expect(partOf(popup, 'refused')).toHaveTextContent(SESSION_FULL.message))
  },
}

/**
 * W92z2 (M-a11y 1): the refusal is read out. The popup's status element is there from its opening, drawn and empty
 * while the price is asked, so a screen reader already knows it when the Worker's words are put into it (made together
 * with its words, as it was, it was often skipped). Empty, it takes no room: the summary is 32 under the title.
 */
export const SessionFullReadOut: Story = {
  name: 'Refused: read out (its status is there before its words)',
  ...on('desktop'),
  beforeEach: changeWorld({ hold: 1, quote: [SESSION_FULL], afterRefusal: FULL }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    const status = within(popup).getByRole('status')
    await expect([status.textContent, heardNow(status), box(status).height]).toEqual(['', true, 0])
    await expect(gap(modalOf(popup).firstElementChild as HTMLElement, partOf(popup, 'summary') as HTMLElement)).toBe(32)
    story.letGo()
    await waitFor(() => expect(status).toHaveTextContent(SESSION_FULL.message))
    // The element that was there, and the popup's only one: the words were put into it.
    await expect([status.getAttribute('data-add-guest'), within(popup).getAllByRole('status')]).toEqual(['refused', [status]])
    await expect(gap(modalOf(popup).firstElementChild as HTMLElement, status)).toBe(32)
  },
}

/** No answer: the words over the button, which asks again and keeps the focus; what was typed stays. */
export const NoPrice: Story = {
  name: 'The price couldn’t be checked',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(partOf(popup, 'fault')).toHaveTextContent('We couldn’t check the price just now. Please try again.'))
    await typeAnn(popup)
    await userEvent.click(button(popup, 'Try again'))
    await waitFor(() => expect(rowsOf(partOf(popup, 'summary') as HTMLElement)[1]).toEqual(['1 guest', '£15']))
    await expect(partOf(popup, 'fault')).toBeNull()
    await expect(document.activeElement).toBe(button(popup, 'Continue to payment'))
    await expect(field(popup, 'First name').value).toBe('Ann')
  },
}

/** The same, left as it is: for its picture and the a11y check. */
export const NoPriceWords: Story = {
  name: 'The price couldn’t be checked, left as it is',
  ...on('desktop'),
  beforeEach: changeWorld({ quote: [{ kind: 'no_answer' }] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(partOf(popup, 'fault')).not.toBeNull())
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Paying, and the booking after

/**
 * The pay step, the guest named on the line their place is paid by; the focus on Close. Back comes back to the fields as
 * typed, and the price is asked again: the session may have filled, or its price changed, while the pay step was open.
 */
export const PayAndBack: Story = {
  name: 'Continue to payment, and Back',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeAnn(popup)
    await paying(popup)
    await expect(payRowsOf(popup)).toEqual([
      ['Contrast Therapy', '08:00 - Thursday 12 November'],
      ['Ann Test', '£15'],
      ['To pay', '£15'],
    ])
    await expect(popup.querySelector('[data-change-pay="note"]')).toHaveTextContent('Your guest’s place is paid as a separate order and shows on your booking. Guests can’t be removed online.')
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    const asked = story.quotes.length
    await userEvent.click(button(popup, 'Back'))
    await waitFor(() => expect(partOf(popup, 'form')).not.toBeNull())
    await waitFor(() => expect(story.quotes).toHaveLength(asked + 1))
    await expect([field(popup, 'First name').value, field(popup, 'Last name').value, field(popup, 'Email').value]).toEqual(['Ann', 'Test', 'ann@gmail.com'])
    await expect(tickOf(popup)).toBeChecked()
    await expect(document.activeElement).toBe(button(popup, 'Close'))
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    await expect(story.presses).toEqual([])
  },
}

/** The pay step, left open: for its picture and the a11y check. */
export const Pay: Story = {
  name: 'The pay step',
  ...on('desktop'),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeAnn(popup)
    await paying(popup)
    await within(popup).findByRole('radio', { name: 'Google Pay' })
    await risen(popup)
  },
}

/**
 * Paid with the saved card: one press with the guest's name, email and tick and the figures shown. The popup slides away,
 * "Guest added to your booking" slides in, and the booking read again has their place, waiting on their waiver, and their
 * order. Add Guest is still there and has the focus.
 */
export const Added: Story = {
  name: 'Paid: the booking after',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_GUEST }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeAnn(popup)
    await paying(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Guest added to your booking')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { name: 'Ann Test', email: 'ann@gmail.com', over18: true, pay: { storeCredit: null, giftCard: null, payWith: 'saved_card', confirmed: { amountDue: '15.00', toPay: '15.00' } } },
    ])
    await expect((story.presses[0]?.key ?? '').length).toBeGreaterThanOrEqual(16)
    await expect(story.finishes).toEqual([CHANGE_PAYMENT.pendingId])
    await waitFor(() => expect(rowsOf(sectionOf(canvasElement, 'people'))).toHaveLength(3))
    await expect(rowsOf(sectionOf(canvasElement, 'people')).at(-1)).toEqual(['Ann Test (Waiting on waiver)', '£15'])
    await expect(rowsOf(sectionOf(canvasElement, 'payment'))).toEqual([
      ['Order PAD-10482 (Visa •••• 1234)', '£18 + 1 session credit'],
      ['Order PAD-10520', '£15'],
      ['Total paid', '£33 + 1 session credit'],
    ])
    await gone(popup)
    await expect(document.activeElement).toBe(await pressOf(canvasElement))
  },
}

/**
 * W92z2 (M-a11y 2): the page is given back before the toast speaks: its words arrive in the page behind the popup,
 * which the open popup holds inert (a screen reader doesn't read what arrives in an inert part). Asked at the very
 * moment the words arrive.
 */
export const AddedToastHeard: Story = {
  name: 'Paid: the page is given back before the toast speaks',
  ...on('desktop'),
  beforeEach: changeWorld({ after: AFTER_GUEST, hold: 'finish' }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeAnn(popup)
    await paying(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(story.finishes).toHaveLength(1))
    const said = canvasElement.querySelector('[data-toast-said="status"]') as HTMLElement
    await expect([said.textContent, heardNow(said)]).toEqual(['', false])
    const arrives = whenWordsArrive(said)
    story.letGo()
    await expect(await arrives).toEqual({ words: 'Guest added to your booking', heard: true })
  },
}

/** A private hire whose price doesn't change for one more person: £0, Continue, then Add guest with no card. */
export const NothingToPay: Story = {
  name: 'Nothing to pay',
  ...on('desktop'),
  beforeEach: changeWorld({ guest: GUEST_QUOTE_NOTHING, after: AFTER_GUEST }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement)
    await waitFor(() => expect(rowsOf(partOf(popup, 'summary') as HTMLElement)[1]).toEqual(['1 guest', '£0']))
    await typeAnn(popup)
    await paying(popup, 'Continue')
    await expect(within(popup).getByText('No card is needed. Press Add guest to confirm.')).toBeVisible()
    await userEvent.click(button(popup, 'Add guest'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Guest added to your booking')
    await expect(story.presses.map((press) => press.sent)).toEqual([
      { name: 'Ann Test', email: 'ann@gmail.com', over18: true, pay: { storeCredit: null, giftCard: null, payWith: null, confirmed: { amountDue: '0.00', toPay: '0.00' } } },
    ])
    await expect([story.stripe.asked, story.finishes]).toEqual([[], []])
    await gone(popup)
  },
}

/**
 * The press got no answer. Back then closes the popup rather than going back to the fields: from there the same guest
 * would be a new press, and could be added twice. The page, read again, shows what happened.
 */
export const NoAnswerThenBack: Story = {
  name: 'No answer, then Back: the page, never the fields',
  ...on('desktop'),
  beforeEach: changeWorld({ press: ['lost'], after: AFTER_GUEST }),
  play: async ({ canvas, canvasElement }) => {
    const popup = await opened(canvasElement)
    await typeAnn(popup)
    await paying(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await waitFor(() => expect(popup.querySelector('[data-change-pay="notice"]')).toHaveTextContent('We couldn’t confirm that this went through. Please try again.'))
    await waitFor(() => expect(button(popup, 'Back')).toBeEnabled())
    await userEvent.click(button(popup, 'Back'))
    await gone(popup)
    await expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Contrast Therapy' }))
    await expect(canvasElement.querySelector('[data-detail-note]')).toHaveTextContent('A payment for this booking is still being confirmed.')
    await expect([story.made.size, story.presses.length]).toEqual([1, 1])
  },
}

/** Still being confirmed after 30 seconds: the popup closes, the gold toast says so (WQ249), and the booking read again offers no change. */
export const StillConfirming: Story = {
  name: 'Its payment is still being confirmed',
  ...on('mobile'),
  beforeEach: changeWorld({ finish: [CHANGE_CONFIRMING] }),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, 80)
    await typeAnn(popup)
    await paying(popup)
    await userEvent.click(button(popup, 'Pay £15'))
    await expect(await toastSaid(canvasElement)).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await expect(canvasElement.querySelector('[data-toast="info"]')).toHaveTextContent(CHANGE_CONFIRMING.message ?? '')
    await waitFor(() => expect(within(canvasElement).queryByRole('button', { name: 'Add Guest' })).toBeNull())
    await gone(popup)
    await noSideways()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2: the W92z audit's M-a11y 6

/**
 * The keyboard's ring on the popup's fields (2px, 2px out) is there and whole: nothing they stand in cuts it off.
 */
const ringsWhole = (device: 'desktop' | 'mobile' | 'w320'): Pick<Story, 'globals' | 'beforeEach' | 'play'> => ({
  ...on(device),
  beforeEach: changeWorld(),
  play: async ({ canvasElement }) => {
    const popup = await opened(canvasElement, device === 'desktop' ? 'middle' : 80)
    await waitFor(() => expect(button(popup, 'Continue to payment')).not.toHaveAttribute('aria-busy'))
    // By keyboard: Tab says so.
    await userEvent.tab()
    await expect(fieldRings(popup)).toEqual(['First name', 'Last name', 'Email'].map((field) => ({ field, ring: 'solid 2px 2px', cutOffBy: [] })))
  },
})

export const RingsWhole: Story = { name: 'The keyboard’s ring on the fields is whole (W92z2)', ...ringsWhole('desktop') }
export const RingsWholeMobile: Story = { name: 'The keyboard’s ring on the fields is whole, on a phone (W92z2)', ...ringsWhole('mobile') }
export const RingsWholeNarrow: Story = { name: 'The keyboard’s ring on the fields is whole, at 320 (W92z2)', ...ringsWhole('w320') }
