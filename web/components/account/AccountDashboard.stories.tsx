import { fontOf, toastSaid } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { AccountContext, type Account } from '@/components/frame/useAccount'
import type { CustomerDashboardOutput, CustomerMembershipKeepOutput } from '@/contracts/customer-account'
import type { AccountSection } from '@/contracts/sign-in'
import type { AccountAsks, AccountRead } from '@/lib/account/api'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { OrderPictures } from '@/lib/confirmation/pictures'

import { AccountDashboard } from './AccountDashboard'
import { AccountShell } from './AccountShell'
import { answered, SAMPLE_ACCOUNT_PICTURES } from './sample-bookings'
import { CARD_EXPIRED, EVERY_ATTENTION, FULL_DASHBOARD, MEMBERSHIP_ENDING, MEMBERSHIP_KEPT_AGAIN, NEW_DASHBOARD, SPARSE_DASHBOARD } from './sample-dashboard'
import { MEMBERSHIP_KEEP_STRIPE_REFUSED, MEMBERSHIP_KEPT, NO_WRITES } from './sample-writes'

// W92d: the account's Dashboard (Figma 02 Designs - Stage 1, Light: Dashboard (Full) 1080:7833, on a phone 1231:25956;
// Dashboard (Sparse) 1231:27378, on a phone 1231:28363) inside the account's layout, with Figma's samples
// (components/account/sample-dashboard.ts) and what Figma doesn't draw. Money as the site writes it (WQ123): "£30" for
// Figma's "£30.00". W92g built Keep my membership (Membership ending's button; its stories are at the end); W92h built
// Replace card and Update card (they open the Update card popup: AccountCard.stories.tsx); W92n, Pay now (it opens the pay
// popup: AccountPayBooking.stories.tsx).

const signedIn = (sections: AccountSection[]): Account => ({
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections } },
  check: fn(async () => ({ status: 'signed_out' as const })),
  logOut: fn(async () => {}),
})

const TOKEN = async (): Promise<string> => 'story-login'
const PICTURES = async (): Promise<OrderPictures> => SAMPLE_ACCOUNT_PICTURES
/** W92h: the popups' Stripe (never asked for here: they stay shut). */
const NO_STRIPE = fakeStripe()

/** The account's layout with the customer's menu (the answer's sections, as W85a's who am I gives them). */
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
  title: 'Account/Dashboard',
  component: AccountShell,
  // The page as it is at the device's width (no story padding: on a phone the column is Figma's 358).
  parameters: { layout: 'fullscreen', padded: false, nextjs: { appDirectory: true, navigation: { pathname: '/account' } } },
  args: { children: null },
} satisfies Meta<typeof AccountShell>

export default meta
type Story = StoryObj<typeof meta>

type Device = 'desktop' | 'mobile' | 'w320' | 'tablet' | 'w1024'

// W92g: these press nothing; Keep my membership answers nothing here (NO_WRITES). Its own stories are at the end.
const shown = (answer: CustomerDashboardOutput, device: Device = 'desktop') => ({
  render: () => (
    <Page sections={answer.sections}>
      <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={answered(answer)} writes={NO_WRITES} cardSeam={NO_STRIPE} />
    </Page>
  ),
  globals: { viewport: { value: device, isRotated: false } },
})

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const gap = (above: Element, below: Element): number => Math.round(box(below).top - box(above).bottom)
const across = (left: Element, right: Element): number => Math.round(box(right).left - box(left).right)
const middle = (element: Element): number => (box(element).top + box(element).bottom) / 2
const fontIn = async (words: Element) => {
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(words))).toBe(true))
}
const the = (canvasElement: HTMLElement, selector: string): HTMLElement => canvasElement.querySelector(selector) as HTMLElement
const all = (canvasElement: HTMLElement, selector: string): HTMLElement[] => [...canvasElement.querySelectorAll<HTMLElement>(selector)]
const rowsOf = (list: Element): string[][] => [...list.querySelectorAll('[data-detail-row]')].map((row) => [...row.querySelectorAll('span')].filter((part) => part.children.length === 0).map((part) => part.textContent ?? ''))
/** A stat's words top to bottom: its title, figure, notes and button. */
const statWords = (stat: HTMLElement): string[] => [...stat.querySelectorAll('h2, p, a')].map((part) => part.textContent ?? '')
const noSidewaysScroll = async () => expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)

/** Waits for the answer to be drawn (the greeting is there while it is read), and the font. */
const drawn = async (canvasElement: HTMLElement) => {
  await waitFor(() => expect(canvasElement.querySelector('[data-dashboard-section="next-visit"]')).not.toBeNull())
  await fontIn(the(canvasElement, '[data-account="dashboard"] h1'))
}

/** The page's parts, top to bottom: the greeting, the stats, what needs attention, the next visit and event, Your Info and Your Preferences. */
const partsOf = (canvasElement: HTMLElement): HTMLElement[] => [...the(canvasElement, '[data-account="dashboard"]').children] as HTMLElement[]

