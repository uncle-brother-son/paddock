import { afterEach, describe, expect, it, vi } from 'vitest'

import { CARD_EXPIRED, EVERY_ATTENTION, FULL_DASHBOARD, NEW_DASHBOARD, SESSION_PASS, SPARSE_DASHBOARD } from '@/components/account/sample-dashboard'
import { WAITING_PAYMENT_DUE } from '@/components/account/sample-memberships'
import { customerDashboardOutputSchema, type CustomerDashboardOutput, type CustomerMembershipPaymentFailed } from '@/contracts/customer-account'

import { ACCOUNT_ASKS, ACCOUNT_READ_ADDRESS } from './api'
import { attentionCard, DASHBOARD_PRESSES, dashboardView, type DashboardPresses, type DashboardView } from './dashboard'

// W92d: what the account's Dashboard draws from the Worker's one read, and how it asks. Figma's words are checked word
// for word (Dashboard (Full) 1080:7833, (Sparse) 1231:27378; Stat 1138:11298; AttentionCard 1236:4120; WQ123: "£30" for
// Figma's "£30.00"); the words Figma doesn't draw are the lead's drafts (lib/account/words.ts).

/** The presses built today (lib/account/presses.ts): every one, with W92n's Pay now. */
const OFF = DASHBOARD_PRESSES
/** Every press as drawn. */
const ON: DashboardPresses = {
  account: { cancel: true, move: true, payBooking: true, addOns: true, addGuest: true },
  membership: { updateCard: true, cancelMembership: true, keepMembership: true, payNow: true, changePlan: true },
}

const statsOf = (view: DashboardView) => view.stats.map((stat) => [stat.kind, stat.title, stat.value, stat.notes, stat.link ? [stat.link.label, stat.link.href] : null])
/** An item's button: a link's address; W92g's Keep my membership, the membership it keeps; W92n's Pay now, the booking it pays for; W92h's `card` opens the card popup. */
const attentionOf = (view: DashboardView) =>
  view.attention.map((card) => [
    card.kind,
    card.title,
    card.message,
    card.action
      ? [card.action.kind, card.action.label, card.action.kind === 'link' ? card.action.href : card.action.kind === 'keep' ? card.action.membershipId : card.action.kind === 'pay' ? card.action.booking : null]
      : null,
  ])
