import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDetailsOutput } from '@/contracts/checkout'
import type { CustomerPreferences } from '@/contracts/customer-account'
import type { AccountRead } from '@/lib/account/api'
import { bookingAddress } from '@/lib/account/bookings'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountBooking, AccountEventBooking } from './AccountBookingDetail'
import { AccountDashboard } from './AccountDashboard'
import { AccountDetails } from './AccountDetails'
import { AccountBookings, AccountEvents } from './AccountLists'
import { AccountMembership } from './AccountMembership'
import { AccountPasses, AccountStoreCredit } from './AccountMoney'
import { AccountOrder, AccountOrders } from './AccountOrders'
import { AccountPreferences } from './AccountPreferences'
import { AccountShell } from './AccountShell'
import { answered, SAMPLE_ACCOUNT_PICTURES, SAMPLE_BOOKINGS, SAMPLE_EVENT_BOOKINGS, UPCOMING_BOOKING, UPCOMING_EVENT } from './sample-bookings'
import { FULL_DASHBOARD, FULL_SECTIONS } from './sample-dashboard'
import { NO_PAYMENTS } from './sample-membership-payments'
import { ONE_ACTIVE } from './sample-memberships'
import { SAMPLE_ORDERS, SAMPLE_PASSES, SAMPLE_STORE_CREDIT, WEBSITE_ORDER } from './sample-orders'

// W92e4 (the W92e3 report's noticed 5; Wayne, 6 Dec: every account page checked). An account page arrives with its
// heading focused (PageTransition's arrival, for a screen reader: components/frame/PageTransition.tsx), most often while
// it is still being read. Once it is read the focus is still on the page's heading:
// - the Dashboard, Bookings, Events, Orders, Session passes, Store credit, Membership and Preferences have one heading
//   throughout, which keeps it;
// - a booking's and an event booking's page (its card's heading), an order's (its PageIntro's) and Personal info (its
//   form's) show another heading once read, which takes it (HeadingKeepsFocus, account-parts.tsx); focus the customer
//   has moved elsewhere meanwhile is never pulled back to it.
// The arrival is done here as PageTransition does it (the first heading in #main, focused by script); the read answers
// when the story says. The Worker's answers are the other stories' samples.

const ACCOUNT: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: FULL_SECTIONS } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
}

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
const NO_INTRO = async () => ({ intro: null })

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
const PREFERENCES: CustomerPreferences = { emailNews: true, textMessages: false, birthdayTreat: true, bookingReminders: true }

/** A read the story answers when it says: the page is being read until then. `give` waits for the page to have asked. */
function readLater<Answer>(answer: Answer) {
  let asked: () => void = () => {}
  const askedYet = new Promise<void>((resolve) => {
    asked = resolve
  })
  let give: () => void = () => {}
  return {
    ask: () =>
      new Promise<AccountRead<Answer>>((resolve) => {
        give = () => resolve({ kind: 'answer', answer })
        asked()
      }),
    give: async () => {
      await askedYet
      give()
    },
  }
}

const meta = {
  title: 'Account/Focus on arrival',
  component: AccountShell,
  parameters: { layout: 'fullscreen', padded: false },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: { children: null },
  render: (args) => (
    <AccountContext value={ACCOUNT}>
      <main id="main" className="flex min-h-dvh flex-col">
        <AccountShell {...args} />
      </main>
    </AccountContext>
  ),
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

const mainOf = (canvasElement: HTMLElement) => canvasElement.querySelector('#main') as HTMLElement
/** The page's heading, as the arrival finds it: the first in #main. */
const headingOf = (canvasElement: HTMLElement) => mainOf(canvasElement).querySelector('h1') as HTMLElement | null
const reading = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-account-read="loading"]') !== null

/** As PageTransition's arrival: the page's heading focused, by script only (never in the Tab order), with no ring. */
function arrive(canvasElement: HTMLElement): HTMLElement {
  const heading = headingOf(canvasElement) as HTMLElement
  heading.tabIndex = -1
  heading.style.outline = 'none'
  heading.focus({ preventScroll: true })
  return heading
}

/**
 * The page at `path`, arriving while it is read. Once read, its heading has the focus: the same one (`swaps` false), or
 * the one it shows once read (`swaps` true), named `named`.
 */