/** A Stat's spacing (1138:11298): 16 to its title, 8 to the figure, 16 to the note, 16 to the button, 16 to the foot; 16 in from the left. */
const statSpacing = (stat: HTMLElement): number[] => {
  const [feature, notes, action] = [...stat.children] as [HTMLElement, HTMLElement, HTMLElement]
  const [title, value] = [...feature.children] as [HTMLElement, HTMLElement]
  return [Math.round(box(title).top - box(stat).top), gap(title, value), gap(feature, notes), gap(notes, action), Math.round(box(stat).bottom - box(action).bottom), Math.round(box(title).left - box(stat).left)]
}

const FULL_STATS = [
  ['Store credit', '£30', 'Use at checkout', 'History'],
  ['Core - 4 Sessions - Monthly', '2 of 4 left', 'Renews on 12 November 2026', 'Manage Membership'],
  ['All-Access - 5 Session Pass', '3 of 5 left', 'Expires 12 January 2027', 'Manage passes'],
]

const FULL_INFO = [
  ['Name', 'Bob Test'],
  ['Email', 'bob@gmail.com'],
  ['Phone', '07700 900123'],
  ['Delivery address', '12 Market Street, HX7 6AA'],
  ['Saved card', 'Visa •••• 1234'],
]

// ---------------------------------------------------------------------------------------------------------------------
// As drawn

/**
 * Dashboard (Full), 1080:7833: "Hey Bob", then 24 apart: the StatList (three Stats in a row of thirds, 8 apart), Needs
 * your attention (L-A14: the card before the pass, where Figma draws the pass first; W92h: Card expiring has Replace
 * card), Your next visit ("In 2 days"), Your next event, and Your Info beside Your Preferences (halves, 8 apart, one
 * height, their Edit buttons level).
 */