const rowsOf = (card: DashboardView['info']) => card.rows.map((row) => [row.label, row.value])

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('W92d: the Dashboard', () => {
  it("Figma's Full: the three stats, what needs attention (L-A14: the card before the pass), the next visit in 2 days and the next event", () => {
    const view = dashboardView(FULL_DASHBOARD)
    expect(statsOf(view)).toEqual([
      ['store_credit', 'Store credit', '£30', ['Use at checkout'], ['History', '/account/store-credit']],
      ['membership', 'Core - 4 Sessions - Monthly', '2 of 4 left', ['Renews on 12 November 2026'], ['Manage Membership', '/account/membership']],
      ['pass', 'All-Access - 5 Session Pass', '3 of 5 left', ['Expires 12 January 2027'], ['Manage passes', '/account/passes']],
    ])
    // W92h: Replace card is built (it opens the Update card popup). Book a Session goes to the booking panel.
    expect(attentionOf(view)).toEqual([
      ['card_expiring', 'Card expiring', 'Your Visa •••• 1234 expires at the end of March.', ['card', 'Replace card', null]],
      ['pass_expiring', 'Session Pass expiring soon', 'Your Session Pass expires on 12 January 2027', ['link', 'Book a Session', '/book']],
    ])
    expect([view.nextVisit?.title, view.nextVisit?.tag, view.nextVisit?.meta]).toEqual(['Contrast Therapy', 'In 2 days', '08:00 - Thursday 12 November - 60 min - Public - Off-Peak'])
    expect(view.nextVisit?.rows.map((row) => [row.label, row.value])).toEqual([
      ['People', '2'],
      ['Waivers', '1 of 2 signed'],
      ['Add-ons', 'One Towel Hire × 1'],
      ['Paid', '£18 + 1 credit'],
    ])
    expect(view.nextVisit?.account).toEqual({ label: 'View booking', href: '/account/bookings/booking-1' })
    expect([view.nextEvent?.title, view.nextEvent?.tag, view.nextEvent?.meta, view.nextEvent?.account]).toEqual([
      'Aufguss Session with Henry',
      'Upcoming',
      '16:00 - Sunday 27 December',
      { label: 'View event booking', href: '/account/events/event-booking-1' },
    ])
  })

  it("Figma's Your Info and Your Preferences: each row drawn, the address as its first line and postcode, Edit to the section's page", () => {
    const view = dashboardView(FULL_DASHBOARD)
    expect([view.info.title, rowsOf(view.info), view.info.edit]).toEqual([
      'Your Info',
      [
        ['Name', 'Bob Test'],
        ['Email', 'bob@gmail.com'],
        ['Phone', '07700 900123'],
        ['Delivery address', '12 Market Street, HX7 6AA'],
        ['Saved card', 'Visa •••• 1234'],
      ],
      { label: 'Edit Info', href: '/account/details' },
    ])
    expect([view.preferences.title, rowsOf(view.preferences), view.preferences.edit]).toEqual([
      'Your Preferences',
      [
        ['Email news and offers', 'Yes'],
        ['Text messages', 'No'],
        ['Birthday treat', 'Yes'],
        ['Booking reminders', 'Yes'],
      ],
      { label: 'Edit Preferences', href: '/account/preferences' },
    ])
  })

  it("Figma's Sparse: the store credit alone, nothing needing attention, Name and Email, Birthday treat No", () => {
    const view = dashboardView(SPARSE_DASHBOARD)
    expect(statsOf(view)).toEqual([['store_credit', 'Store credit', '£30', ['Use at checkout'], ['History', '/account/store-credit']]])
    expect([view.attention, view.nextEvent, view.nextVisit?.tag]).toEqual([[], null, 'In 2 days'])
    expect(rowsOf(view.info)).toEqual([
      ['Name', 'Bob Test'],
      ['Email', 'bob@gmail.com'],
    ])
    expect(rowsOf(view.preferences)).toContainEqual(['Birthday treat', 'No'])
  })

  it('not drawn: a brand-new account has no stats, nothing needing attention, no next visit (the page prompts), and no Birthday treat without a date of birth (G16)', () => {
    const view = dashboardView(NEW_DASHBOARD)
    expect([view.stats, view.attention, view.nextVisit, view.nextEvent]).toEqual([[], [], null, null])
    expect(rowsOf(view.preferences)).toEqual([
      ['Email news and offers', 'No'],
      ['Text messages', 'No'],
      ['Booking reminders', 'Yes'],
    ])
  })

  it('not drawn: every item that needs attention, in the Worker’s order, each button hidden until its press is built (WQ198)', () => {
    const booking = { bookingId: 'booking-5', service: 'Contrast Therapy', when: '10:00 - Sunday 15 November' }
    expect(attentionOf(dashboardView(EVERY_ATTENTION))).toEqual([
      // The Membership card's first line (WQ194); the booking it flagged is the next item. W92h: Update card is built
      // (it opens the Update card popup), and with it the line's "Update your card to keep your membership.".
      ['payment_failed', 'Membership payment failed', 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.', ['card', 'Update card (••••1234)', null]],
      // W92n: Pay now is built, for the booking the item names (it opens the pay popup).
      ['payment_needed', 'Payment needed', 'Your Contrast Therapy booking at 10:00 - Sunday 15 November needs paying by 12:00 - Thursday 12 November.', ['pay', 'Pay now', booking]],
      // W92h: Replace card is built (the same popup).
      ['card_expiring', 'Card expiring', 'Your Visa •••• 1234 expires at the end of November.', ['card', 'Replace card', null]],
      ['pass_expiring', 'Session Pass expiring soon', 'Your Session Pass expires on 12 January 2027', ['link', 'Book a Session', '/book']],
      // W92g: Keep my membership is built, for the membership the item names.
      ['membership_cancelling', 'Membership ending', 'Your Core - 4 Sessions membership ends on 12 December 2026.', ['keep', 'Keep my membership', 'membership-cancelling-in-term']],
    ])
    // Every press is built (W92n's was the last), so as drawn is as it is.
    expect(attentionOf(dashboardView(EVERY_ATTENTION, ON))).toEqual(attentionOf(dashboardView(EVERY_ATTENTION)))
    // Each button waits for its own press only.
    const NONE: DashboardPresses = {
      account: { cancel: false, move: false, payBooking: false, addOns: false, addGuest: false },
      membership: { updateCard: false, cancelMembership: false, keepMembership: false, payNow: false, changePlan: false },
    }
    const only = (account: Partial<DashboardPresses['account']>, membership: Partial<DashboardPresses['membership']>): DashboardPresses => ({
      account: { ...NONE.account, ...account },
      membership: { ...NONE.membership, ...membership },
    })
    const pressed = (presses: DashboardPresses) => dashboardView(EVERY_ATTENTION, presses).attention.map((card) => (card.action && card.action.kind !== 'link' ? card.action.label : null))
    expect(pressed(only({ payBooking: true }, {}))).toEqual([null, 'Pay now', null, null, null])
    expect(pressed(only({}, { updateCard: true }))).toEqual(['Update card (••••1234)', null, 'Replace card', null, null])
    expect(pressed(only({}, { keepMembership: true }))).toEqual([null, null, null, null, 'Keep my membership'])
    expect(pressed(only({ cancel: true, move: true, addOns: true, addGuest: true }, { cancelMembership: true, payNow: true }))).toEqual([null, null, null, null, null])
    // With no press built at all (WQ198), the failed payment's line doesn't send the customer to a card press either.
    expect(attentionOf(dashboardView(EVERY_ATTENTION, NONE)).map(([, , message, action]) => [message, action])).toEqual([
      ['We couldn’t take £45 on 12 November. We’ll try again on 13 November.', null],
      ['Your Contrast Therapy booking at 10:00 - Sunday 15 November needs paying by 12:00 - Thursday 12 November.', null],
      ['Your Visa •••• 1234 expires at the end of November.', null],
      ['Your Session Pass expires on 12 January 2027', ['link', 'Book a Session', '/book']],
      ['Your Core - 4 Sessions membership ends on 12 December 2026.', null],
    ])
  })

  it('W92i: what each card button opens. The failed payment’s: the popup that also pays the renewal, for the membership the item names (Add card when it names no card); Replace card: W92h’s popup, which only saves a card', () => {
    const opens = (output: CustomerDashboardOutput, presses: DashboardPresses = DASHBOARD_PRESSES) =>
      dashboardView(output, presses).attention.flatMap((card) => (card.action?.kind === 'card' ? [[card.kind, card.action.opens]] : []))
    expect(DASHBOARD_PRESSES.membership.payNow).toBe(true)
    expect(opens(EVERY_ATTENTION)).toEqual([
      ['payment_failed', { mode: 'update', pay: { membershipId: 'membership-failed' } }],
      ['card_expiring', { mode: 'update', pay: null }],
    ])
    expect(opens(FULL_DASHBOARD)).toEqual([['card_expiring', { mode: 'update', pay: null }]])
    expect(opens(CARD_EXPIRED)).toEqual([['card_expiring', { mode: 'update', pay: null }]])
    // The W92h report's noticed 5: with no card named, Add card (and "Card added").
    const noCard: CustomerDashboardOutput = { ...EVERY_ATTENTION, attention: EVERY_ATTENTION.attention.map((item) => (item.kind === 'payment_failed' ? { ...item, card: null } : item)) }
    expect(opens(noCard)[0]).toEqual(['payment_failed', { mode: 'add', pay: { membershipId: 'membership-failed' } }])
    // Paying not built: the failed payment's button opens W92h's popup (a card saved, nothing paid).
    const notBuilt: DashboardPresses = { ...DASHBOARD_PRESSES, membership: { ...DASHBOARD_PRESSES.membership, payNow: false } }
    expect(opens(EVERY_ATTENTION, notBuilt)[0]).toEqual(['payment_failed', { mode: 'update', pay: null }])
  })

  it('WQ230 (W92i3): with no card saved the failed payment’s button reads "Add card" (it opens Add card) and its line ends "Add a card to keep your membership."; with a card saved, both are Update card’s', () => {
    const noCard: CustomerDashboardOutput = { ...EVERY_ATTENTION, attention: EVERY_ATTENTION.attention.map((item) => (item.kind === 'payment_failed' ? { ...item, card: null } : item)) }
    const failed = (output: CustomerDashboardOutput, presses: DashboardPresses = DASHBOARD_PRESSES) => attentionOf(dashboardView(output, presses))[0]
    expect(failed(noCard)).toEqual(['payment_failed', 'Membership payment failed', 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Add a card to keep your membership.', ['card', 'Add card', null]])
    expect(failed(noCard, ON)).toEqual(failed(noCard))
    expect(failed(EVERY_ATTENTION)).toEqual(['payment_failed', 'Membership payment failed', 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.', ['card', 'Update card (••••1234)', null]])
    // The button's words, the line's last sentence and the popup the press opens never differ.
    for (const output of [noCard, EVERY_ATTENTION]) {
      const card = dashboardView(output).attention[0]
      const adds = card?.action?.kind === 'card' && card.action.opens.mode === 'add'
      expect([card?.action?.kind === 'card' && card.action.label === 'Add card', card?.message.endsWith(' Add a card to keep your membership.')]).toEqual([adds, adds])
    }
    // With the card press not built, neither is said (WQ198), card or no card.
    const NONE: DashboardPresses = { ...DASHBOARD_PRESSES, membership: { ...DASHBOARD_PRESSES.membership, updateCard: false } }
    expect(failed(noCard, NONE)).toEqual(['payment_failed', 'Membership payment failed', 'We couldn’t take £45 on 12 November. We’ll try again on 13 November.', null])
    // W110b: one from Wix with no card here, as its Membership card says it; and while a card is being set up.
    const due = WAITING_PAYMENT_DUE.paymentFailed as CustomerMembershipPaymentFailed
    const fromWix = (paymentFailed: CustomerMembershipPaymentFailed): CustomerDashboardOutput => ({ ...noCard, attention: noCard.attention.map((item) => (item.kind === 'payment_failed' ? { ...item, paymentFailed } : item)) })
    // W96 (W111): "Card needed", as that card's tag: nothing was tried, so nothing failed.
    expect(failed(fromWix(due))).toEqual(['payment_failed', 'Card needed', 'We still need a card for your membership. Add one by 14 November 2026 to keep it.', ['card', 'Add card', null]])
    expect(failed(fromWix({ ...due, noCardYet: { by: '2026-11-14', settingUp: true } }))?.[2]).toBe('We’re setting up your card with our payment provider. There’s nothing more you need to do.')
  })

  it('not drawn: an expired card, a card with no brand, a month Stripe never gives, a Payment needed booking with no pay-by', () => {
    expect(attentionOf(dashboardView(CARD_EXPIRED))).toEqual([['card_expiring', 'Card expired', 'Your Mastercard •••• 4444 expired at the end of October.', ['card', 'Replace card', null]]])
    const card = (expMonth: number, brand: string | null) => attentionCard({ kind: 'card_expiring', brand, last4: '4242', expMonth, expYear: 2027, expired: false }, OFF).message
    expect([card(1, null), card(12, 'amex'), card(13, 'visa')]).toEqual(['Your Card •••• 4242 expires at the end of January.', 'Your Amex •••• 4242 expires at the end of December.', 'Your Visa •••• 4242 expires soon.'])
    expect(attentionCard({ kind: 'payment_needed', bookingId: 'b', name: 'Private Sauna', startsAt: '2026-07-04T18:30:00+01:00', payBy: null }, OFF).message).toBe(
      'Your Private Sauna booking at 18:30 - Saturday 4 July needs paying.'
    )
  })

  it('the stats of the other memberships: unlimited with its bonus and reset day (W92c2a), a failed payment, one ending', () => {
    expect(statsOf(dashboardView(EVERY_ATTENTION)).filter(([kind]) => kind === 'membership')).toEqual([
      ['membership', 'Champion - All-Access - Yearly', 'Unlimited', ['Renews on 1 February 2027', 'Add-on credits: 3 of 4 left + 2 bonus', 'Add-on credits reset on 1 December'], ['Manage Membership', '/account/membership']],
      ['membership', 'Core - 4 Sessions - Monthly', 'Payment failed', [], ['Manage Membership', '/account/membership']],
      ['membership', 'Core - 4 Sessions - Monthly', '3 of 4 left', ['Ends on 12 December 2026'], ['Manage Membership', '/account/membership']],
    ])
  })

  it("the next visit's tag: today, tomorrow, in so many days (the Worker's London days); Payment needed while it waits for a payment", () => {
    const tagOf = (answer: CustomerDashboardOutput, daysAway: number) => dashboardView({ ...answer, nextVisit: answer.nextVisit ? { ...answer.nextVisit, daysAway } : null }).nextVisit?.tag
    expect([0, 1, 2, 13].map((days) => tagOf(FULL_DASHBOARD, days))).toEqual(['Today', 'Tomorrow', 'In 2 days', 'In 13 days'])
    expect(tagOf(EVERY_ATTENTION, 1)).toBe('Payment needed')
  })

  it("a stat's button goes only to a section the customer's menu has (W85a): never a link back to the Dashboard", () => {
    const view = dashboardView({ ...FULL_DASHBOARD, sections: ['dashboard', 'details'] })
    expect(view.stats.map((stat) => stat.link)).toEqual([null, null, null])
    expect([view.info.edit, view.preferences.edit]).toEqual([{ label: 'Edit Info', href: '/account/details' }, null])
  })

  it('a pass stat is the Passes card’s count and day', () => {
    expect(statsOf(dashboardView({ ...SPARSE_DASHBOARD, storeCredit: null, passes: [{ ...SESSION_PASS, sessionsLeft: 1, expiresOn: '2026-12-05' }] }))).toEqual([
      ['pass', 'All-Access - 5 Session Pass', '1 of 5 left', ['Expires 5 December 2026'], null],
    ])
  })

  it('the stories’ samples are answers the Worker could give, through its contract', () => {
    for (const answer of [FULL_DASHBOARD, SPARSE_DASHBOARD, NEW_DASHBOARD, EVERY_ATTENTION, CARD_EXPIRED]) expect(customerDashboardOutputSchema.safeParse(answer).success).toBe(true)
  })

  it('asks the Worker with the login, never cached, and reads the answer through its contract (a staff field is a fault)', async () => {
    expect(ACCOUNT_READ_ADDRESS.dashboard).toBe('/api/v1/customer/dashboard')
    const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
    const fetched = reply({ ok: true, data: FULL_DASHBOARD })
    vi.stubGlobal('fetch', fetched)
    expect(await ACCOUNT_ASKS.dashboard('login-1')).toEqual({ kind: 'answer', answer: FULL_DASHBOARD })
    const [address, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    expect([address, init.cache, init.headers]).toEqual(['/api/v1/customer/dashboard', 'no-store', { authorization: 'Bearer login-1' }])
    vi.stubGlobal('fetch', reply({ ok: true, data: { ...FULL_DASHBOARD, info: { ...FULL_DASHBOARD.info, dateOfBirth: '1990-01-01' } } }))
    expect(await ACCOUNT_ASKS.dashboard('login-1')).toEqual({ kind: 'fault' })
  })
})