const arrives = (path: string, page: ReactNode, give: () => Promise<void>, swaps: boolean, named: string | RegExp): Story => ({
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: path } } },
  args: { children: page },
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() => expect(reading(canvasElement)).toBe(true))
    const whileRead = arrive(canvasElement)
    await expect(whileRead).toHaveFocus()
    await give()
    await waitFor(() => expect(reading(canvasElement)).toBe(false))
    const heading = canvas.getByRole('heading', { level: 1, name: named })
    await expect([heading === headingOf(canvasElement), heading === whileRead]).toEqual([true, !swaps])
    await waitFor(() => expect(heading).toHaveFocus())
  },
})

/** The same page with the focus moved on (to the menu's first link) before it is read: it stays there. */
const leftAlone = (path: string, page: ReactNode, give: () => Promise<void>): Story => ({
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: path } } },
  args: { children: page },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(reading(canvasElement)).toBe(true))
    arrive(canvasElement)
    const link = within(canvasElement.querySelector('[data-account="nav"]') as HTMLElement).getAllByRole('link')[0] as HTMLElement
    link.focus()
    await give()
    await waitFor(() => expect(reading(canvasElement)).toBe(false))
    await expect(link).toHaveFocus()
  },
})

// --- One heading throughout: it keeps the focus.

const dashboard = readLater(FULL_DASHBOARD)
export const Dashboard: Story = {
  name: 'Dashboard: one heading throughout, which keeps the focus',
  ...arrives('/account', <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={dashboard.ask} />, dashboard.give, false, 'Hey Bob'),
}

const bookings = readLater(SAMPLE_BOOKINGS)
export const Bookings: Story = {
  name: 'Bookings: one heading throughout',
  ...arrives('/account/bookings', <AccountBookings askPictures={PICTURES} token={TOKEN} ask={bookings.ask} />, bookings.give, false, 'Bookings'),
}

const events = readLater(SAMPLE_EVENT_BOOKINGS)
export const Events: Story = {
  name: 'Events: one heading throughout',
  ...arrives('/account/events', <AccountEvents askPictures={PICTURES} token={TOKEN} listAddress={null} ask={events.ask} />, events.give, false, 'Events'),
}

const orders = readLater(SAMPLE_ORDERS)
export const Orders: Story = {
  name: 'Orders: one heading throughout (its count added once read)',
  ...arrives('/account/orders', <AccountOrders token={TOKEN} ask={orders.ask} />, orders.give, false, /^Orders \(\d+\)$/),
}

const passes = readLater(SAMPLE_PASSES)
export const Passes: Story = {
  name: 'Session passes: one heading throughout',
  ...arrives('/account/passes', <AccountPasses token={TOKEN} buyAddress={null} ask={passes.ask} />, passes.give, false, 'Session passes'),
}

const storeCredit = readLater(SAMPLE_STORE_CREDIT)
export const StoreCredit: Story = {
  name: 'Store credit: one heading throughout',
  ...arrives('/account/store-credit', <AccountStoreCredit token={TOKEN} ask={storeCredit.ask} />, storeCredit.give, false, 'Store credit'),
}

const membership = readLater(ONE_ACTIVE)
export const Membership: Story = {
  name: 'Membership: one heading throughout',
  ...arrives('/account/membership', <AccountMembership token={TOKEN} rejoinAddress={null} ask={membership.ask} askPayments={answered(NO_PAYMENTS)} />, membership.give, false, 'Your membership'),
}

const preferences = readLater(PREFERENCES)
export const Preferences: Story = {
  name: 'Preferences: one heading throughout (for a screen reader)',
  ...arrives('/account/preferences', <AccountPreferences token={TOKEN} ask={preferences.ask} />, preferences.give, false, 'Preferences'),
}

// --- Another heading once read: it takes the focus.