export const Full: Story = {
  name: 'Dashboard (Full)',
  ...shown(FULL_DASHBOARD),
  play: async ({ canvas, canvasElement }) => {
    const heading = await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })
    await drawn(canvasElement)
    const parts = partsOf(canvasElement)
    await expect(parts).toHaveLength(6)
    await expect(parts.slice(1).map((part, index) => gap(parts[index] as HTMLElement, part))).toEqual([24, 24, 24, 24, 24])
    await expect(parts[0]).toBe(heading)

    // The stats: a row of thirds of the page's column, 8 apart, one height. The column is the page grid's 15 columns
    // (15 × 51 + 14 × 8 = 877 at 1440, AccountShell, W85), where Figma's frame draws 881 (367 to 1248).
    const list = the(canvasElement, '[data-stat-list]')
    await expect(Math.round(box(list).width)).toBe(Math.round(box(the(canvasElement, '[data-account="page"]')).width))
    await expect(Math.round(box(list).width)).toBe(877)
    const stats = all(canvasElement, '[data-stat]')
    await expect(stats.map(statWords)).toEqual(FULL_STATS)
    await expect(stats.map((stat) => Math.round(box(stat).top))).toEqual(Array(3).fill(Math.round(box(list).top)))
    await expect([across(stats[0] as HTMLElement, stats[1] as HTMLElement), across(stats[1] as HTMLElement, stats[2] as HTMLElement)]).toEqual([8, 8])
    for (const stat of stats) await expect(Math.abs(box(stat).width - (box(list).width - 16) / 3)).toBeLessThan(1)
    await expect(new Set(stats.map((stat) => Math.round(box(stat).height))).size).toBe(1)
    for (const stat of stats) await expect(statSpacing(stat)).toEqual([16, 8, 16, 16, 16, 16])
    await expect(within(stats[0] as HTMLElement).getByRole('link', { name: 'History' })).toHaveAttribute('href', '/account/store-credit')
    await expect(within(stats[1] as HTMLElement).getByRole('link', { name: 'Manage Membership' })).toHaveAttribute('href', '/account/membership')
    await expect(within(stats[2] as HTMLElement).getByRole('link', { name: 'Manage passes' })).toHaveAttribute('href', '/account/passes')
    // The figure in H1, the title muted.
    const [title, value] = [stats[0]?.querySelector('h2'), stats[0]?.querySelector('p')] as [HTMLElement, HTMLElement]
    await expect(getComputedStyle(value).fontSize).toBe(getComputedStyle(heading).fontSize)
    await expect(getComputedStyle(title).color).not.toBe(getComputedStyle(value).color)

    // Needs your attention: its heading 16 over the cards, 8 apart.
    const attention = the(canvasElement, '[data-dashboard-section="attention"]')
    const attentionHeading = within(attention).getByRole('heading', { level: 2, name: 'Needs your attention' })
    const cards = all(attention, '[data-attention-card]')
    await expect(cards.map((card) => card.dataset.attentionCard)).toEqual(['card_expiring', 'pass_expiring'])
    await expect(gap(attentionHeading, cards[0] as HTMLElement)).toBe(16)
    await expect(gap(cards[0] as HTMLElement, cards[1] as HTMLElement)).toBe(8)
    const [card, pass] = cards as [HTMLElement, HTMLElement]
    await expect(within(card).getByRole('heading', { level: 3, name: 'Card expiring' })).toBeVisible()
    await expect(within(card).getByText('Your Visa •••• 1234 expires at the end of March.')).toBeVisible()
    await expect([within(card).queryAllByRole('button').map((button) => button.textContent), within(card).queryAllByRole('link')]).toEqual([['Replace card'], []])
    // W92h: the card popup is drawn shut, with nothing in it yet, and nothing of Stripe's asked for.
    const popup = the(canvasElement, '[data-card-popup="popup"]')
    await expect(getComputedStyle(popup).visibility).toBe('hidden')
    await expect(popup.querySelector('[data-card-popup="methods"]')).toBeNull()
    await expect(NO_STRIPE.made).toEqual({ apple_pay: 0, google_pay: 0 })
    // Book a Session at the right, 16 from the edge, centred on the words (Device=desktop).
    const book = within(pass).getByRole('link', { name: 'Book a Session' })
    await expect(book).toHaveAttribute('href', '/book')
    await expect(Math.round(box(pass).right - box(book).right)).toBe(16)
    await expect(Math.abs(middle(book) - middle(the(pass, '[data-attention-words]')))).toBeLessThan(1)
    await expect(within(pass).getByText('Your Session Pass expires on 12 January 2027')).toBeVisible()
    const words = the(pass, '[data-attention-words]')
    await expect(gap(words.children[0] as HTMLElement, words.children[1] as HTMLElement)).toBe(8)
    await expect(Math.round(box(words).left - box(pass).left)).toBe(16)

    // Your next visit and Your next event: the lists' cards, 16 under their headings.
    const visit = the(canvasElement, '[data-dashboard-section="next-visit"]')
    const visitCard = the(visit, '[data-purchase-card]')
    await expect(gap(within(visit).getByRole('heading', { level: 2, name: 'Your next visit' }), visitCard)).toBe(16)
    await expect(within(visitCard).getByRole('heading', { level: 3, name: 'Contrast Therapy' })).toBeVisible()
    await expect(within(visitCard).getByText('In 2 days')).toBeVisible()
    await expect(within(visitCard).getByText('08:00 - Thursday 12 November - 60 min - Public - Off-Peak')).toBeVisible()
    await expect(within(visitCard).getByRole('button', { name: 'Add to calendar' })).toBeVisible()
    await expect(within(visitCard).getByRole('link', { name: 'View booking' })).toHaveAttribute('href', '/account/bookings/booking-1')
    const event = the(canvasElement, '[data-dashboard-section="next-event"]')
    const eventCard = the(event, '[data-purchase-card]')
    await expect(gap(within(event).getByRole('heading', { level: 2, name: 'Your next event' }), eventCard)).toBe(16)
    await expect(within(eventCard).getByText('Upcoming')).toBeVisible()
    await expect(within(eventCard).getByRole('link', { name: 'View event booking' })).toHaveAttribute('href', '/account/events/event-booking-1')

    // Your Info beside Your Preferences.
    const [info, preferences] = [the(canvasElement, '[data-dashboard-card="info"]'), the(canvasElement, '[data-dashboard-card="preferences"]')]
    await expect(across(info, preferences)).toBe(8)
    await expect(Math.abs(box(info).width - box(preferences).width)).toBeLessThan(1)
    await expect(Math.round(box(info).height)).toBe(Math.round(box(preferences).height))
    await expect(rowsOf(info)).toEqual(FULL_INFO)
    await expect(rowsOf(preferences)).toEqual([
      ['Email news and offers', 'Yes'],
      ['Text messages', 'No'],
      ['Birthday treat', 'Yes'],
      ['Booking reminders', 'Yes'],
    ])
    const [editInfo, editPreferences] = [within(info).getByRole('link', { name: 'Edit Info' }), within(preferences).getByRole('link', { name: 'Edit Preferences' })]
    await expect([editInfo.getAttribute('href'), editPreferences.getAttribute('href')]).toEqual(['/account/details', '/account/preferences'])
    await expect(Math.round(box(editInfo).top)).toBe(Math.round(box(editPreferences).top))
    await expect(gap(the(info, 'ul'), editInfo)).toBe(16)
    await expect([Math.round(box(within(info).getByRole('heading', { level: 2 })).top - box(info).top), Math.round(box(info).bottom - box(editInfo).bottom)]).toEqual([16, 16])
    // Dashboard is the menu's choice.
    await expect(canvas.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page')
  },
}

/**
 * On a phone (1231:25956): everything one under another, 358 wide: the stats 8 apart; each AttentionCard's button under
 * its words (Device=mobile); Your Preferences under Your Info.
 */
export const FullMobile: Story = {
  name: 'Dashboard (Full), on a phone',
  ...shown(FULL_DASHBOARD, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const parts = partsOf(canvasElement)
    await expect(parts.slice(1).map((part, index) => gap(parts[index] as HTMLElement, part))).toEqual([24, 24, 24, 24, 24])
    const stats = all(canvasElement, '[data-stat]')
    await expect(stats.map((stat) => Math.round(box(stat).width))).toEqual([358, 358, 358])
    await expect([gap(stats[0] as HTMLElement, stats[1] as HTMLElement), gap(stats[1] as HTMLElement, stats[2] as HTMLElement)]).toEqual([8, 8])
    for (const stat of stats) await expect(statSpacing(stat)).toEqual([16, 8, 16, 16, 16, 16])
    const pass = the(canvasElement, '[data-attention-card="pass_expiring"]')
    const book = within(pass).getByRole('link', { name: 'Book a Session' })
    await expect(Math.round(box(pass).width)).toBe(358)
    await expect(gap(the(pass, '[data-attention-words]'), book)).toBe(16)
    await expect(Math.round(box(book).left - box(pass).left)).toBe(16)
    await expect(Math.round(box(pass).bottom - box(book).bottom)).toBe(16)
    const [info, preferences] = [the(canvasElement, '[data-dashboard-card="info"]'), the(canvasElement, '[data-dashboard-card="preferences"]')]
    await expect([gap(info, preferences), Math.round(box(info).width), Math.round(box(preferences).width)]).toEqual([8, 358, 358])
    await expect(rowsOf(info)).toEqual(FULL_INFO)
    for (const row of info.querySelectorAll('[data-detail-row]')) {
      const [label, value] = [...row.querySelectorAll('span')].filter((part) => part.children.length === 0) as [HTMLElement, HTMLElement]
      await expect(Math.round(box(value).top)).toBe(Math.round(box(label).top))
    }
    await noSidewaysScroll()
  },
}

/** The presses as drawn (W92h: built): Replace card at the right of Card expiring, as Book a Session. */
export const FullAsDrawn: Story = {
  name: 'Dashboard (Full), the presses as drawn',
  ...shown(FULL_DASHBOARD),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const card = the(canvasElement, '[data-attention-card="card_expiring"]')
    const replace = within(card).getByRole('button', { name: 'Replace card' })
    await expect(Math.round(box(card).right - box(replace).right)).toBe(16)
    await expect(Math.abs(middle(replace) - middle(the(card, '[data-attention-words]')))).toBeLessThan(1)
    await expect(Math.round(box(replace).height)).toBe(33)
  },
}

/**
 * Dashboard (Sparse), 1231:27378: the store credit alone, in the first third; nothing needing attention, no event (both
 * left out); the next visit; Your Info with Name and Email beside Your Preferences, one height.
 */
export const Sparse: Story = {
  name: 'Dashboard (Sparse)',
  ...shown(SPARSE_DASHBOARD),
  play: async ({ canvas, canvasElement }) => {
    await drawn(canvasElement)
    const parts = partsOf(canvasElement)
    await expect(parts).toHaveLength(4)
    await expect(parts.slice(1).map((part, index) => gap(parts[index] as HTMLElement, part))).toEqual([24, 24, 24])
    const list = the(canvasElement, '[data-stat-list]')
    const [stat] = all(canvasElement, '[data-stat]') as [HTMLElement]
    await expect(statWords(stat)).toEqual(FULL_STATS[0])
    await expect(Math.abs(box(stat).width - (box(list).width - 16) / 3)).toBeLessThan(1)
    await expect(Math.round(box(stat).left)).toBe(Math.round(box(list).left))
    await expect([canvasElement.querySelector('[data-dashboard-section="attention"]'), canvasElement.querySelector('[data-dashboard-section="next-event"]')]).toEqual([null, null])
    const [info, preferences] = [the(canvasElement, '[data-dashboard-card="info"]'), the(canvasElement, '[data-dashboard-card="preferences"]')]
    await expect(rowsOf(info)).toEqual(FULL_INFO.slice(0, 2))
    await expect(rowsOf(preferences)).toContainEqual(['Birthday treat', 'No'])
    await expect(Math.round(box(info).height)).toBe(Math.round(box(preferences).height))
    await expect(Math.round(box(within(info).getByRole('link', { name: 'Edit Info' })).top)).toBe(Math.round(box(within(preferences).getByRole('link', { name: 'Edit Preferences' })).top))
    // The menu is Figma's Sparse one.
    const nav = the(canvasElement, '[data-account="nav"]')
    await expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Dashboard', 'Bookings', 'Orders', 'Store credit', 'Personal info', 'Preferences'])
    await expect(canvas.queryByText('Needs your attention')).toBeNull()
  },
}