const booking = readLater(UPCOMING_BOOKING)
export const Booking: Story = {
  name: "A booking: its card's heading takes the focus",
  ...arrives(bookingAddress(UPCOMING_BOOKING.bookingId), <AccountBooking bookingId={UPCOMING_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={booking.ask} />, booking.give, true, /./),
}

const eventBooking = readLater(UPCOMING_EVENT)
export const EventBooking: Story = {
  name: "An event booking: its card's heading takes the focus",
  ...arrives(
    `/account/events/${UPCOMING_EVENT.eventBookingId}`,
    <AccountEventBooking eventBookingId={UPCOMING_EVENT.eventBookingId} askPictures={PICTURES} askIntro={NO_INTRO} token={TOKEN} ask={eventBooking.ask} />,
    eventBooking.give,
    true,
    /./
  ),
}

const order = readLater(WEBSITE_ORDER)
export const Order: Story = {
  name: "An order: its PageIntro's heading takes the focus",
  ...arrives(
    `/account/orders/${WEBSITE_ORDER.orderId}`,
    <AccountOrder orderId={WEBSITE_ORDER.orderId} helpEmail={null} askPictures={PICTURES} token={TOKEN} ask={order.ask} />,
    order.give,
    true,
    /^Order number: /
  ),
}

const details = readLater(DETAILS)
export const PersonalInfo: Story = {
  name: "Personal info: its form's heading takes the focus",
  ...arrives('/account/details', <AccountDetails token={TOKEN} ask={details.ask} />, details.give, true, 'Personal info'),
}

// --- Focus moved on before the page is read: never pulled back.

const bookingLeft = readLater(UPCOMING_BOOKING)
export const BookingFocusElsewhere: Story = {
  name: 'A booking, the focus moved on before it is read: left where it is',
  ...leftAlone(bookingAddress(UPCOMING_BOOKING.bookingId), <AccountBooking bookingId={UPCOMING_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={bookingLeft.ask} />, bookingLeft.give),
}

const orderLeft = readLater(WEBSITE_ORDER)
export const OrderFocusElsewhere: Story = {
  name: 'An order, the focus moved on before it is read: left where it is',
  ...leftAlone(
    `/account/orders/${WEBSITE_ORDER.orderId}`,
    <AccountOrder orderId={WEBSITE_ORDER.orderId} helpEmail={null} askPictures={PICTURES} token={TOKEN} ask={orderLeft.ask} />,
    orderLeft.give
  ),
}

const detailsLeft = readLater(DETAILS)
export const PersonalInfoFocusElsewhere: Story = {
  name: 'Personal info, the focus moved on before it is read: left where it is',
  ...leftAlone('/account/details', <AccountDetails token={TOKEN} ask={detailsLeft.ask} />, detailsLeft.give),
}

// --- W92e4 follow-up (the W92e4 report's noticed 2): Try again on a page that couldn't be read keeps the focus.

/**
 * A read that has no answer (the page shows its fault, with Try again) until the story mends it; from then on it is
 * answered when the story says. Every read fails until then, however many the page makes as it is drawn.
 */
function faultUntilMended<Answer>(answer: Answer) {
  let failing = true
  const later = readLater(answer)
  return {
    ask: async (): Promise<AccountRead<Answer>> => (failing ? { kind: 'fault' } : later.ask()),
    mend: () => {
      failing = false
    },
    give: later.give,
  }
}

/**
 * The page at `path`, whose read has no answer. Try again, pressed from the keyboard, goes as the page reads again: the
 * focus is then on the page's heading (never lost to the document's body), and once read it is on the heading the page
 * shows (`named`).
 */
const retried = (path: string, page: ReactNode, read: { mend: () => void; give: () => Promise<void> }, named: string | RegExp): Story => ({
  parameters: { nextjs: { appDirectory: true, navigation: { pathname: path } } },
  args: { children: page },
  play: async ({ canvas, canvasElement }) => {
    const again = await canvas.findByRole('button', { name: 'Try again' })
    read.mend()
    again.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(reading(canvasElement)).toBe(true))
    await expect(canvas.queryByRole('button', { name: 'Try again' })).toBeNull()
    await expect(headingOf(canvasElement)).toHaveFocus()
    await read.give()
    await waitFor(() => expect(reading(canvasElement)).toBe(false))
    await waitFor(() => expect(canvas.getByRole('heading', { level: 1, name: named })).toHaveFocus())
  },
})

const ordersRetried = faultUntilMended(SAMPLE_ORDERS)
export const OrdersTryAgain: Story = {
  name: "Orders, Try again: the focus goes to the page's heading, and stays there once read",
  ...retried('/account/orders', <AccountOrders token={TOKEN} ask={ordersRetried.ask} />, ordersRetried, /^Orders \(\d+\)$/),
}

const bookingRetried = faultUntilMended(UPCOMING_BOOKING)
export const BookingTryAgain: Story = {
  name: "A booking, Try again: the focus goes to the page's heading, then to its card's heading once read",
  ...retried(bookingAddress(UPCOMING_BOOKING.bookingId), <AccountBooking bookingId={UPCOMING_BOOKING.bookingId} askPictures={PICTURES} token={TOKEN} ask={bookingRetried.ask} />, bookingRetried, /./),
}