/** On a phone (1231:28363). */
export const SparseMobile: Story = {
  name: 'Dashboard (Sparse), on a phone',
  ...shown(SPARSE_DASHBOARD, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const [stat] = all(canvasElement, '[data-stat]') as [HTMLElement]
    await expect(Math.round(box(stat).width)).toBe(358)
    const [info, preferences] = [the(canvasElement, '[data-dashboard-card="info"]'), the(canvasElement, '[data-dashboard-card="preferences"]')]
    await expect(gap(info, preferences)).toBe(8)
    await noSidewaysScroll()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// Not drawn

/**
 * Not drawn: a brand-new account (nothing bought or booked, no date of birth): the greeting, no stats, Your next visit
 * prompting Book a session (backend log 28; the Bookings page's own words), Your Info, and three preferences (no Birthday
 * treat, G16).
 */
export const NewAccount: Story = {
  name: 'A brand-new account (not drawn)',
  ...shown(NEW_DASHBOARD),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(partsOf(canvasElement).map((part) => part.tagName)).toEqual(['H1', 'SECTION', 'DIV'])
    const visit = the(canvasElement, '[data-dashboard-section="next-visit"]')
    const empty = the(visit, '[data-empty-state]')
    await expect(gap(within(visit).getByRole('heading', { level: 2, name: 'Your next visit' }), empty)).toBe(16)
    await expect(within(empty).getByRole('heading', { level: 2, name: 'No upcoming bookings' })).toBeVisible()
    await expect(within(empty).getByText('Sessions you book will show here.')).toBeVisible()
    await expect(within(empty).getByRole('link', { name: 'Book a session' })).toHaveAttribute('href', '/book')
    await expect(rowsOf(the(canvasElement, '[data-dashboard-card="preferences"]'))).toEqual([
      ['Email news and offers', 'No'],
      ['Text messages', 'No'],
      ['Booking reminders', 'Yes'],
    ])
    await expect(canvasElement.querySelector('[data-stat-list]')).toBeNull()
  },
}

/** On a phone. */
export const NewAccountMobile: Story = {
  name: 'A brand-new account, on a phone (not drawn)',
  ...shown(NEW_DASHBOARD, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(Math.round(box(the(canvasElement, '[data-empty-state]')).width)).toBe(358)
    await noSidewaysScroll()
  },
}

const EVERY_KIND = ['payment_failed', 'payment_needed', 'card_expiring', 'pass_expiring', 'membership_cancelling']

/**
 * Not drawn: every item that can need attention, in L-A14's order: a failed renewal (the Membership card's first line),
 * a Payment needed booking (also the next visit, tagged so), the card in its last month, a pass, a membership ending.
 * Each has its press (W92h: Update card and Replace card; W92n: Pay now; Book a Session; W92g: Keep my membership). The
 * memberships' stats: unlimited with its bonus add-on credits and their reset day (W92c2a), "Payment failed", "Ends on …".
 */
export const EveryAttention: Story = {
  name: 'Every attention item (not drawn)',
  ...shown(EVERY_ATTENTION),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const cards = all(canvasElement, '[data-attention-card]')
    await expect(cards.map((card) => card.dataset.attentionCard)).toEqual(EVERY_KIND)
    await expect(cards.map((card) => [...card.querySelectorAll('h3, p')].map((part) => part.textContent))).toEqual([
      ['Membership payment failed', 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.'],
      ['Payment needed', 'Your Contrast Therapy booking at 10:00 - Sunday 15 November needs paying by 12:00 - Thursday 12 November.'],
      ['Card expiring', 'Your Visa •••• 1234 expires at the end of November.'],
      ['Session Pass expiring soon', 'Your Session Pass expires on 12 January 2027'],
      ['Membership ending', 'Your Core - 4 Sessions membership ends on 12 December 2026.'],
    ])
    await expect(cards.map((card) => [...card.querySelectorAll('button, a')].map((press) => press.textContent))).toEqual([['Update card (••••1234)'], ['Pay now'], ['Replace card'], ['Book a Session'], ['Keep my membership']])
    await expect(within(cards[4] as HTMLElement).getByRole('button', { name: 'Keep my membership' })).toBeVisible()
    // W92n: the booking's pay popup is drawn shut, with nothing in it yet.
    const payPopups = all(canvasElement, '[data-change-pay="popup"]')
    await expect(payPopups.map((popup) => [getComputedStyle(popup).visibility, popup.querySelector('h2')?.textContent, popup.querySelector('[data-change-pay="pay-place"]')])).toEqual([['hidden', 'Pay for booking', null]])
    const stats = all(canvasElement, '[data-stat]')
    await expect(stats.map(statWords)).toEqual([
      FULL_STATS[0],
      ['Champion - All-Access - Yearly', 'Unlimited', 'Renews on 1 February 2027', 'Add-on credits: 3 of 4 left + 2 bonus', 'Add-on credits reset on 1 December', 'Manage Membership'],
      ['Core - 4 Sessions - Monthly', 'Payment failed', 'Manage Membership'],
      ['Core - 4 Sessions - Monthly', '3 of 4 left', 'Ends on 12 December 2026', 'Manage Membership'],
      FULL_STATS[2],
    ])
    // Five stats: a second row of thirds, 8 under the first; a note of three lines, 4 apart.
    await expect(gap(stats[0] as HTMLElement, stats[3] as HTMLElement)).toBe(8)
    const notes = [...the(stats[1] as HTMLElement, '[data-stat-notes]').children] as HTMLElement[]
    await expect([gap(notes[0] as HTMLElement, notes[1] as HTMLElement), gap(notes[1] as HTMLElement, notes[2] as HTMLElement)]).toEqual([4, 4])
    // A stat beside a taller one keeps its button at the foot.
    const buttons = stats.slice(0, 3).map((stat) => within(stat).getByRole('link'))
    await expect(new Set(buttons.map((button) => Math.round(box(button).bottom))).size).toBe(1)
    const visitCard = the(the(canvasElement, '[data-dashboard-section="next-visit"]'), '[data-purchase-card]')
    await expect(within(visitCard).getByText('Payment needed')).toBeVisible()
  },
}

/** On a phone: the cards 358 wide, each press under its words; the stats one under another. */
export const EveryAttentionMobile: Story = {
  name: 'Every attention item, on a phone (not drawn)',
  ...shown(EVERY_ATTENTION, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const cards = all(canvasElement, '[data-attention-card]')
    await expect(cards.map((card) => card.dataset.attentionCard)).toEqual(EVERY_KIND)
    for (const card of cards) await expect(Math.round(box(card).width)).toBe(358)
    const pass = the(canvasElement, '[data-attention-card="pass_expiring"]')
    await expect(gap(the(pass, '[data-attention-words]'), within(pass).getByRole('link', { name: 'Book a Session' }))).toBe(16)
    await expect(all(canvasElement, '[data-stat]').map((stat) => Math.round(box(stat).width))).toEqual([358, 358, 358, 358, 358])
    await noSidewaysScroll()
  },
}

/** WQ230 (W92i3), not drawn: the failed renewal with no card saved. */
const FAILED_NO_CARD: CustomerDashboardOutput = { ...EVERY_ATTENTION, attention: EVERY_ATTENTION.attention.map((item) => (item.kind === 'payment_failed' ? { ...item, card: null } : item)) }
const FAILED_NO_CARD_WORDS = 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Add a card to keep your membership.'

/**
 * WQ230 (W92i3), not drawn: a failed renewal with no card saved. There is none to update: the item's line ends "Add a
 * card to keep your membership." and its button reads "Add card" (the Membership card's rule, WQ228; it opens Add
 * card: AccountCard.stories.tsx). The other items are as they were.
 */
export const FailedNoCard: Story = {
  name: 'A failed renewal with no card saved: Add card (WQ230, not drawn)',
  ...shown(FAILED_NO_CARD),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const cards = all(canvasElement, '[data-attention-card]')
    await expect([...(cards[0] as HTMLElement).querySelectorAll('h3, p')].map((part) => part.textContent)).toEqual(['Membership payment failed', FAILED_NO_CARD_WORDS])
    await expect(cards.map((card) => [...card.querySelectorAll('button, a')].map((press) => press.textContent))).toEqual([['Add card'], ['Pay now'], ['Replace card'], ['Book a Session'], ['Keep my membership']])
    await expect(within(cards[0] as HTMLElement).getByRole('button', { name: 'Add card' })).toBeVisible()
  },
}

/** On a phone: the same words, the button under them; nothing scrolls sideways. */
export const FailedNoCardMobile: Story = {
  name: 'A failed renewal with no card saved, on a phone (WQ230, not drawn)',
  ...shown(FAILED_NO_CARD, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const failed = the(canvasElement, '[data-attention-card="payment_failed"]')
    await expect(within(failed).getByText(FAILED_NO_CARD_WORDS)).toBeVisible()
    await expect(gap(the(failed, '[data-attention-words]'), within(failed).getByRole('button', { name: 'Add card' }))).toBe(16)
    await noSidewaysScroll()
  },
}

/** Each press where AttentionCard draws one, at the card's right. */
export const EveryAttentionAsDrawn: Story = {
  name: 'Every attention item, where its press is (not drawn)',
  ...shown(EVERY_ATTENTION),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const cards = all(canvasElement, '[data-attention-card]')
    await expect(cards.map((card) => [...card.querySelectorAll('button, a')].map((press) => press.textContent))).toEqual([['Update card (••••1234)'], ['Pay now'], ['Replace card'], ['Book a Session'], ['Keep my membership']])
    for (const card of cards) {
      const press = card.querySelector('button, a') as HTMLElement
      await expect(Math.round(box(card).right - box(press).right)).toBe(16)
    }
    await expect(within(cards[0] as HTMLElement).getByText('We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.')).toBeVisible()
  },
}

/** On a phone: each button under its words. */
export const EveryAttentionAsDrawnMobile: Story = {
  name: 'Every attention item, where its press is, on a phone (not drawn)',
  ...shown(EVERY_ATTENTION, 'mobile'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    for (const card of all(canvasElement, '[data-attention-card]')) {
      const press = card.querySelector('button, a') as HTMLElement
      await expect(gap(the(card, '[data-attention-words]'), press)).toBe(16)
      await expect(Math.round(box(press).left - box(card).left)).toBe(16)
      await expect(card.scrollWidth).toBe(card.clientWidth)
    }
    await noSidewaysScroll()
  },
}

/** Not drawn: at 320. Nothing scrolls sideways; every card keeps to its width, and no title runs under its tag (W92n: Payment needed's goes under it). */
export const Narrow: Story = {
  name: 'Every attention item, at 320 (not drawn)',
  ...shown(EVERY_ATTENTION, 'w320'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await noSidewaysScroll()
    for (const title of all(canvasElement, '[data-purchase-card] h3')) await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth)
    for (const card of all(canvasElement, '[data-attention-card], [data-stat], [data-dashboard-card], [data-purchase-card]')) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: between a phone and Figma's desktop (a tablet's 768, a small laptop's 1024): one column of stats, nothing sideways. */
export const Tablet: Story = {
  name: 'Dashboard (Full), on a tablet (not drawn)',
  ...shown(FULL_DASHBOARD, 'tablet'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await noSidewaysScroll()
    for (const card of all(canvasElement, '[data-attention-card], [data-stat], [data-dashboard-card], [data-purchase-card]')) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

export const SmallLaptop: Story = {
  name: 'Dashboard (Full), on a small laptop (not drawn)',
  ...shown(FULL_DASHBOARD, 'w1024'),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await noSidewaysScroll()
    for (const card of all(canvasElement, '[data-attention-card], [data-stat], [data-dashboard-card], [data-purchase-card]')) await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: the saved card's last month has gone by ("Card expired"); the next visit tomorrow. */
export const CardExpired: Story = {
  name: 'Card expired, a visit tomorrow (not drawn)',
  ...shown(CARD_EXPIRED),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const card = the(canvasElement, '[data-attention-card="card_expiring"]')
    await expect(within(card).getByRole('heading', { level: 3, name: 'Card expired' })).toBeVisible()
    await expect(within(card).getByText('Your Mastercard •••• 4444 expired at the end of October.')).toBeVisible()
    await expect(within(the(canvasElement, '[data-dashboard-section="next-visit"]')).getByText('Tomorrow')).toBeVisible()
    await expect(rowsOf(the(canvasElement, '[data-dashboard-card="info"]'))).toContainEqual(['Saved card', 'Mastercard •••• 4444'])
  },
}

/** Not drawn: being read (the greeting, then the loading ring), and no answer (Try again). */
export const Loading: Story = {
  name: 'Being read (not drawn)',
  render: () => (
    <Page sections={FULL_DASHBOARD.sections}>
      <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={() => new Promise<AccountRead<CustomerDashboardOutput>>(() => undefined)} />
    </Page>
  ),
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { level: 1, name: 'Hey Bob' })).toBeVisible()
    await expect(await canvas.findByText('Loading your dashboard')).toBeInTheDocument()
  },
}

export const Fault: Story = {
  name: 'No answer (not drawn)',
  render: () => (
    <Page sections={FULL_DASHBOARD.sections}>
      <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={async () => ({ kind: 'fault' })} />
    </Page>
  ),
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t load this just now. Please try again.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92g: Keep my membership, from Membership ending (not drawn: the toasts)

/** The story's Worker for Keep: the Dashboard as its read answers now, which a Keep that goes through moves on. */
const dashboardNow: { answer: CustomerDashboardOutput } = { answer: MEMBERSHIP_ENDING }
const DASHBOARD_READ = fn<AccountAsks['dashboard']>()
const KEEP_CALL = fn<AccountWrites['membershipKeep']>()

/** Before each Keep story: the Dashboard with its membership set to end; Keep answers as the story says. */
function keepWorker(keep: () => Promise<AccountWrite<CustomerMembershipKeepOutput>>) {
  dashboardNow.answer = MEMBERSHIP_ENDING
  DASHBOARD_READ.mockReset()
  DASHBOARD_READ.mockImplementation(async () => ({ kind: 'answer', answer: dashboardNow.answer }))
  KEEP_CALL.mockReset()
  KEEP_CALL.mockImplementation(keep)
}

/** A Keep that goes through: the Worker then reads the membership as running again. */
const keepGoesThrough = () =>
  keepWorker(async () => {
    dashboardNow.answer = MEMBERSHIP_KEPT_AGAIN
    return { kind: 'done', answer: MEMBERSHIP_KEPT }
  })

const keepShown = (device: Device = 'desktop') => ({
  render: () => (
    <Page sections={MEMBERSHIP_ENDING.sections}>
      <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={DASHBOARD_READ} writes={{ ...NO_WRITES, membershipKeep: KEEP_CALL }} cardSeam={NO_STRIPE} />
    </Page>
  ),
  globals: { viewport: { value: device, isRotated: false } },
})

const endingOf = (canvasElement: HTMLElement): HTMLElement | null => canvasElement.querySelector('[data-attention-card="membership_cancelling"]')

/**
 * Membership ending's Keep my membership (AttentionCard 1236:4120's button, at its right) pressed: sent at once with its
 * press key, for the membership the item names. Gone through: "Membership kept" in the toast (in from the window's top
 * right, WQ210), the Dashboard read again: the item gone, the membership's stat renewing; the greeting takes the focus
 * (the button that had it has gone).
 */
export const KeepMembership: Story = {
  name: 'Membership ending, kept (not drawn)',
  ...keepShown(),
  beforeEach: keepGoesThrough,
  play: async ({ canvas, canvasElement }) => {
    await drawn(canvasElement)
    const card = endingOf(canvasElement) as HTMLElement
    await expect(within(card).getByText('Your Core - 4 Sessions membership ends on 12 November 2026.')).toBeVisible()
    const keep = within(card).getByRole('button', { name: 'Keep my membership' })
    await expect(Math.round(box(card).right - box(keep).right)).toBe(16)
    await expect(statWords(all(canvasElement, '[data-stat]')[1] as HTMLElement)).toEqual(['Core - 4 Sessions - Monthly', '2 of 4 left', 'Ends on 12 November 2026', 'Manage Membership'])

    await userEvent.click(keep)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept')
    const [login, key, membershipId] = KEEP_CALL.mock.calls[0] as Parameters<AccountWrites['membershipKeep']>
    await expect([login, membershipId]).toEqual(['story-login', 'membership-cancelling'])
    await expect(key.length).toBeGreaterThanOrEqual(16)
    const toast = the(canvasElement, '[data-toast="success"]')
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([1440 - 12 - 405, 405, 12]), { timeout: 3000 })
    await waitFor(() => expect(endingOf(canvasElement)).toBeNull())
    await expect(DASHBOARD_READ).toHaveBeenCalledTimes(2)
    await expect(statWords(all(canvasElement, '[data-stat]')[1] as HTMLElement)).toEqual(FULL_STATS[1])
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('heading', { level: 1, name: 'Hey Bob' })))
    // The page's parts as before: the toast's host is outside them.
    await expect(partsOf(canvasElement)).toHaveLength(6)
  },
}

/** On a phone: Keep my membership under its words, 16 in; the toast 12 in from each side. */
export const KeepMembershipMobile: Story = {
  name: 'Membership ending, kept, on a phone (not drawn)',
  ...keepShown('mobile'),
  beforeEach: keepGoesThrough,
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    const card = endingOf(canvasElement) as HTMLElement
    const keep = within(card).getByRole('button', { name: 'Keep my membership' })
    await expect(gap(the(card, '[data-attention-words]'), keep)).toBe(16)
    await expect(Math.round(box(keep).left - box(card).left)).toBe(16)
    await userEvent.click(keep)
    await expect(await toastSaid(canvasElement)).toHaveTextContent('Membership kept')
    const toast = the(canvasElement, '[data-toast="success"]')
    await waitFor(() => expect([Math.round(box(toast).left), Math.round(box(toast).width), Math.round(box(toast).top)]).toEqual([12, 390 - 24, 12]), { timeout: 3000 })
    await waitFor(() => expect(endingOf(canvasElement)).toBeNull())
    await noSidewaysScroll()
  },
}

/** Refused (Stripe said no; it stays set to end): the Worker's words in the toast; read again, the item stays. */
export const KeepMembershipRefused: Story = {
  name: 'Membership ending, Keep refused (not drawn)',
  ...keepShown(),
  beforeEach: () => keepWorker(async () => MEMBERSHIP_KEEP_STRIPE_REFUSED),
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await userEvent.click(within(endingOf(canvasElement) as HTMLElement).getByRole('button', { name: 'Keep my membership' }))
    await expect(await toastSaid(canvasElement, 'alert')).toHaveTextContent('We couldn’t keep your membership just now, so it’s still set to end. Please try again, or get in touch and we’ll help.')
    await waitFor(() => expect(DASHBOARD_READ).toHaveBeenCalledTimes(2))
    await expect(within(endingOf(canvasElement) as HTMLElement).getByRole('button', { name: 'Keep my membership' })).toBeVisible()
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// W92z2 (the W92z audit's N-screens 8): long content

const LONG_FIRST_NAME = 'Maximilian-Alexander'
const LONG_INFO: CustomerDashboardOutput = {
  ...FULL_DASHBOARD,
  firstName: LONG_FIRST_NAME,
  info: { ...FULL_DASHBOARD.info, firstName: LONG_FIRST_NAME, lastName: 'Featherstonehaugh-Cholmondeley', email: 'maximilian.alexander.featherstonehaugh-cholmondeley@a-very-long-mail-domain-name.example.co.uk', address: { line1: 'Flat 27, The Old Fustian Weaving Mill Apartments, 148-152 Upper Lumbutts Lane', line2: 'Mankinholes with Lumbutts and Harvelin Park', city: 'Llanfairpwllgwyngyllgogerychwyrndrobwll', postcode: 'HX7 6AA' } },
}
const LONG_NAMED: Account = { ...signedIn(LONG_INFO.sections), state: { status: 'signed_in', me: { firstName: LONG_FIRST_NAME, email: LONG_INFO.info.email, sections: LONG_INFO.sections } } }

/**
 * Not drawn: a long first name in the greeting, and a long name, email and address in Your Info. The greeting wraps;
 * Your Info's long values do not, and the page scrolls sideways (see the play: reported, not restyled).
 */
const longInfo = (device: 'mobile' | 'w320'): Pick<Story, 'render' | 'globals' | 'play'> => ({
  render: () => (
    <AccountContext value={LONG_NAMED}>
      <main className="flex min-h-dvh flex-col">
        <AccountShell>
          <AccountDashboard askPictures={PICTURES} token={TOKEN} ask={answered(LONG_INFO)} writes={NO_WRITES} cardSeam={NO_STRIPE} />
        </AccountShell>
      </main>
    </AccountContext>
  ),
  globals: { viewport: { value: device, isRotated: false } },
  play: async ({ canvasElement }) => {
    await drawn(canvasElement)
    await expect(the(canvasElement, '[data-account="dashboard"] h1')).toHaveTextContent(LONG_FIRST_NAME)
    await expect(canvasElement).toHaveTextContent(LONG_INFO.info.email)
    const past = all(canvasElement, '[data-account="dashboard"] *')
      .filter((part) => part.children.length === 0 && box(part).right > window.innerWidth + 1)
      .map((part) => part.textContent)
    // W92z2: NOT as it should be, and not restyled here (WQ8: reported for Wayne's eye in the W92z2 report). Your Info
    // keeps each value on one line, so a long one reaches past the window's right edge and the page scrolls sideways
    // (593 wide at 390 and at 320; at 320 the name does too). Once the values are held in (wrapped or cut short, as
    // Wayne chooses), `past` is empty and these two lines become `noSidewaysScroll()`.
    await expect(past).toEqual(expect.arrayContaining([LONG_INFO.info.email, 'Flat 27, The Old Fustian Weaving Mill Apartments, 148-152 Upper Lumbutts Lane, HX7 6AA']))
    await expect(document.documentElement.scrollWidth).toBeGreaterThan(document.documentElement.clientWidth)
  },
})

export const LongInfoMobile: Story = { name: 'Dashboard, a long name, email and address, on a phone (not drawn) (W92z2)', ...longInfo('mobile') }
export const LongInfoNarrow: Story = { name: 'Dashboard, a long name, email and address, at 320 (not drawn) (W92z2)', ...longInfo('w320') }
