import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { expect, fireEvent, fn, userEvent, waitFor, within } from 'storybook/test'

import { heardByMeta, heardEvents, heardNames, heardText, listenToAnalytics } from '@/components/analytics/story-ear'
import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { InfoParts } from '@/components/info/InfoParts'
import { HEALTH_AND_SAFETY, TERMS } from '@/components/info/sample-info'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { zoomedInto } from '@/components/ui/story-kit'
import type { BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'
import { PURCHASES_KEY } from '@/lib/analytics/purchase'
import type { CustomerDetails } from '@/lib/checkout/api'
import { ATTEMPT_STORAGE_KEY, PRESS_STORAGE_KEY } from '@/lib/checkout/attempt'
import { NO_PERSON, partyFor, type CheckoutFields } from '@/lib/checkout/form'
import { DURATION_LONG, EASE_SMOOTH } from '@/lib/motion/tokens'
import { BAG_STORAGE_KEY, bagStore, type BagItem } from '@/lib/shop/bag'

import { Checkout, type CheckoutProps } from './Checkout'
import {
  ALL_SECTIONS_BAG,
  ALL_SECTIONS_QUOTE,
  allSectionsAnswer,
  BOB,
  BUYER_WORDS,
  ERRORS_QUOTE,
  MAX_PUBLIC_BAG,
  MAX_PUBLIC_QUOTE,
  maxPublicAnswer,
  MEMBER_SESSION_BAG,
  MEMBER_SESSION_QUOTE,
  MEMBER_WITH_PASS_BAG,
  MEMBERSHIP_ALONE_BAG,
  membershipAloneAnswerFor,
  memberSessionAnswer,
  memberWithPassQuote,
  MERCH_BAG,
  MERCH_QUOTE,
  merchAnswer,
  NO_TICKS,
  PASS_ALONE_BAG,
  PASS_FROM_ITS_PAGE,
  PASS_WITH_SESSION_BAG,
  PASS_WITH_SESSION_QUOTE,
  passAloneAnswer,
  passAloneAnswerFor,
  SAMPLE_OFFERS,
  SESSION_TICKS,
  TWO_EVENTS_BAG,
  TWO_EVENTS_QUOTE,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
  withMembershipAnswer,
} from './sample-checkout'
import { FAKE_NOW, fakeOrders, fakeStripe, keptAttempt, placed, refusedWith, settled, type FakeOrders, type FakeStripe } from './sample-payment'

// W90a: the checkout page as each of Figma's Stage 1 checkout frames draws it (02 Designs - Stage 1), desktop and
// phone, in Dark. Each story's bag is the frame's and the Worker's answer is the sample's (sample-checkout.ts): the
// page shows what the Worker would answer, where Figma's own figures differ (the W90a report lists them).

const BOB_SIGNED_IN: AccountState = { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard'] } }
const SIGNED_IN: Account = {
  state: BOB_SIGNED_IN,
  check: fn(async () => BOB_SIGNED_IN),
  logOut: fn(async () => {}),
}

const INFO: CheckoutProps['info'] = {
  // W90c2: what the server hands over (app/checkout/page.tsx): the two info pages' own parts, every section shut (WQ163).
  safety: { id: 'safety', label: 'Health & Safety', title: null, content: <InfoParts page={HEALTH_AND_SAFETY} outline="part" /> },
  eventWaiver: { id: 'eventWaiver', label: 'Event Waiver', title: 'Event Waiver', content: <p className="text-copy-14">Events settings&apos; terms.</p> },
  terms: { id: 'terms', label: 'Terms & Conditions', title: 'Terms & Conditions', content: <InfoParts page={TERMS} outline="part" /> },
}

type Frame = {
  bag: BagItem[]
  quote: BagQuoteOutput
  /**
   * W90a3: an answer that follows what the page sends (the credit ticks); without it every ask gets `quote`. W90b2: it
   * may come late (a promise) or not at all (null: the Worker or the network gave the quote no answer). W90d8: told
   * whether someone is signed in as it is asked (a guest who types the code is signed in from then on).
   */
  answer?: (input: BagQuoteInput, signedIn: boolean) => BagQuoteOutput | null | Promise<BagQuoteOutput | null>
  signedIn?: boolean
  /**
   * W90b2: who is signed in, as the frame learns it, one state after another: the first as the page opens, the next
   * each time the page asks again ("Try again") or the play function moves it on (`nextAccount`). Left out: `signedIn`.
   */
  accounts?: AccountState[]
  /** W90b2 (S3): how long Pay waits for the quote, where a story shows the wait running out. */
  quoteWaitMs?: number
  initial?: Partial<CheckoutFields>
  checked?: boolean
  /** Left out: the page's own start, open (W144). */
  summaryOpen?: boolean
  contactStart?: CheckoutProps['contactStart']
  /** W90a3: run Lenis, as the site does for a visitor without reduced motion. */
  smooth?: boolean
  /**
   * W90b: Stripe and the Worker's order routes as the story fakes them (sample-payment.ts), made afresh each time the
   * story is drawn. Left out: Stripe's fields take anything, and the order routes give no answer.
   */
  stripe?: () => FakeStripe
  orders?: () => FakeOrders
  /** What the email check answers a guest (WQ140): on file, unless the story says it is a new email. */
  newEmail?: boolean
  /** W90d8: the code typed is right (Supabase signs them in, and `accounts` moves on); left out, every code is wrong. */
  codeRight?: boolean
  /**
   * W90d5 (the W90d4 review's S1): each event's own waiver as Sanity holds it, by the event's Sanity id, as the site's
   * server would answer `readEventWaiver` (app/waiver/actions.ts). Left out, or an event not in it: none to show.
   */
  extraWaivers?: Readonly<Record<string, string>>
  /** W90d7: what the signed-in account holds (W89b's details), as the page reads it. Left out: Bob, a date of birth held. */
  details?: CustomerDetails
}

/** Lenis as the story now on show runs it (`smooth`), for a play function to note what it is asked for. */
let running: LenisRef | null = null

/** W90b: the faked Stripe and order routes of the story now on show, and what it was asked, for its play function. */
type Faked = { stripe: FakeStripe; orders: FakeOrders; emailChecks: string[]; codesSent: string[]; quotesAsked: BagQuoteInput[]; extraWaiversAsked: string[] }
let faked: Faked | null = null
const fakes = (): Faked => {
  if (!faked) throw new Error('This story has drawn no checkout yet')
  return faked
}
/** W90b2: moves the story's sign-in on to its next state (`accounts`), as a sign-in or a log-out does. */
let nextAccount: () => void = () => {}

function Page({ bag, quote, answer, signedIn = false, accounts, quoteWaitMs, initial, checked = false, summaryOpen, contactStart = 'guest', smooth = false, stripe, orders, newEmail = false, codeRight = false, extraWaivers = {}, details = BOB }: Frame) {
  const [made] = useState(() => {
    // The story's bag, once: a paid order's lines then leave it, as on the site (W90b2).
    bagStore.setState({ items: bag })
    faked = { stripe: (stripe ?? fakeStripe)(), orders: (orders ?? (() => fakeOrders({})))(), emailChecks: [], codesSent: [], quotesAsked: [], extraWaiversAsked: [] }
    return faked
  })
  const [turn, setTurn] = useState(0)
  const states = accounts ?? []
  const state = states[Math.min(turn, states.length - 1)]
  useEffect(() => {
    nextAccount = () => setTurn((now) => now + 1)
  }, [])
  const account: Account | null = state
    ? {
        state,
        check: async () => {
          const next = states[Math.min(turn + 1, states.length - 1)] ?? state
          setTurn((now) => now + 1)
          return next
        },
        logOut: async () => {},
      }
    : signedIn
      ? SIGNED_IN
      : null
  // Who is signed in now, for the login's token: read when asked (the page keeps the one way of asking). Noted before
  // the page's own effects run, so the page that has just learned of a sign-in is given its token.
  const isLoggedIn = state ? state.status === 'signed_in' : signedIn
  const loggedIn = useRef(isLoggedIn)
  useLayoutEffect(() => {
    loggedIn.current = isLoggedIn
  }, [isLoggedIn])
  const [seams] = useState(() => ({
    ask: async (input: BagQuoteInput) => {
      made.quotesAsked.push(input)
      return answer ? answer(input, loggedIn.current) : quote
    },
    token: async () => (loggedIn.current ? 'token' : null),
    readEventWaiver: async (sanityEventId: string) => {
      made.extraWaiversAsked.push(sanityEventId)
      return { extraWaiver: extraWaivers[sanityEventId] ?? null }
    },
  }))
  const page = (
    <main className="flex min-h-dvh flex-col">
      {smooth ? (
        <ReactLenis
          root
          ref={(lenis) => {
            running = lenis
          }}
        />
      ) : null}
      <OverlayTexture />
      <Checkout
        offers={SAMPLE_OFFERS}
        info={INFO}
        readEventWaiver={seams.readEventWaiver}
        ask={seams.ask}
        askDetails={async () => details}
        askEmail={async (email) => {
          made.emailChecks.push(email)
          return { kind: 'answer', onFile: !newEmail }
        }}
        token={seams.token}
        auth={{
          sendCode: async (email) => {
            made.codesSent.push(email)
            return 'sent'
          },
          verifyCode: async () => (codeRight ? 'signed_in' : 'wrong'),
        }}
        stripe={made.stripe}
        orders={made.orders}
        bagReady
        checked={checked}
        contactStart={contactStart}
        {...(quoteWaitMs === undefined ? {} : { quoteWaitMs })}
        {...(initial ? { initial } : {})}
        {...(summaryOpen === undefined ? {} : { summaryOpen })}
      />
    </main>
  )
  return account ? <AccountContext value={account}>{page}</AccountContext> : page
}

const meta = {
  title: 'Checkout/Checkout page',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/checkout' } } },
  globals: { theme: 'dark' },
  // The bag is the browser's one store: each story fills it, and empties it after, so no other story finds it full.
  beforeEach: () => () => bagStore.setState({ items: [] }),
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'dark' }

const bob = { ...NO_PERSON, firstName: 'Bob', lastName: 'Test' }

/** Figma "New (all sections)" (943:3079): a guest, with every section: Contact, Delivery, the session, the event, the offer, Payment, Confirm. */
export const NewAllSections: Story = {
  name: 'New (all sections)',
  args: { bag: ALL_SECTIONS_BAG, quote: ALL_SECTIONS_QUOTE, answer: allSectionsAnswer, initial: { address: { firstName: 'Bob', lastName: 'Test', line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' } } },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Contact' })
    for (const name of ['Delivery', 'Contrast Therapy Info', 'Aufguss Session with Henry', 'Add a Membership or pass', 'Payment']) await expect(canvas.getByRole('heading', { name })).toBeVisible()
    await expect(canvas.getByRole('complementary', { name: 'Order Summary' })).toHaveTextContent('£193')
    await expect(canvas.getByText('Standard UK Delivery', { selector: 'span' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
  },
}

// --- W90d4 (WQ178, and the lead's call of 2 Dec): Confirm's two waiver ticks are the Worker's to say (the quote's
// `ticks`, by the rule the order asks them with). The same bag as "New (all sections)", told each way: the page draws
// exactly the ticks the answer names, Terms always, and Pay asks only for those.
const ticksAre = (ticks: NonNullable<BagQuoteOutput['checkout']>['ticks']) => (input: BagQuoteInput): BagQuoteOutput => {
  const answer = allSectionsAnswer(input)
  // W90d5: the Worker names the event's own waiver only with the Event Waiver tick (`eventWaivers`).
  return answer.checkout ? { ...answer, checkout: { ...answer.checkout, ticks, eventWaivers: ticks.eventWaiver ? answer.checkout.eventWaivers : [] } } : answer
}
const tickNames = (canvas: ReturnType<typeof within>) =>
  [/Sauna & Cold Plunge Disclaimer/, /Event Waiver/, /Terms/].map((name) => canvas.queryByRole('checkbox', { name }) !== null)

/** An event with no waiver of its own (as "Aufguss Session with Henry" on the W90d test): no Event Waiver tick. */
export const TicksEventWithNoWaiverOfItsOwn: Story = {
  name: 'W90d4: an event with no waiver of its own: no Event Waiver tick',
  args: { ...NewAllSections.args, quote: { ...ALL_SECTIONS_QUOTE, checkout: { ...ALL_SECTIONS_QUOTE.checkout!, ticks: SESSION_TICKS, eventWaivers: [] } }, answer: ticksAre(SESSION_TICKS) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('button', { name: 'Pay Now' })
    await expect(tickNames(canvas)).toEqual([true, false, true])
  },
}

/** An event whose disclaimer switch is off, with a waiver of its own, and nothing else attended: the Event Waiver alone. */
export const TicksEventAsksOnlyItsOwnWaiver: Story = {
  name: 'W90d4: an event that asks only its own waiver: no disclaimer tick',
  args: { ...NewAllSections.args, quote: { ...ALL_SECTIONS_QUOTE, checkout: { ...ALL_SECTIONS_QUOTE.checkout!, ticks: { safety: false, eventWaiver: true } } }, answer: ticksAre({ safety: false, eventWaiver: true }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('button', { name: 'Pay Now' })
    await expect(tickNames(canvas)).toEqual([false, true, true])
    // Pay with nothing ticked names the two ticks shown, never the one the Worker didn't ask.
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(canvas.getAllByText('Please accept the Event Waiver').length).toBeGreaterThan(0))
    await expect(canvas.queryAllByText('Please accept the Sauna & Cold Plunge Disclaimer')).toEqual([])
  },
}

/** An event that asks for nothing, and no session: the Terms tick alone. */
export const TicksNothingToSign: Story = {
  name: 'W90d4: an event that asks for nothing: the Terms tick alone',
  args: { ...NewAllSections.args, quote: { ...ALL_SECTIONS_QUOTE, checkout: { ...ALL_SECTIONS_QUOTE.checkout!, ticks: NO_TICKS, eventWaivers: [] } }, answer: ticksAre(NO_TICKS) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('button', { name: 'Pay Now' })
    await expect(tickNames(canvas)).toEqual([false, false, true])
  },
}

/** W90a3 (Wayne, 30 Nov): from 768px the order summary sticks as the page scrolls, clear of the header. */
export const NewAllSectionsSticky: Story = {
  name: 'New (all sections), the summary sticks (W90a3)',
  args: NewAllSections.args,
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const summary = await canvas.findByRole('complementary', { name: 'Order Summary' })
    await canvas.findByRole('heading', { name: 'Payment' })
    window.scrollTo(0, 0)
    await waitFor(() => expect(window.scrollY).toBe(0))
    const top = summary.getBoundingClientRect().top
    // The header's 73px and Figma's 80 above it.
    await expect(Math.round(top)).toBe(153)
    await expect(document.documentElement.scrollHeight - window.innerHeight).toBeGreaterThan(400)
    window.scrollTo(0, 400)
    await waitFor(() => expect(Math.round(window.scrollY)).toBe(400))
    await waitFor(() => expect(Math.round(summary.getBoundingClientRect().top)).toBe(153))
    window.scrollTo(0, 0)
  },
}

/**
 * Figma "New (all sections)", phone (968:11283): the ORDER SUMMARY bar under the header, the sections beneath it. W144
 * (Wayne, 21 Dec): the summary is open at first; a tap closes it, and another opens it again.
 */
export const NewAllSectionsPhone: Story = {
  name: 'New (all sections), phone',
  args: NewAllSections.args,
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const bar = await canvas.findByRole('button', { name: /Order Summary/ })
    // WQ252: nothing typed into or chosen from on the page is under 16px (Stripe's card fields too), so a phone never zooms in.
    await canvas.findByRole('textbox', { name: 'Card number' })
    await expect(canvasElement.querySelectorAll('input:not([type="radio"], [type="checkbox"])').length).toBeGreaterThan(9)
    await expect(zoomedInto(canvasElement)).toEqual([])
    await expect(bar).toHaveTextContent('£193')
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
    await expect(canvas.getByText('Contrast Therapy', { selector: 'p' })).toBeVisible()
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'false')
    await expect(canvas.queryByText('Contrast Therapy', { selector: 'p' })).toBeNull()
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
  },
}

/** W144b: holds a story's first quote back until its play function lets it answer (`pricesArrive`). */
let pricesArrive: () => void = () => {}
let prices: Promise<void> = Promise.resolve()
const holdPrices = () => {
  prices = new Promise<void>((arrive) => {
    pricesArrive = arrive
  })
}
const heldBack = (answer: BagQuoteOutput) => async () => {
  await prices
  return answer
}
/** The top of the form under the phone's summary: Contact's heading. */
const formTop = (canvas: Canvas) => canvas.getByRole('heading', { name: 'Contact' }).getBoundingClientRect().top

/** W144b (WQ536): before the first prices, the open summary is the bag's own lines, the figures' places empty. */
export const PhoneBeforeThePrices: Story = {
  name: 'Phone, before the prices arrive (W144b)',
  args: { ...NewAllSections.args, answer: heldBack(ALL_SECTIONS_QUOTE) },
  globals: PHONE,
  beforeEach: holdPrices,
  play: async ({ canvas }) => {
    const summary = await canvas.findByRole('complementary', { name: 'Order Summary' })
    await expect(within(summary).getByText('Contrast Therapy')).toBeVisible()
    await expect(within(summary).getByText('Brown - Medium - × 1')).toBeVisible()
    await expect(within(summary).getByText('Subtotal')).toBeVisible()
    // As it reads on the screen (`innerText` leaves out the room kept for each figure).
    await expect(summary.innerText).not.toContain('£')
  },
}

/** W144b (WQ536): the prices fill the summary in place: the form under it stays where it was. A tap works before them. */
export const PhonePricesArrive: Story = {
  name: 'Phone, the prices arrive and the form stays put (W144b)',
  args: PhoneBeforeThePrices.args,
  globals: PHONE,
  beforeEach: holdPrices,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Contact' })
    const before = formTop(canvas)
    const bar = canvas.getByRole('button', { name: /Order Summary/ })
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'false')
    await expect(formTop(canvas)).toBeLessThan(before)
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
    await expect(formTop(canvas)).toBe(before)
    pricesArrive()
    await waitFor(() => expect(bar).toHaveTextContent('£193'))
    await expect(formTop(canvas)).toBe(before)
  },
}

/**
 * W144b: a member's too, on a 375px phone: the room for their credit rows, and for "2 credits" at the line's right (the
 * words beside it wrap where they will), is there before the prices.
 */
export const PhoneMemberPricesArrive: Story = {
  name: 'Phone, a member, the prices arrive and the form stays put (W144b)',
  args: {
    bag: MEMBER_SESSION_BAG,
    quote: MEMBER_SESSION_QUOTE,
    answer: heldBack(MEMBER_SESSION_QUOTE),
    accounts: [{ status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard', 'bookings', 'membership'] } }],
  },
  globals: { viewport: { value: 'w375', isRotated: false }, theme: 'dark' },
  beforeEach: holdPrices,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Contact' })
    const before = formTop(canvas)
    pricesArrive()
    const summary = canvas.getByRole('complementary', { name: 'Order Summary' })
    await waitFor(() => expect(within(summary).getByText('Session credits')).toBeVisible())
    await expect(within(summary).getByText('2 credits')).toBeVisible()
    await expect(formTop(canvas)).toBe(before)
  },
}

/**
 * W90c2 (WQ156): each Confirm tick's link opens its own popup, as Figma draws them (Health & Safety 1292:41504, Event
 * Waiver 1301:42398, Terms & Conditions 1301:42862): one document, no tabs. The Health & Safety one shows that info
 * page's own parts with every section shut (WQ163); opening it ticks nothing; closed, focus is back on the link.
 */
export const TicksOpenTheirPopups: Story = {
  name: 'Each tick’s link opens its own popup (W90c2)',
  args: NewAllSections.args,
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    const dialog = canvasElement.querySelector('[data-info="popup"]') as HTMLElement
    const shown = () => [...dialog.querySelectorAll<HTMLElement>('[data-info-document]')].filter((one) => !one.hidden).map((one) => one.getAttribute('data-info-document'))
    await expect(dialog).not.toBeVisible()
    // Every document's words are in the page before anything is opened.
    await expect(dialog.querySelectorAll('[data-info-document]')).toHaveLength(3)

    const ticked = () => [...canvasElement.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((tick) => tick.checked)
    const before = ticked()
    const safety = canvas.getByRole('button', { name: 'Sauna & Cold Plunge Disclaimer' })
    await userEvent.click(safety)
    await waitFor(() => expect(dialog).toBeVisible())
    await expect(dialog).toHaveAccessibleName('Health & Safety')
    await expect(shown()).toEqual(['safety'])
    await expect(within(dialog).queryAllByRole('tab')).toEqual([])
    const first = within(dialog).getByRole('button', { name: '1. Health & Medical Conditions' })
    await expect(first).toHaveAttribute('aria-expanded', 'false')
    await expect(within(dialog.querySelector('[data-info-document="safety"]') as HTMLElement).getByText('Last updated: 20 October 2026')).toBeVisible()
    await expect(within(dialog).getByRole('button', { name: '8. Acknowledgement & Agreement' })).toHaveAttribute('aria-expanded', 'false')
    // Reading it ticks nothing: every box on the page is as it was.
    await expect(ticked()).toEqual(before)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
    await expect(safety).toHaveFocus()

    // The Terms link opens the Terms, with their title over them.
    await userEvent.click(canvas.getByRole('button', { name: 'Terms & Conditions' }))
    await waitFor(() => expect(dialog).toBeVisible())
    await expect(dialog).toHaveAccessibleName('Terms & Conditions')
    await expect(shown()).toEqual(['terms'])
    await expect(within(dialog).getByRole('button', { name: '1. Bookings & Payments' })).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })

    // And the Event Waiver its own.
    await userEvent.click(canvas.getByRole('button', { name: 'Event Waiver' }))
    await waitFor(() => expect(dialog).toBeVisible())
    await expect(shown()).toEqual(['eventWaiver'])
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
  },
}

/** W90d5: the Aufguss's own waiver as its editor typed it in Sanity: two paragraphs, the first of two lines. */
const AUFGUSS_EXTRA_WAIVER = 'Aufguss is hot: tell the sauna master if you need to leave.\nStay seated through each round.\n\nDo not take part if you are pregnant.'

/**
 * W90d5 (the W90d4 review's S1), not drawn: two events in the bag, the Aufguss with a waiver of its own and a talk
 * with none. The Event Waiver tick's popup shows Events settings' summary, then the Aufguss's own waiver, a paragraph
 * for each blank line as a guest's waiver page draws it: what the order records the tick against (the event's own
 * version) is what the customer is shown. The talk's is never asked for: the Worker names the Aufguss alone. Figma's
 * Event Waiver popup (1301:42398) draws its title only.
 *
 * W90d6 (WQ188), not drawn: the Aufguss's words have its name over them (one event alone is still named), an h3 in
 * Copy 16 under the popup's h2 title, 16px over its words; the summary has none; the talk's name is not in the popup.
 */
export const EventWaiverShowsTheEventsOwnWaiver: Story = {
  name: 'W90d5: two events, one with its own waiver: the Event Waiver popup shows it',
  args: { bag: TWO_EVENTS_BAG, quote: TWO_EVENTS_QUOTE, extraWaivers: { 'event-aufguss': AUFGUSS_EXTRA_WAIVER, 'event-garden-talk': 'Never shown: this event has no waiver of its own.' } },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    await expect(tickNames(canvas)).toEqual([true, true, true])
    const dialog = canvasElement.querySelector('[data-info="popup"]') as HTMLElement
    const words = dialog.querySelector('[data-info-document="eventWaiver"]') as HTMLElement
    // In the page before the popup opens, once the event's waiver is read: by the Aufguss's Sanity id alone.
    await waitFor(() => expect(words.querySelectorAll('[data-event-waiver]')).toHaveLength(2))
    await expect(fakes().extraWaiversAsked).toEqual(['event-aufguss'])

    await userEvent.click(canvas.getByRole('button', { name: 'Event Waiver' }))
    await waitFor(() => expect(dialog).toBeVisible())
    await expect(dialog).toHaveAccessibleName('Event Waiver')
    // The title, Events settings' summary, then the event's own waiver under its name, in that order.
    const [title, summary, aufguss] = [...words.children] as HTMLElement[]
    await expect(words.children).toHaveLength(3)
    await expect(title?.textContent).toBe('Event Waiver')
    await expect(summary?.textContent).toBe("Events settings' terms.")
    await expect(aufguss?.dataset.eventWaiverOf).toBe('event-aufguss')
    await expect(eventWaiverParts(aufguss!)).toEqual([
      'Aufguss Session with Henry',
      'Aufguss is hot: tell the sauna master if you need to leave.\nStay seated through each round.',
      'Do not take part if you are pregnant.',
    ])
    // The outline: the popup's title an h2, the event's name an h3 under it (no level skipped); the summary has no name.
    await expect(within(dialog).getAllByRole('heading').map((heading) => [heading.tagName, heading.textContent])).toEqual([
      ['H2', 'Event Waiver'],
      ['H3', 'Aufguss Session with Henry'],
    ])
    await expect(within(dialog).getByRole('heading', { level: 3, name: 'Aufguss Session with Henry' })).toHaveClass('text-copy-16')
    // 32px from the summary to the name, 16px from the name to its words, 32px between its paragraphs.
    const [name, first, second] = [...aufguss!.querySelectorAll('h3, [data-event-waiver]')].map((part) => part.getBoundingClientRect())
    await expect(Math.round((name?.top ?? 0) - summary!.getBoundingClientRect().bottom)).toBe(32)
    await expect(Math.round((first?.top ?? 0) - (name?.bottom ?? 0))).toBe(16)
    await expect(Math.round((second?.top ?? 0) - (first?.bottom ?? 0))).toBe(32)
    await expect(within(dialog).getByText('Do not take part if you are pregnant.')).toBeVisible()
    await expect(within(dialog).queryByText(/Never shown/)).toBeNull()
    await expect(within(dialog).queryByText('Garden Talk')).toBeNull()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
  },
}

/** W90d6: the name and words of one event's own waiver in the Event Waiver popup, in the order drawn. */
const eventWaiverParts = (block: HTMLElement): Array<string | null> => [...block.querySelectorAll('h3, [data-event-waiver]')].map((part) => part.textContent)

/**
 * W90d6 (WQ188), not drawn: both events with a waiver of their own. The Worker names both, in the bag's order, and the
 * popup shows each event's words under its own name, 32px from the one before.
 */
export const EventWaiverNamesEachEvent: Story = {
  name: 'W90d6: two events, each with its own waiver: each under its own name',
  args: {
    bag: TWO_EVENTS_BAG,
    quote: { ...TWO_EVENTS_QUOTE, checkout: { ...TWO_EVENTS_QUOTE.checkout!, eventWaivers: ['event-aufguss', 'event-garden-talk'] } },
    extraWaivers: { 'event-aufguss': AUFGUSS_EXTRA_WAIVER, 'event-garden-talk': 'Children must stay with an adult in the garden.' },
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    const dialog = canvasElement.querySelector('[data-info="popup"]') as HTMLElement
    const words = dialog.querySelector('[data-info-document="eventWaiver"]') as HTMLElement
    await waitFor(() => expect(words.querySelectorAll('[data-event-waiver]')).toHaveLength(3))
    await expect(fakes().extraWaiversAsked).toEqual(['event-aufguss', 'event-garden-talk'])

    await userEvent.click(canvas.getByRole('button', { name: 'Event Waiver' }))
    await waitFor(() => expect(dialog).toBeVisible())
    const blocks = [...words.querySelectorAll<HTMLElement>('[data-event-waiver-of]')]
    await expect(blocks.map((block) => block.dataset.eventWaiverOf)).toEqual(['event-aufguss', 'event-garden-talk'])
    await expect(blocks.map(eventWaiverParts)).toEqual([
      ['Aufguss Session with Henry', 'Aufguss is hot: tell the sauna master if you need to leave.\nStay seated through each round.', 'Do not take part if you are pregnant.'],
      ['Garden Talk', 'Children must stay with an adult in the garden.'],
    ])
    await expect(within(dialog).getAllByRole('heading').map((heading) => [heading.tagName, heading.textContent])).toEqual([
      ['H2', 'Event Waiver'],
      ['H3', 'Aufguss Session with Henry'],
      ['H3', 'Garden Talk'],
    ])
    const [aufguss, talk] = blocks.map((block) => block.getBoundingClientRect())
    await expect(Math.round((talk?.top ?? 0) - (aufguss?.bottom ?? 0))).toBe(32)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
  },
}

/**
 * W90d6 (W90d5 noticed 1): how far the keyboard's ring round a press in a tick's words stands clear of the letters
 * either side, in px: [before it, after it, where `after` is the next word's first letter] (as the waiver page's Log in story measures it). The ring reaches its
 * outline's offset and width out from the press's box; each letter is the box a text range gives it. A letter on
 * another line can't meet the ring: Infinity.
 */
function ringClearance(press: HTMLElement, after: string): [number, number] {
  const words = press.parentElement as HTMLElement
  const style = getComputedStyle(press)
  const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth)
  const ring = press.getBoundingClientRect()
  const letter = (node: ChildNode | null, at: number): DOMRect | null => {
    const range = document.createRange()
    range.setStart(node as Node, at)
    range.setEnd(node as Node, at + 1)
    const found = range.getBoundingClientRect()
    const middle = (found.top + found.bottom) / 2
    return middle > ring.top && middle < ring.bottom ? found : null
  }
  const start = words.firstChild?.textContent ?? ''
  const end = words.lastChild?.textContent ?? ''
  const before = letter(words.firstChild, start.trimEnd().length - 1)
  const next = end.includes(after) ? letter(words.lastChild, end.indexOf(after)) : null
  return [before ? ring.left - reach - before.right : Infinity, next ? next.left - (ring.right + reach) : Infinity]
}

/**
 * W90d6 (W90d5 noticed 1; Wayne, 3 Dec), not drawn: focused from the keyboard, each of Confirm's three presses has the
 * ring in the site's colour and width 1px out from it (the site's stands 2px out), with 2px of room before it. The ring
 * runs over nothing: 1px clear of the press's own letters and about 1.9px of the word before (it was 1.06px over).
 * W132 (Wayne, 20 Dec): the full stop after "Disclaimer" and "Conditions" sits straight after the last letter (it had 4px
 * before it), and the ring goes round it: its inner edge is past the stop, and its outer edge short of the next word.
 * Follow-up (Wayne, 3 Dec): "Event Waiver", followed by a space, has 2px of room after it, not 4px, so the gap before
 * "for" is no longer about 6.9px; its ring still clears "for" by about 1.9px, and by no more than 2.5px.
 */
export const ConfirmPressesRingClearsTheWords: Story = {
  name: "W90d6: Confirm's presses: the keyboard's ring clears the words either side",
  args: NewAllSections.args,
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    await document.fonts.ready
    const measured: Record<string, [number, number]> = {}
    for (const [tick, name, next] of [
      [/Sauna & Cold Plunge Disclaimer/, 'Sauna & Cold Plunge Disclaimer', 'I'],
      [/Event Waiver/, 'Event Waiver', 'f'],
      [/Terms/, 'Terms & Conditions', 'none'],
    ] as const) {
      const box = canvas.getByRole('checkbox', { name: tick })
      const press = canvas.getByRole('button', { name })
      // From the tick to its press with the keyboard, as a customer moves.
      box.focus()
      await userEvent.tab()
      await expect(document.activeElement).toBe(press)
      const style = getComputedStyle(press)
      // 1px out: the press's own letters are inside its box, so the ring is 1px clear of them.
      await expect([style.outlineStyle, style.outlineWidth, style.outlineOffset]).toEqual(['solid', '2px', '1px'])
      // The site's colour: Text/Primary, the colour a focused press turns (over the long duration).
      await waitFor(() => expect(style.outlineColor).toBe(style.color))
      measured[name] = ringClearance(press, next)
      if (next === 'f') {
        await expect([style.marginLeft, style.marginRight]).toEqual(['2px', '2px'])
        continue
      }
      // The full stop: the next thing after the press's last letter, with nothing between them, and inside the ring.
      const stopped = document.createRange()
      const stopNode = press.nextSibling as Text
      await expect(stopNode.data.startsWith('.'), name).toBe(true)
      stopped.setStart(stopNode, 0)
      stopped.setEnd(stopNode, 1)
      const lettered = document.createRange()
      lettered.selectNodeContents(press)
      const stop = stopped.getBoundingClientRect()
      const lastLetter = [...lettered.getClientRects()].at(-1)!
      await expect(Math.abs(stop.left - lastLetter.right), `${name}: from its last letter to the full stop`).toBeLessThan(0.1)
      await expect(Math.abs(stop.bottom - lastLetter.bottom), `${name}: on the same line`).toBeLessThan(1)
      // The stop's own ink is in the middle of its box: the ring's inner edge is past the ink.
      const innerEdge = press.getBoundingClientRect().right + Number.parseFloat(style.outlineOffset)
      await expect(innerEdge, `${name}: the ring goes round the full stop`).toBeGreaterThanOrEqual(stop.right - 0.5)
    }
    // The letters either side: each clear by at least half a pixel.
    const words = JSON.stringify(measured)
    for (const [name, [before, after]] of Object.entries(measured)) {
      await expect(before, `${name} before: ${words}`).toBeGreaterThanOrEqual(0.5)
      await expect(after, `${name} after: ${words}`).toBeGreaterThanOrEqual(0.5)
    }
    // "Event Waiver" then "for": a plain space and the 2px of room, not 4px (that measured about 3.9px).
    await expect(measured['Event Waiver']?.[1], `Event Waiver after: ${words}`).toBeLessThanOrEqual(2.5)
  },
}

/** Figma "New (incl Membership)" (960:21133): a guest buying a Core membership; its credit on their own place; the agreement. */
export const NewInclMembership: Story = {
  name: 'New (incl Membership)',
  args: { bag: WITH_MEMBERSHIP_BAG, quote: WITH_MEMBERSHIP_QUOTE, answer: withMembershipAnswer },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByText('Log in or create an account')
    await expect(canvas.getByRole('checkbox', { name: 'Membership credit' })).toBeChecked()
    await expect(canvas.getByText('1 used - 3/4 left this month')).toBeVisible()
    await expect(canvas.getByText(/I agree to pay £45 today and £45 monthly from 12 December until I cancel \(2-month minimum\)\./)).toBeVisible()
    // W90d3 (WQ181): the membership was in the bag already, so there is no "Add a membership or pass", as the frame
    // draws it (Contact, the session, Payment, Confirm); and the buyer's own name and date of birth are the session's
    // "You" fields alone, asked once.
    await expect(canvas.queryByRole('heading', { name: 'Add a Membership or pass' })).toBeNull()
    await expect(canvasElement.querySelector('[data-checkout-section="offer"]')).toBeNull()
    await expect(canvas.getAllByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })).toHaveLength(1)
    await expect(fakes().quotesAsked.at(-1)?.offerChosen).toBeUndefined()
  },
}

export const NewInclMembershipPhone: Story = { name: 'New (incl Membership), phone', args: NewInclMembership.args, globals: PHONE, play: NewInclMembership.play! }

/**
 * W90d3 (WQ181): a pass already in the bag (added from its own page) beside a session the customer attends: there is
 * no "Add a membership or pass". On Wayne's test (2 Dec) it showed, with the bag's pass preselected: the Worker's
 * rule showed the section for anything of the kind in the bag (server/rules/orders/checkout-quote.ts, `offerShown`).
 */
export const PassAlreadyInTheBag: Story = {
  name: 'A pass already in the bag: no “Add a membership or pass” (WQ181)',
  args: { ...NewAllSections.args, bag: [...ALL_SECTIONS_BAG, PASS_FROM_ITS_PAGE] },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    await expect(canvas.queryByRole('heading', { name: 'Add a Membership or pass' })).toBeNull()
    await expect(canvasElement.querySelector('[data-checkout-section="offer"]')).toBeNull()
    // The Worker was told of the pass, and never that it was chosen in the offer.
    const asked = fakes().quotesAsked.at(-1)
    await expect(asked?.sessionPass).toEqual({ sessionPass: 'pass-all-10' })
    await expect(asked?.offerChosen).toBeUndefined()
    for (const name of ['Delivery', 'Contrast Therapy Info', 'Aufguss Session with Henry', 'Payment']) await expect(canvas.getByRole('heading', { name })).toBeVisible()
  },
}

/**
 * W90d3 (WQ181): a membership chosen in the offer itself. Its line is marked as chosen there, the page tells the
 * Worker so, and the section stays (Figma's State=membership), so the choice can be changed or taken back. The buyer
 * attends the session, whose "You" fields hold their name and date of birth: the offer asks for neither again.
 */
export const ChosenInTheOffer: Story = {
  name: 'A membership chosen in the offer: the section stays, and can be taken back (WQ181)',
  args: NewAllSections.args,
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const select = await canvas.findByRole('combobox', { name: 'Add a Membership or pass' })
    await expect(select).toHaveValue('none')
    await userEvent.selectOptions(select, 'membership:plan-core-4')
    await waitFor(() => expect(bagStore.getState().items.find((item) => item.kind === 'membership')).toMatchObject({ membershipPlan: 'plan-core-4', billing: 'monthly', fromOffer: true }))
    await waitFor(() => expect(fakes().quotesAsked.at(-1)).toMatchObject({ offerChosen: true, membership: { membershipPlan: 'plan-core-4', billing: 'monthly' } }))
    const offer = canvasElement.querySelector('[data-checkout-section="offer"]') as HTMLElement
    await expect(offer).toBeVisible()
    await expect(within(offer).getByRole('combobox', { name: 'Add a Membership or pass' })).toHaveValue('membership:plan-core-4')
    await expect(within(offer).getByRole('radio', { name: /Monthly/ })).toBeChecked()
    // No second name and date of birth in the offer.
    await expect(within(offer).queryByRole('textbox')).toBeNull()
    // Yearly: still the choice made here.
    await userEvent.click(within(offer).getByRole('radio', { name: /Yearly/ }))
    await waitFor(() => expect(fakes().quotesAsked.at(-1)).toMatchObject({ offerChosen: true, membership: { billing: 'yearly' } }))
    await expect(canvasElement.querySelector('[data-checkout-section="offer"]')).not.toBeNull()
    // Taken back: "No Selection", and the page says nothing more of an offer chosen.
    await userEvent.selectOptions(within(offer).getByRole('combobox', { name: 'Add a Membership or pass' }), 'none')
    await waitFor(() => expect(bagStore.getState().items.some((item) => item.kind === 'membership')).toBe(false))
    await waitFor(() => expect(fakes().quotesAsked.at(-1)?.offerChosen).toBeUndefined())
    await expect(canvas.getByRole('combobox', { name: 'Add a Membership or pass' })).toHaveValue('none')
  },
}

// --- W90d7 (WQ182, and WQ181 whole). Not drawn (Wayne, 3 Dec: no frame; from the Contact section and the session's
// "You" fields as drawn, no new styles): a pass or membership bought with nothing the buyer attends. Their name and
// date of birth, only what is still owed, go in Contact under the email; "Add a membership or pass" never shows for
// one already in the bag.

const DATE_OF_BIRTH = 'Date of birth (DD/MM/YYYY)'

/** Contact on the page, once the quote has answered. */
const contactOf = async (canvas: Canvas) => (await canvas.findByRole('heading', { name: 'Contact' })).closest('section') as HTMLElement

/** No offer section, and nothing typed in it ever told to the Worker as chosen there. */
const noOffer = async (canvasElement: HTMLElement) => {
  await expect(canvasElement.querySelector('[data-checkout-section="offer"]')).toBeNull()
  await expect(fakes().quotesAsked.at(-1)?.offerChosen).toBeUndefined()
}

/** Signed in, the account holding a name but no date of birth (W89b's details). */
const NO_DATE_OF_BIRTH: CustomerDetails = { ...BOB, dateOfBirth: null }

export const PassAloneGuest: Story = {
  name: 'Not drawn: a pass alone, a guest: name and date of birth in Contact (WQ182)',
  args: { bag: PASS_ALONE_BAG, quote: passAloneAnswer({ mode: 'checkout' }), answer: passAloneAnswer },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await waitFor(() => expect(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH })).toBeVisible())
    await expect(contact).toHaveAttribute('data-state', 'if membership in bag')
    for (const name of ['Email', 'First name', 'Last name']) await expect(within(contact).getByRole('textbox', { name })).toBeVisible()
    // Asked here and nowhere else.
    await expect(canvas.getAllByRole('textbox', { name: DATE_OF_BIRTH })).toHaveLength(1)
    await expect(canvas.getAllByRole('textbox', { name: 'First name' })).toHaveLength(1)
    await noOffer(canvasElement)
  },
}

export const PassAloneGuestPhone: Story = { name: 'Not drawn: a pass alone, a guest, phone (WQ182)', args: PassAloneGuest.args, globals: PHONE, play: PassAloneGuest.play! }

export const MembershipAloneGuest: Story = {
  name: 'Not drawn: a membership alone, a guest: name and date of birth in Contact (WQ182)',
  args: { bag: MEMBERSHIP_ALONE_BAG, quote: membershipAloneAnswerFor('guest')({ mode: 'checkout' }), answer: membershipAloneAnswerFor('guest') },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await waitFor(() => expect(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH })).toBeVisible())
    for (const name of ['First name', 'Last name']) await expect(within(contact).getByRole('textbox', { name })).toBeVisible()
    await expect(canvas.getByText(/I agree to pay £45 today and £45 monthly/)).toBeVisible()
    await expect(canvas.getAllByRole('textbox', { name: DATE_OF_BIRTH })).toHaveLength(1)
    await noOffer(canvasElement)
  },
}

export const MembershipAloneGuestPhone: Story = { name: 'Not drawn: a membership alone, a guest, phone (WQ182)', args: MembershipAloneGuest.args, globals: PHONE, play: MembershipAloneGuest.play! }

export const PassAloneNoDateOfBirthHeld: Story = {
  name: 'Not drawn: a pass alone, signed in, no date of birth on the account: the date alone in Contact (WQ182)',
  args: { bag: PASS_ALONE_BAG, quote: passAloneAnswerFor('signed in, no date of birth')({ mode: 'checkout' }), answer: passAloneAnswerFor('signed in, no date of birth'), signedIn: true, details: NO_DATE_OF_BIRTH },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await waitFor(() => expect(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH })).toBeVisible())
    await expect(contact).toHaveAttribute('data-state', 'logged in')
    await expect(within(contact).getByText('Logged in as Bob')).toBeVisible()
    // The account holds their name: not asked.
    await expect(canvas.queryByRole('textbox', { name: 'First name' })).toBeNull()
    await noOffer(canvasElement)
    // Typed, it goes as the buyer's; the name is the account's.
    await userEvent.type(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH }), '02021990')
    await waitFor(() => expect(fakes().quotesAsked.at(-1)?.buyer).toEqual({ firstName: 'Bob', lastName: 'Test', dateOfBirth: '1990-02-02' }))
  },
}

export const PassAloneNoDateOfBirthHeldPhone: Story = { name: 'Not drawn: a pass alone, signed in, no date of birth on the account, phone (WQ182)', args: PassAloneNoDateOfBirthHeld.args, globals: PHONE, play: PassAloneNoDateOfBirthHeld.play! }

export const PassAloneAllHeld: Story = {
  name: 'A pass alone, signed in with a date of birth held: nothing more in Contact (WQ182)',
  args: { bag: PASS_ALONE_BAG, quote: passAloneAnswerFor('signed in, date of birth held')({ mode: 'checkout' }), answer: passAloneAnswerFor('signed in, date of birth held'), signedIn: true },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await canvas.findByRole('heading', { name: 'Payment' })
    await expect(within(contact).getByText('Logged in as Bob')).toBeVisible()
    await expect(within(contact).queryByRole('textbox')).toBeNull()
    await expect(canvasElement.querySelector('[data-checkout-buyer]')).toBeNull()
    await noOffer(canvasElement)
  },
}

export const PassAloneAllHeldPhone: Story = { name: 'A pass alone, signed in with a date of birth held, phone (WQ182)', args: PassAloneAllHeld.args, globals: PHONE, play: PassAloneAllHeld.play! }

export const PassBesideSessionAttended: Story = {
  name: 'A pass beside a session the guest attends: no new fields in Contact, the “You” fields as before (WQ182)',
  args: { bag: PASS_WITH_SESSION_BAG, quote: PASS_WITH_SESSION_QUOTE },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await canvas.findByRole('heading', { name: 'Payment' })
    await expect(within(contact).getAllByRole('textbox')).toHaveLength(1)
    await expect(within(contact).getByRole('textbox', { name: 'Email' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-checkout-buyer]')).toBeNull()
    // The session's own "You": name, email, date of birth, once.
    const session = canvasElement.querySelector<HTMLElement>('[data-checkout-section="session"]')
    await expect(session).not.toBeNull()
    await expect(within(session as HTMLElement).getByText('You')).toBeVisible()
    await expect(canvas.getAllByRole('textbox', { name: DATE_OF_BIRTH })).toHaveLength(1)
    await expect(within(session as HTMLElement).getByRole('textbox', { name: DATE_OF_BIRTH })).toBeVisible()
    await noOffer(canvasElement)
  },
}

export const PassBesideSessionAttendedPhone: Story = { name: 'A pass beside a session the guest attends, phone (WQ182)', args: PassBesideSessionAttended.args, globals: PHONE, play: PassBesideSessionAttended.play! }

/** Figma "New (Errors)" (975:6575): signed in, Pay pressed with problems: under each field and listed above Pay, each a link to its field. */
export const NewErrors: Story = {
  name: 'New (Errors)',
  args: {
    bag: WITH_MEMBERSHIP_BAG,
    quote: ERRORS_QUOTE,
    answer: withMembershipAnswer,
    signedIn: true,
    checked: true,
    initial: { credits: { membership: false, sessionPass: true, addOns: true }, agreed: { terms: false, safety: true, eventWaiver: false, membership: false }, parties: { 'line-session': { ...partyFor(undefined, 2), people: [bob, { ...NO_PERSON, firstName: 'Jim', lastName: 'Test', email: 'jim@gmail.com' }] } } },
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const notice = await canvas.findByRole('alert')
    await expect(notice).toHaveTextContent('Please check the following before you pay:')
    const link = canvas.getByRole('link', { name: 'Please confirm everyone else is 18 or over.' })
    await expect(canvas.getByRole('link', { name: 'Please accept the Terms & Conditions' })).toBeVisible()
    await userEvent.click(link)
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('checkbox', { name: 'I confirm that everyone attending this booking is 18 or over' })))
    await expect(canvas.getByText('Logged in as Bob')).toBeVisible()
    await expect(canvas.getAllByDisplayValue('Bob')[0]).toBeDisabled()
  },
}

export const NewErrorsPhone: Story = { name: 'New (Errors), phone', args: NewErrors.args, globals: PHONE }

/**
 * W90a3 (Wayne, 30 Nov): with smooth scrolling running (Lenis, as the site has it for a visitor without reduced motion),
 * a CheckoutNotice link glides to its field over the long duration on the one curve, the field clear of the header, and
 * focus goes in it. With reduced motion (no Lenis, as the stories above) it jumps there.
 */
export const NewErrorsGlide: Story = {
  name: 'New (Errors), a link glides to its field (W90a3)',
  args: { ...NewErrors.args, smooth: true },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await waitFor(() => expect(document.documentElement.classList.contains('lenis')).toBe(true))
    const lenis = running?.lenis
    if (!lenis) throw new Error('Lenis is not running in this story')
    const link = await canvas.findByRole('link', { name: 'Please confirm everyone else is 18 or over.' })
    // Down to the notice, as after pressing Pay.
    window.scrollTo(0, document.documentElement.scrollHeight)
    await waitFor(() => expect(link.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight))
    const asked: unknown[][] = []
    const scrollTo = lenis.scrollTo.bind(lenis)
    lenis.scrollTo = (target, options) => {
      asked.push([target, options?.duration, options?.easing, options?.offset])
      scrollTo(target, options)
    }
    await userEvent.click(link)
    lenis.scrollTo = scrollTo
    const field = canvas.getByRole('checkbox', { name: 'I confirm that everyone attending this booking is 18 or over' })
    await expect(field).toHaveFocus()
    const [target, duration, easing, offset] = asked.at(-1) ?? []
    await expect([target, duration, easing]).toEqual([field, DURATION_LONG, EASE_SMOOTH])
    // Room for the header (73px from 768px) and more: the field comes to the middle of the window.
    await expect(offset).toBeLessThan(-73)
    await waitFor(() => expect(field.getBoundingClientRect().top).toBeGreaterThan(73), { timeout: 3000 })
    await waitFor(() => expect(field.getBoundingClientRect().bottom).toBeLessThan(window.innerHeight), { timeout: 3000 })
  },
}

/** Figma "Member (Session)" (952:12767): a member, everything on credits: NOTHING LEFT TO PAY and Book now. */
export const MemberSession: Story = {
  name: 'Member (Session)',
  args: { bag: MEMBER_SESSION_BAG, quote: MEMBER_SESSION_QUOTE, answer: memberSessionAnswer, signedIn: true, initial: { parties: { 'line-session': { ...partyFor(undefined, 1), includeMessage: true } } } },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByText('Nothing left to pay')
    await expect(canvas.getByRole('button', { name: 'Book now' })).toBeVisible()
    await expect(canvas.getByRole('complementary', { name: 'Order Summary' })).toHaveTextContent('2 credits')
    // One person, the account holder: no 18+ tick.
    await expect(canvas.queryByRole('checkbox', { name: /18 or over/ })).toBeNull()
  },
}

export const MemberSessionPhone: Story = { name: 'Member (Session), phone', args: MemberSession.args, globals: PHONE }

/** Figma "Member (Session max public)" (960:21739): six places, the session's most: no Add a guest. */
export const MemberSessionMaxPublic: Story = {
  name: 'Member (Session max public)',
  args: { bag: MAX_PUBLIC_BAG, quote: MAX_PUBLIC_QUOTE, answer: maxPublicAnswer, signedIn: true },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByText('Guest 5')
    await expect(canvas.getByRole('complementary', { name: 'Order Summary' })).toHaveTextContent('2 credits + £75')
  },
}

export const MemberSessionMaxPublicPhone: Story = { name: 'Member (Session max public), phone', args: MemberSessionMaxPublic.args, globals: PHONE }

/**
 * W90a3 (Wayne, 30 Nov): a member with a pass too unticked both kinds and his place was still on a credit. The pass,
 * beside the membership that took the place, was drawn greyed and empty as if unticked, so unticking the membership put
 * the place on it. Now each row the Worker says could cover the place is drawn ticked, and unticking both prices it.
 * The answer here follows the ticks the page sends, as the Worker's does.
 */
export const MemberWithPassUntickBoth: Story = {
  name: 'Member with a pass: both credits unticked (W90a3)',
  args: {
    bag: MEMBER_WITH_PASS_BAG,
    quote: memberWithPassQuote({ membership: true, sessionPass: true }),
    answer: (input) => memberWithPassQuote({ membership: input.credits?.membership ?? true, sessionPass: input.credits?.sessionPass ?? true }),
    signedIn: true,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const summary = await canvas.findByRole('complementary', { name: 'Order Summary' })
    const membership = await canvas.findByRole('checkbox', { name: 'Membership credit' })
    const pass = canvas.getByRole('checkbox', { name: 'Session pass' })
    // The pass covers nothing yet, but would: it is drawn ticked, and can be unticked.
    await expect([(membership as HTMLInputElement).checked, (pass as HTMLInputElement).checked, pass.hasAttribute('disabled')]).toEqual([true, true, false])
    await expect(summary).toHaveTextContent('You 1 credit')
    await userEvent.click(membership)
    await waitFor(() => expect(canvas.getByText('1 used - 1/5 left')).toBeVisible(), { timeout: 3000 })
    await userEvent.click(pass)
    await waitFor(() => expect(summary).toHaveTextContent('1 person - £15'), { timeout: 3000 })
    await expect(summary).not.toHaveTextContent('You 1 credit')
    await expect(summary).not.toHaveTextContent('Session credits')
    await expect([(membership as HTMLInputElement).checked, (pass as HTMLInputElement).checked]).toEqual([false, false])
  },
}

/** Figma "Account holder (Merch)" (952:14145): collect; a discount code and a gift card; store credit with its stepper; the saved card. */
export const AccountHolderMerch: Story = {
  name: 'Account holder (Merch)',
  args: { bag: MERCH_BAG, quote: MERCH_QUOTE, answer: merchAnswer, signedIn: true, initial: { deliveryMethod: 'collect', storeCredit: { on: true, amount: '12.00' }, codes: ['WELCOME10', 'PWC-7H3KPKDS'] } },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByText('You can pick up your order any time from:')
    await expect(canvas.getByText('Gift card ••••PKDS: £20 used - £30 left on this card')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Remove WELCOME10' })).toBeVisible()
    await expect(canvas.getByText('£8.50 remaining to pay')).toBeVisible()
    await expect(canvas.getByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await expect(canvas.getByRole('complementary', { name: 'Order Summary' })).toHaveTextContent('−£12')
  },
}

export const AccountHolderMerchPhone: Story = { name: 'Account holder (Merch), phone', args: AccountHolderMerch.args, globals: PHONE }

/** WQ140: a guest's email already on file: the code is sent and asked for in place in Contact, the bag kept. */
export const EmailOnFile: Story = {
  name: 'Email on file (WQ140)',
  args: { bag: ALL_SECTIONS_BAG, quote: ALL_SECTIONS_QUOTE },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const [email] = await canvas.findAllByRole('textbox', { name: 'Email' })
    if (!email) throw new Error('No email field')
    await userEvent.type(email, 'bob@gmail.com')
    await userEvent.tab()
    await canvas.findByText("This email already has an account. We've sent a 6-digit code to it. Enter it to carry on.")
    await expect(canvas.getByText('Sent to bob@gmail.com')).toBeVisible()
    await expect(canvas.getByRole('group', { name: 'Sign-in code' })).toBeVisible()
    // W90d8 follow-up (Wayne, 4 Dec): Tab from the email lands on its ⓘ, which goes with the field as the code takes its
    // place: focus fell to the page body, so it is taken to the code's first field (until now it was simply lost).
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('textbox', { name: 'Digit 1 of 6' })))
    await expect(document.body.contains(document.activeElement)).toBe(true)
  },
}

/**
 * W90d8 follow-up (Wayne, 4 Dec): the email field left for something that stays on the page (here the news tick,
 * clicked): focus stays where the customer put it, and the code is asked in Contact without taking them there.
 */
export const EmailOnFileFocusMovedOn: Story = {
  name: 'Email on file, the field left for the news tick: focus stays there (W90d8 follow-up)',
  args: EmailOnFile.args,
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const [email] = await canvas.findAllByRole('textbox', { name: 'Email' })
    if (!email) throw new Error('No email field')
    await userEvent.type(email, 'bob@gmail.com')
    const news = canvas.getByRole('checkbox', { name: 'Email me with news and offers' })
    await userEvent.click(news)
    await canvas.findByText("This email already has an account. We've sent a 6-digit code to it. Enter it to carry on.")
    // Once the check has wholly ended (Resend code pressable), and a moment more for any drawing after it.
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Resend code' })).not.toBeDisabled())
    await pause(300)
    await expect(document.activeElement).toBe(news)
    await expect(news).toBeChecked()
  },
}

/** Pay with nothing filled in: every problem listed above Pay, the page's own (the email, the ticks) with the Worker's. */
export const PayPressedEmpty: Story = {
  name: 'Pay pressed, nothing filled in',
  args: { bag: [MERCH_BAG[0] as BagItem], quote: { ...MERCH_QUOTE, checkout: { ...MERCH_QUOTE.checkout!, codes: [], storeCredit: null, savedCard: null, toPay: '45.00' } } },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    await expect(notice).toHaveTextContent('Enter an email address.')
    await expect(notice).toHaveTextContent('Please accept the Terms & Conditions')
  },
}

// --- W90b: paying, with Stripe and the Worker's order routes faked (sample-payment.ts). The page is the real one: its
// press with a key and Turnstile's token, Stripe's fields in the boxes, the wallet's button in Pay Now's place, the
// Worker asked how the payment ended, the bag emptied only when it is paid.

type Canvas = Parameters<NonNullable<Story['play']>>[0]['canvas']

/** A T-shirt to collect: £45 for the card, a guest with a new email, the page's own fields filled and the Terms ticked. */
const TEE_QUOTE: BagQuoteOutput = { ...MERCH_QUOTE, totals: { ...MERCH_QUOTE.totals, promoDiscount: '0.00', total: '45.00' }, checkout: { ...MERCH_QUOTE.checkout!, codes: [], storeCredit: null, savedCard: null, giftCardsUsed: '0.00', toPay: '45.00' } }
const TEE_BAG: BagItem[] = [MERCH_BAG[0] as BagItem]
const READY_TO_PAY: Partial<CheckoutFields> = { email: 'sam@example.com', deliveryMethod: 'collect', cardName: 'Sam Test', cardPostcode: 'HX7 8SW', agreed: { terms: true, safety: false, eventWaiver: false, membership: false } }

/** The order placed and waiting for its payment (a guest's, with its link token). */
const AWAITING_PAYMENT = placed({ orderId: 'order-1', status: 'pending_payment', token: 'guest-token-1', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: false } })
/** The Worker's own words (server/rules/orders/website-words.ts). */
const NOT_PAID = "Your bank didn't confirm the payment, so nothing has been charged. Please try again or use another card."
const STILL_CONFIRMING = "Your payment is still being confirmed. We'll email you as soon as it's done. You won't be charged twice."
/** W90b2 (S5): a guest's link token goes after `#`, which never leaves the browser. */
const CONFIRMATION = ['/checkout/confirmation/order-1#token=guest-token-1', { transitionTypes: ['page'] }] as const
/** The T-shirt's line in the bag: the one line the T-shirt's order holds (W90b2, item 15). */
const TEE_LINE = (MERCH_BAG[0] as BagItem).lineId
/** What an earlier visit left in this browser: a guest's order awaiting its payment, for the T-shirt. */
const KEPT_ATTEMPT = (): Map<string, string> => keptAttempt({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: 'guest-token-9', lines: [TEE_LINE] })

const typeCard = async (canvas: Canvas, number = '4242 4242 4242 4242') => {
  await userEvent.type(await canvas.findByRole('textbox', { name: 'Card number' }), number)
  await userEvent.type(canvas.getByRole('textbox', { name: 'Expiry (MM/YY)' }), '12 / 34')
  await userEvent.type(canvas.getByRole('textbox', { name: 'Security code' }), '123')
}

/** A T-shirt's card that the bank refuses. */
const CARD_DECLINED_ARGS: Frame = { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, initial: READY_TO_PAY, stripe: () => fakeStripe({ card: { cardWords: 'Your card was declined.' } }), orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] }) }

/** Paid by card: the press goes with its key and Turnstile's token, Stripe confirms the card, settle says paid, the bag is emptied and the page goes to the confirmation. */
export const PayByCardPaid: Story = {
  name: 'Pay by card: paid, the bag emptied (W90b)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, initial: READY_TO_PAY, orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('paid')] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    await expect(bagStore.getState().items).toEqual([])
    // The bag emptied because it was paid for is not an empty bag to go home for.
    await expect(getRouter().replace).not.toHaveBeenCalled()
    const { orders, stripe } = fakes()
    const [order, settle] = orders.sent
    await expect([order?.address, settle?.address]).toEqual(['/api/v1/shop/orders', '/api/v1/shop/orders/order-1/settle'])
    await expect(order?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    await expect(order?.headers['turnstile-token']).toBeTruthy()
    // The card's own two fields go to Stripe with the card; the order holds nothing of the card.
    await expect(stripe.asked).toEqual(['card payment Sam Test HX7 8SW'])
    await expect(order?.body).not.toMatch(/4242|Sam Test/)
    // The guest's token goes in settle's body, never its address; the attempt is let go once paid.
    await expect(settle?.body).toBe(JSON.stringify({ token: 'guest-token-1' }))
    await expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
  },
}

/**
 * W106: the checkout as Google Analytics is told of it: each step once, in order, with what is in the bag and the Worker's
 * total, and the order noted as this browser's for its purchase. Nothing typed is sent, nor the order's id.
 */
export const AnalyticsOfAPaidOrder: Story = {
  name: 'W106: paid by card, each step sent once',
  args: PayByCardPaid.args,
  globals: DESKTOP,
  beforeEach: () => {
    window.localStorage.removeItem(PURCHASES_KEY)
    return listenToAnalytics()
  },
  play: async ({ canvas }) => {
    try {
      await typeCard(canvas)
      await waitFor(() => expect(heardNames()).toContain('add_payment_info'))
      await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
      await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
      // The email was in the field already, so here it is checked only as Pay is pressed: after the card, not before it.
      await expect(heardNames()).toEqual(['begin_checkout', 'add_payment_info', 'checkout_contact_done', 'pay_pressed'])
      const tee = { item_id: 'product-tee-brown', item_name: 'The Paddock T-Shirt', item_category: 'shop', item_variant: 'Medium', price: 45, quantity: 1 }
      await expect(heardEvents('begin_checkout')).toEqual([{ name: 'begin_checkout', currency: 'GBP', value: 45, items: [tee], journey: 'shop' }])
      await expect(heardEvents('checkout_contact_done')).toEqual([{ name: 'checkout_contact_done', contact: 'guest', journey: 'shop' }])
      await expect(heardEvents('add_payment_info')).toEqual([{ name: 'add_payment_info', currency: 'GBP', value: 45, items: [tee], payment_type: 'card', journey: 'shop' }])
      await expect(heardEvents('pay_pressed')).toEqual([{ name: 'pay_pressed', currency: 'GBP', value: 45, payment_type: 'card', journey: 'shop' }])
      await expect(JSON.parse(window.localStorage.getItem(PURCHASES_KEY) ?? '[]')).toEqual([['order-1', 'placed']])
      await expect(heardText()).not.toMatch(/sam|example\.com|HX7|4242|order-1|PAD-/i)
    } finally {
      window.localStorage.removeItem(PURCHASES_KEY)
    }
  },
}

/** W109: the same for a visitor who allows both: the Meta Pixel's two steps, each once, and Google Analytics' own as before. */
export const MetaOfAPaidOrder: Story = {
  name: 'W109: paid by card, the Meta Pixel’s two steps',
  args: PayByCardPaid.args,
  globals: DESKTOP,
  beforeEach: () => {
    window.localStorage.removeItem(PURCHASES_KEY)
    return listenToAnalytics(true, true)
  },
  play: async ({ canvas }) => {
    try {
      await typeCard(canvas)
      await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
      await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
      await expect(heardByMeta()).toEqual([
        { name: 'InitiateCheckout', params: { value: 45, currency: 'GBP', num_items: 1, content_ids: ['product-tee-brown'] } },
        { name: 'AddPaymentInfo', params: { value: 45, currency: 'GBP' } },
      ])
      await expect(heardNames()).toEqual(['begin_checkout', 'add_payment_info', 'checkout_contact_done', 'pay_pressed'])
    } finally {
      window.localStorage.removeItem(PURCHASES_KEY)
    }
  },
}

/** W106: a card the bank refuses: a reason code, never the bank's words, and no purchase to report. */
export const AnalyticsOfADeclinedCard: Story = {
  name: 'W106: a card refused, sent as a reason code',
  args: CARD_DECLINED_ARGS,
  globals: DESKTOP,
  beforeEach: () => {
    window.localStorage.removeItem(PURCHASES_KEY)
    return listenToAnalytics()
  },
  play: async ({ canvas }) => {
    await typeCard(canvas, '4000 0000 0000 0002')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(heardEvents('payment_failed')).toEqual([{ name: 'payment_failed', reason: 'card_refused', journey: 'shop' }]))
    await expect(heardText()).not.toContain('declined')
    await expect(window.localStorage.getItem(PURCHASES_KEY)).toBeNull()
  },
}

/** W106: something posted, people coming and a membership offered: the steps only such a bag has. */
export const AnalyticsOfEverySection: Story = {
  name: 'W106: delivery and the offer, sent as steps',
  args: NewAllSections.args,
  globals: DESKTOP,
  beforeEach: () => listenToAnalytics(),
  play: async ({ canvas }) => {
    await canvas.findByRole('button', { name: 'Pay Now' })
    await waitFor(() => expect(heardNames()).toEqual(['begin_checkout', 'add_shipping_info', 'membership_offer_shown']))
    await expect(heardEvents('add_shipping_info')[0]).toMatchObject({ shipping_tier: 'standard', currency: 'GBP', journey: 'session' })
    await expect(heardEvents('membership_offer_shown')).toEqual([{ name: 'membership_offer_shown', journey: 'session' }])
    await expect(heardText()).not.toMatch(/Market|HX7|Hebden/)
  },
}

/** The pass's order, placed and waiting for its card payment (a guest's, with its link token). */
const PASS_AWAITING_PAYMENT = placed({ orderId: 'order-1', status: 'pending_payment', token: 'guest-token-1', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '175.00', savedCard: false } })

/**
 * W90d7 (WQ182): what the buyer types in Contact is what Pay sends as `buyer`, as before (the order body is the
 * quote's input: lib/checkout/form.ts `checkoutInput`, lib/checkout/place-order.ts).
 */
export const ContactBuyerSentByPay: Story = {
  name: 'A pass alone, a guest: Pay sends the name and date of birth typed in Contact as the buyer (WQ182)',
  args: {
    ...PassAloneGuest.args,
    newEmail: true,
    initial: READY_TO_PAY,
    orders: () => fakeOrders({ order: [PASS_AWAITING_PAYMENT], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await userEvent.type(await within(contact).findByRole('textbox', { name: 'First name' }), 'Ann')
    await userEvent.type(within(contact).getByRole('textbox', { name: 'Last name' }), 'New')
    await userEvent.type(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH }), '02021990')
    await waitFor(() => expect(fakes().quotesAsked.at(-1)?.buyer).toEqual({ firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' }))
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    const [order] = fakes().orders.sent
    await expect(order?.address).toBe('/api/v1/shop/orders')
    const body = JSON.parse(order?.body ?? '{}') as { buyer?: unknown; sessionPass?: unknown }
    await expect(body.buyer).toEqual({ firstName: 'Ann', lastName: 'New', dateOfBirth: '1990-02-02' })
    await expect(body.sessionPass).toEqual({ sessionPass: 'pass-all-10' })
  },
}

/** W90d7 (WQ182): a date of birth under 18 in Contact is refused on the page, in the Worker's words, and nothing is sent. */
export const ContactBuyerUnder18: Story = {
  name: 'A pass alone, a guest under 18: refused in Contact in the existing words, nothing placed (WQ182)',
  args: { ...PassAloneGuest.args, newEmail: true, initial: { ...READY_TO_PAY, buyer: { ...NO_PERSON, firstName: 'Kid', lastName: 'Young' } }, orders: () => fakeOrders({ order: [PASS_AWAITING_PAYMENT] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await userEvent.type(await within(contact).findByRole('textbox', { name: DATE_OF_BIRTH }), '01012012')
    await waitFor(() => expect(fakes().quotesAsked.at(-1)?.buyer?.dateOfBirth).toBe('2012-01-01'))
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    const link = within(notice).getByRole('link', { name: BUYER_WORDS.under18 })
    // Under the field too, and the link goes to it.
    await expect(within(contact).getByText(BUYER_WORDS.under18)).toBeVisible()
    await userEvent.click(link)
    await waitFor(() => expect(document.activeElement).toBe(within(contact).getByRole('textbox', { name: DATE_OF_BIRTH })))
    await expect(fakes().orders.sent).toEqual([])
  },
}

/** WQ174 (Wayne, 2 Dec): what the notice above Pay says once the bank has refused the card (Stripe's own line is under the card's fields). */
const CARD_REFUSED = 'Nothing has been charged. Please try again or use another card.'

/**
 * A card the bank refuses: Stripe's own words under the card's fields, nothing held, the bag kept. W90d2 (WQ174): the
 * notice above Pay then says only that nothing was charged, not the Worker's "Your bank didn't confirm the payment…",
 * which is for a 3D Secure check that wasn't completed (the next story but one).
 */
export const CardDeclined: Story = {
  name: 'Card declined: the bank’s words under the card, “Nothing has been charged” above Pay (W90b, WQ174)',
  args: CARD_DECLINED_ARGS,
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await typeCard(canvas, '4000 0000 0000 0002')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    // The whole of the notice is WQ174's sentence: the Worker's words for a payment that wasn't made are not shown.
    await waitFor(() => expect(notice.textContent).toBe(CARD_REFUSED))
    await expect(notice).toHaveAttribute('data-checkout-notice', 'payment not confirmed')
    await expect(canvas.queryByText(/didn['’]t confirm/)).toBeNull()
    // Stripe's line stays where it was: under the card's last field.
    const line = canvas.getByText('Your card was declined.')
    await expect(line).toBeVisible()
    await expect(line).toHaveAttribute('data-card-words')
    await expect(canvasElement.querySelector('[data-checkout-card-fields]')?.contains(line)).toBe(true)
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(fakes().orders.kept.size).toBe(0)
    await expect(getRouter().push).not.toHaveBeenCalled()
    // Pay can be pressed again: the next press is a new order.
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).not.toHaveAttribute('aria-busy')
  },
}

/** The card's fields: Stripe's own words as soon as what is typed is wrong; what is missing once Pay is pressed, each a link to its field. Nothing is sent. */
export const CardFieldErrors: Story = {
  name: 'Card fields: Stripe’s words, and what is missing (W90b)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, initial: { ...READY_TO_PAY, cardName: '', cardPostcode: '' }, orders: () => fakeOrders({ order: [AWAITING_PAYMENT] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await userEvent.type(await canvas.findByRole('textbox', { name: 'Card number' }), '0000 0000 0000 0000')
    await userEvent.tab()
    await expect(await canvas.findByText('Your card number is invalid.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    for (const words of ['Your card number is invalid.', 'Enter your card’s expiry date.', 'Enter your card’s security code.', 'Enter the name on your card.', 'Enter your card’s postcode.']) await expect(notice).toHaveTextContent(words)
    // A link goes to its field: focus lands in Stripe's own field through its box.
    await userEvent.click(canvas.getByRole('link', { name: 'Enter your card’s expiry date.' }))
    await waitFor(() => expect(document.activeElement).toBe(canvas.getByRole('textbox', { name: 'Expiry (MM/YY)' })))
    await expect(fakes().orders.sent).toHaveLength(0)
  },
}

/**
 * 3D Secure given up: Stripe has no words of the card's own; the Worker says the payment wasn't confirmed, and nothing
 * is held. WQ174: these are the only words that keep "Your bank didn't confirm the payment…".
 */
export const ThreeDSecureCancelled: Story = {
  name: '3D Secure not completed: “Your bank didn’t confirm the payment”, nothing held (W90b, WQ174)',
  args: { ...PayByCardPaid.args, orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await typeCard(canvas, '4000 0027 6000 3184')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    await waitFor(() => expect(notice.textContent).toBe(NOT_PAID))
    await expect(canvasElement.querySelector('[data-card-words]')).toBeNull()
    await expect(canvas.queryByText('Your card was declined.')).toBeNull()
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(fakes().orders.kept.size).toBe(0)
  },
}

/** Still being confirmed (W89a plan L21): asked again every 2 seconds for 30, then the page says so and goes to the confirmation; the bag and the attempt are kept. */
export const StillConfirming: Story = {
  name: 'Still being confirmed after 30 seconds (W90b)',
  args: { ...PayByCardPaid.args, orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('pending', STILL_CONFIRMING)] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    await expect(canvas.getByRole('alert')).toHaveTextContent(STILL_CONFIRMING)
    const { orders } = fakes()
    // At once, then every 2 seconds up to 30: sixteen asks.
    await expect(orders.sent.filter((request) => request.address.endsWith('/settle'))).toHaveLength(16)
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  },
}

const FIFTY_QUOTE: BagQuoteOutput = { ...TEE_QUOTE, totals: { ...TEE_QUOTE.totals, subtotal: '50.00', total: '50.00' }, checkout: { ...TEE_QUOTE.checkout!, toPay: '50.00' } }

/** The total changed at Pay: Figma's notice with the new total, the summary asked again, and the next press a new key with the new figures. */
export const TotalChanged: Story = {
  name: 'Total changed at Pay (W90b)',
  args: {
    ...PayByCardPaid.args,
    // The price went up between the page's quote and Pay: the Worker's answer once the order has been refused.
    answer: () => (fakes().orders.sent.length > 0 ? FIFTY_QUOTE : TEE_QUOTE),
    orders: () =>
      fakeOrders({
        order: [refusedWith(409, { reason: 'total_changed', message: 'The total for your order has changed to £50.00 since you opened checkout. Nothing has been charged. Please check your order and press Pay now again.', amountDue: '50.00', toPay: '50.00' })],
      }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas)
    const summary = canvas.getByRole('complementary', { name: 'Order Summary' })
    await expect(summary).toHaveTextContent('£45')
    // W90b2 (item 12): the quote is asked once on opening, so only the ask the refusal brings can show the new figures
    // (W90b asked a second time 300 ms after the first answer, and this story had to let that land first).
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('The total for your order has changed to £50 since you opened checkout. Nothing has been charged. Please check your order and press Pay now again.'))
    await waitFor(() => expect(summary).toHaveTextContent('£50'))
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const { orders } = fakes()
    await waitFor(() => expect(orders.sent).toHaveLength(2))
    const [first, second] = orders.sent
    await expect(second?.headers['idempotency-key']).not.toBe(first?.headers['idempotency-key'])
    await expect([JSON.parse(first?.body ?? '{}').confirmed.toPay, JSON.parse(second?.body ?? '{}').confirmed.toPay]).toEqual(['45.00', '50.00'])
    await expect(bagStore.getState().items).toHaveLength(1)
  },
}

// --- W90d2 (WQ175; Wayne, 2 Dec): a wallet the device can't pay with is not drawn at all (W90b greyed it, with a line
// saying so). Only what Stripe has said is here is offered, so nothing is drawn and then taken away.

/** The ways to pay as the page now draws them: each radio's value, in order. */
const waysToPay = (canvasElement: HTMLElement): string[] => [...canvasElement.querySelectorAll<HTMLInputElement>('[data-checkout-methods] input[type="radio"]')].map((radio) => radio.value)

/** Lets Stripe's answers about the device land (the fake's come at once; the page then draws again). */
const stripeHasSaid = () => new Promise((soon) => setTimeout(soon, 150))

/**
 * W90d3: a wallet's own button (the fake's), once its wallet is the way to pay and the button is in Pay Now's place.
 * Both wallets' buttons are in the page from the moment a card is asked for, unseen and out of reach until chosen, so
 * a button is looked for in the place that is on show, never by its name alone.
 */
const walletButton = (canvasElement: HTMLElement, wallet: 'apple_pay' | 'google_pay'): Promise<HTMLElement> =>
  waitFor(() => {
    const button = canvasElement.querySelector<HTMLElement>(`[data-wallet-button="${wallet}"][data-wallet-chosen] [data-fake-wallet="${wallet}"]`)
    if (!button) throw new Error(`${wallet}: its button is not in Pay Now's place`)
    return button
  })

/**
 * A wallet's button as it is kept until its wallet is chosen: in the page, unseen, a pixel high, out of reach, and at
 * the top of the window however far down the page Pay is (a browser draws a frame from another site only while it is
 * in the window, and Stripe's frame has no size until it is drawn: so the button can say it is drawn before anyone
 * has scrolled to Pay).
 */
const keptUnseen = async (canvasElement: HTMLElement, wallet: 'apple_pay' | 'google_pay') => {
  const holder = canvasElement.querySelector<HTMLElement>(`[data-wallet-button="${wallet}"]`) as HTMLElement
  await expect(holder).not.toBeNull()
  await expect(holder).not.toHaveAttribute('data-wallet-chosen')
  await expect(holder.inert).toBe(true)
  await expect(holder).not.toBeVisible()
  const place = holder.getBoundingClientRect()
  await expect([getComputedStyle(holder).position, Math.round(place.top), Math.round(place.height), place.width > 0, place.left]).toEqual(['fixed', 0, 1, true, 0])
}

/** The chosen wallet's button is in Pay's place, as wide as it and Pay Now's height. */
const inPaysPlace = async (canvasElement: HTMLElement, wallet: 'apple_pay' | 'google_pay') => {
  const holder = canvasElement.querySelector<HTMLElement>(`[data-wallet-button="${wallet}"][data-wallet-chosen]`) as HTMLElement
  const place = canvasElement.querySelector<HTMLElement>('[data-checkout-pay-place]') as HTMLElement
  await expect(place.contains(holder)).toBe(true)
  await expect([getComputedStyle(holder).position, Math.round(holder.getBoundingClientRect().height), Math.round(holder.getBoundingClientRect().width), holder.inert]).toEqual(['static', 40, Math.round(place.getBoundingClientRect().width), false])
}

/**
 * A device with neither wallet, a customer with a saved card: two choices, Saved Card and New Card, with no greyed
 * wallet and no line about the device; the saved card stays the way to pay.
 */
export const NeitherWalletSavedCard: Story = {
  name: 'Neither wallet on this device, a saved card: Saved Card and New Card (WQ175)',
  args: { bag: MAX_PUBLIC_BAG, quote: MAX_PUBLIC_QUOTE, answer: maxPublicAnswer, signedIn: true, stripe: () => fakeStripe({ wallets: { applePay: false, googlePay: false } }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await stripeHasSaid()
    await expect(waysToPay(canvasElement)).toEqual(['saved_card', 'card'])
    await expect(canvas.getByRole('radio', { name: 'New Card' })).not.toBeChecked()
    await expect(canvas.queryByText(/available on this device/)).toBeNull()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    // New Card can be chosen, and its fields then show.
    await userEvent.click(canvas.getByText('New Card', { selector: 'span' }))
    await expect(await canvas.findByRole('textbox', { name: 'Card number' })).toBeVisible()
    await expect(waysToPay(canvasElement)).toEqual(['saved_card', 'card'])
  },
}

export const NeitherWalletSavedCardPhone: Story = { name: 'Neither wallet on this device, a saved card, phone (WQ175)', args: NeitherWalletSavedCard.args, globals: PHONE, play: NeitherWalletSavedCard.play! }

/**
 * A device with neither wallet and no saved card: there is nothing to choose, so no choice is drawn and the card's
 * fields come straight after "All payments are secure and encrypted.". The card is the way to pay, and pays.
 */
export const NeitherWalletNoSavedCard: Story = {
  name: 'Neither wallet on this device, no saved card: the card fields straight away (WQ175)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ wallets: { applePay: false, googlePay: false } }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    await stripeHasSaid()
    await expect(waysToPay(canvasElement)).toEqual([])
    await expect(canvasElement.querySelector('[data-checkout-methods]')).toHaveAttribute('data-checkout-choice', 'none')
    await expect(canvasElement.querySelector('[data-checkout-methods]')).not.toHaveAttribute('role')
    await expect(canvas.queryByText(/available on this device/)).toBeNull()
    // The fields are 16px under the note: the section's own gap, with no row between them.
    const note = canvas.getByText('All payments are secure and encrypted.')
    const fields = canvasElement.querySelector('[data-checkout-card-fields]') as HTMLElement
    await expect(Math.round(fields.getBoundingClientRect().top - note.getBoundingClientRect().bottom)).toBe(16)
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    await expect(fakes().stripe.asked).toEqual(['card payment Sam Test HX7 8SW'])
    await expect(JSON.parse(fakes().orders.sent[0]?.body ?? '{}').payWith).toBe('card')
  },
}

export const NeitherWalletNoSavedCardPhone: Story = { name: 'Neither wallet on this device, no saved card, phone (WQ175)', args: NeitherWalletNoSavedCard.args, globals: PHONE, play: NeitherWalletNoSavedCard.play! }

/** One wallet only (Google Pay, say, in Chrome): Card and that wallet, and no trace of the other. */
export const OneWalletOnly: Story = {
  name: 'One wallet on this device: Card and that wallet only (WQ175)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ wallets: { applePay: false, googlePay: true } }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('radio', { name: 'Google Pay' })
    await expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay'])
    await expect(canvas.queryByText('Apple Pay')).toBeNull()
    // Chosen, its own button takes Pay Now's place, as before.
    await userEvent.click(canvas.getByText('Google Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'google_pay')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
  },
}

/**
 * Until a wallet's own button has said its wallet can be used here, the wallet is not offered: a wallet is never drawn
 * and then taken away. W90d3: both buttons are in the page already, unseen, and here neither ever says anything.
 */
export const WalletsNotOfferedUntilStripeSays: Story = {
  name: 'No wallet is offered until its own button has said it is here (WQ175, W90d3)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ silent: ['apple_pay', 'google_pay'] }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    await stripeHasSaid()
    await expect(waysToPay(canvasElement)).toEqual([])
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    // Each wallet's button has been made, once, and is kept unseen: it is the one that will be asked.
    await expect(fakes().stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
    await keptUnseen(canvasElement, 'apple_pay')
    await keptUnseen(canvasElement, 'google_pay')
  },
}

/**
 * W90d3: a wallet is offered once its own button says its wallet can be used here, and no sooner; and choosing it shows
 * that very button in Pay Now's place. Nothing is made again for the choice, so there is no second button to fail (the
 * fault on Wayne's iPhone: the wallet was offered on another element's word, and the button made when it was chosen
 * drew nothing). The button is told when it is the one on show: only then is it ever given up on for drawing nothing.
 */
export const WalletOfferedByItsOwnButton: Story = {
  name: 'A wallet is offered once its own button says so, and choosing it shows that same button (W90d3)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ saysAfterMs: 500 }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    // The buttons are in the page and have said nothing yet: no wallet is offered, and Pay Now is there.
    await expect(waysToPay(canvasElement)).toEqual([])
    const made = canvasElement.querySelector<HTMLElement>('[data-fake-wallet="apple_pay"]')
    await expect(made).not.toBeNull()
    await keptUnseen(canvasElement, 'apple_pay')
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    // Each says it is here: now both are offered, and a card is still the way to pay.
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'apple_pay', 'google_pay']))
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    await keptUnseen(canvasElement, 'apple_pay')
    // Neither is the button on show yet, and each is told so.
    const onShow = () => [fakes().stripe.onShow('apple_pay'), fakes().stripe.onShow('google_pay')]
    await expect(onShow()).toEqual([false, false])
    await userEvent.click(canvas.getByText('Apple Pay', { selector: 'span' }))
    const button = await walletButton(canvasElement, 'apple_pay')
    await waitFor(() => expect(onShow()).toEqual([true, false]))
    // The very button that answered, now on show at Pay Now's size.
    await expect(button).toBe(made)
    await expect(fakes().stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
    await expect(button).toBeVisible()
    await expect(Math.round(button.getBoundingClientRect().height)).toBe(40)
    await inPaysPlace(canvasElement, 'apple_pay')
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
    await expect(canvas.getByText('Pay with Apple Pay using the button below')).toBeVisible()
    // The other wallet's button stays unseen, and back it goes when the choice moves on.
    await keptUnseen(canvasElement, 'google_pay')
    await userEvent.click(canvas.getByText('Google Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'google_pay')).toBeVisible()
    await keptUnseen(canvasElement, 'apple_pay')
    await waitFor(() => expect(onShow()).toEqual([false, true]))
    await expect(fakes().stripe.made).toEqual({ apple_pay: 1, google_pay: 1 })
  },
}

export const WalletOfferedByItsOwnButtonPhone: Story = { name: 'A wallet is offered once its own button says so, phone (W90d3)', args: WalletOfferedByItsOwnButton.args, globals: PHONE, play: WalletOfferedByItsOwnButton.play! }

const sam = { ...NO_PERSON, firstName: 'Sam', lastName: 'Test' }

/**
 * WQ128: with Apple Pay chosen, Pay Now's place is the wallet's own button. Pressing it checks the page as Pay Now does;
 * with a membership the sheet is asked for a recurring payment (W89d); the order is a card's to the Worker, and never
 * asks for the card to be saved by the "Save this card" tick.
 */
export const ApplePayWithMembership: Story = {
  name: 'Apple Pay in Pay Now’s place, with a membership (W90b)',
  args: {
    bag: WITH_MEMBERSHIP_BAG,
    quote: WITH_MEMBERSHIP_QUOTE,
    answer: withMembershipAnswer,
    newEmail: true,
    initial: {
      email: 'sam@example.com',
      payWith: 'apple_pay',
      saveCard: true,
      buyer: { ...sam, dateOfBirth: '01/01/1990' },
      agreed: { terms: true, safety: true, eventWaiver: false, membership: true },
      parties: { 'line-session': { ...partyFor(undefined, 2), over18: true, people: [{ ...sam, dateOfBirth: '01/01/1990' }, { ...NO_PERSON, firstName: 'Jim', lastName: 'Test', email: 'jim@example.com' }] } },
    },
    orders: () => fakeOrders({ order: [placed({ orderId: 'order-1', status: 'pending_payment', token: 'guest-token-1', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '63.00', savedCard: false } })], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const button = await walletButton(canvasElement, 'apple_pay')
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
    await expect(canvas.getByText('Pay with Apple Pay using the button below')).toBeVisible()
    // Pay Now's size: 40px tall, the width of the column.
    await expect(Math.round(button.getBoundingClientRect().height)).toBe(40)
    await userEvent.click(button)
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    const { orders, stripe } = fakes()
    // The sheet shows the Worker's own figure in pence, and asks Apple for a recurring payment.
    await expect(stripe.asked).toContain('sheet payment 6300 recurring')
    await expect(stripe.asked).toContain('wallet payment')
    await expect(stripe.asked).not.toContain('sheet failed')
    const sent = JSON.parse(orders.sent[0]?.body ?? '{}')
    await expect([sent.payWith, sent.saveCard, sent.agreed.membership, sent.confirmed.toPay]).toEqual(['card', false, true, '63.00'])
    await expect(bagStore.getState().items).toEqual([])
  },
}

/** The wallet's button with the page not ready: its sheet doesn't open, and the problems show, as Pay Now's do. */
export const ApplePayPageNotReady: Story = {
  name: 'Apple Pay pressed with a tick missing: the sheet stays shut (W90b)',
  args: { ...ApplePayWithMembership.args, initial: { ...ApplePayWithMembership.args?.initial, agreed: { terms: false, safety: true, eventWaiver: false, membership: true } } },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await walletButton(canvasElement, 'apple_pay'))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Please accept the Terms & Conditions')
    const { orders, stripe } = fakes()
    await expect(stripe.asked).toContain('sheet not opened')
    await expect(orders.sent).toHaveLength(0)
  },
}

/** The card pays, and no wallet's sheet was ever opened (the tail of the stories below). */
const paysByCard = async (canvas: Canvas) => {
  await typeCard(canvas)
  await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
  await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
  const { stripe } = fakes()
  await expect(stripe.asked).toContain('card payment Sam Test HX7 8SW')
  await expect(stripe.asked.filter((line) => line.startsWith('sheet') || line.startsWith('wallet'))).toEqual([])
}

/**
 * Apple Pay's own button says it isn't here (this device hasn't Apple Pay): it is never offered (WQ175), though it was
 * the way to pay this page was opened with, and a card is the way to pay, so Pay Now always has something behind it.
 */
export const WalletButtonNotDrawn: Story = {
  name: 'Apple Pay’s own button says it isn’t here: never offered, a card is the way to pay (W90b, WQ175)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    initial: { ...READY_TO_PAY, payWith: 'apple_pay' },
    stripe: () => fakeStripe({ wallets: { applePay: false, googlePay: true } }),
    orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('radio', { name: 'Google Pay' })
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay']))
    await expect(canvas.queryByText(/available/)).toBeNull()
    await expect(canvas.getByRole('radio', { name: 'Google Pay' })).toBeEnabled()
    // A card is the way to pay: its fields, and Pay Now in its place. Nothing was taken away, so nothing is said.
    await expect(canvas.getByRole('radio', { name: /^Card/ })).toBeChecked()
    await expect(canvas.queryByRole('alert')).toBeNull()
    await paysByCard(canvas)
  },
}

/**
 * W90d3, the fault on Wayne's iPhone, at the page: Apple Pay's button is made, draws nothing and never says anything
 * (Stripe.js threw at what it was asked, inside itself). It is never offered, whatever the page was opened with, so
 * there is always a way to pay: Pay Now, with a card behind it. (Before W90d3 the wallet was offered on another
 * element's word: chosen, it left the line "Pay with Apple Pay using the button below", no button and no Pay Now.)
 */
export const WalletButtonNeverAnswers: Story = {
  name: 'A wallet whose button never answers is never offered: Pay Now is always there (W90d3)',
  args: { ...WalletButtonNotDrawn.args, stripe: () => fakeStripe({ silent: ['apple_pay'] }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('radio', { name: 'Google Pay' })
    await stripeHasSaid()
    await expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay'])
    await expect(canvas.queryByText('Pay with Apple Pay using the button below')).toBeNull()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    await expect(canvas.getByRole('radio', { name: /^Card/ })).toBeChecked()
    await keptUnseen(canvasElement, 'apple_pay')
    await paysByCard(canvas)
  },
}

export const WalletButtonNeverAnswersPhone: Story = { name: 'A wallet whose button never answers is never offered, phone (W90d3)', args: WalletButtonNeverAnswers.args, globals: PHONE, play: WalletButtonNeverAnswers.play! }

const WALLET_GONE = 'Apple Pay isn’t available just now. Nothing has been charged. Please pay by card instead.'

/**
 * W90d3: Apple Pay is offered (its button says it is here) and chosen, and then its button says it isn't after all:
 * on show it drew nothing, or Stripe says the wallet can no longer be used here, or it failed to load when it was made
 * again (lib/checkout/wallet-button.test.ts holds each of those to the one word the page hears). The page falls back
 * to a card and says so above Pay: its choice goes, the card's fields and Pay Now are back, and the card pays. Never
 * a wallet chosen with nothing to press.
 */
export const WalletButtonGoes: Story = {
  name: 'Apple Pay chosen, then its button goes: back to a card, with a line saying so (W90d3)',
  args: { ...PayByCardPaid.args },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByText('Apple Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'apple_pay')).toBeVisible()
    await expect(canvas.getByText('Pay with Apple Pay using the button below')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
    fakes().stripe.lose('apple_pay')
    // A card is the way to pay again, with Pay Now in its place, and Apple Pay is no longer offered.
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible())
    await expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay'])
    await expect(canvas.getByRole('radio', { name: /^Card/ })).toBeChecked()
    await expect(canvas.queryByText('Pay with Apple Pay using the button below')).toBeNull()
    await expect(canvasElement.querySelector('[data-wallet-chosen]')).toBeNull()
    // The page says so, above Pay, and it is read out.
    const notice = canvas.getByRole('alert')
    await expect(notice.textContent).toBe(WALLET_GONE)
    await expect(notice).toHaveAttribute('data-checkout-notice', 'words')
    const pay = canvas.getByRole('button', { name: 'Pay Now' })
    await expect(notice.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The line is about the last thing that happened only. Pay pressed (here with the card's fields still empty, so
    // the page lists what is missing instead): it is let go, and it does not come back once the card is typed.
    await userEvent.click(pay)
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('Enter your card number.'))
    await expect(canvas.getByRole('alert').textContent).not.toContain(WALLET_GONE)
    await typeCard(canvas)
    await waitFor(() => expect(canvas.queryByRole('alert')).toBeNull())
    // And the card pays: no wallet's sheet was ever opened.
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    const { stripe } = fakes()
    await expect(stripe.asked).toContain('card payment Sam Test HX7 8SW')
    await expect(stripe.asked.filter((line) => line.startsWith('sheet') || line.startsWith('wallet'))).toEqual([])
  },
}

export const WalletButtonGoesPhone: Story = { name: 'Apple Pay chosen, then its button goes, phone (W90d3)', args: WalletButtonGoes.args, globals: PHONE, play: WalletButtonGoes.play! }

/**
 * The same with a saved card: the way to pay goes back to the customer's usual one, their saved card. And the line is
 * about the last thing that happened only: choosing a way to pay lets it go.
 */
export const WalletButtonGoesSavedCard: Story = {
  name: 'Apple Pay chosen, then its button goes, a saved card: back to the saved card; the line goes when a way to pay is chosen (W90d3)',
  args: { bag: MAX_PUBLIC_BAG, quote: MAX_PUBLIC_QUOTE, answer: maxPublicAnswer, signedIn: true },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await userEvent.click(await canvas.findByText('Apple Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'apple_pay')).toBeVisible()
    fakes().stripe.lose('apple_pay')
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible())
    await expect(waysToPay(canvasElement)).toEqual(['saved_card', 'card', 'google_pay'])
    await expect(canvas.getByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await expect(canvas.getByRole('alert').textContent).toBe(WALLET_GONE)
    // Google Pay chosen instead: its own button, and the line about Apple Pay is gone.
    await userEvent.click(canvas.getByText('Google Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'google_pay')).toBeVisible()
    await expect(canvas.queryByRole('alert')).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
  },
}

/**
 * A wallet that was offered and not chosen, whose button then goes: it is simply no longer offered. Nothing the
 * customer chose was taken away, so nothing is said, and the way to pay doesn't move.
 */
export const WalletNotChosenGoes: Story = {
  name: 'A wallet offered but not chosen, whose button goes: no longer offered, nothing said (W90d3)',
  args: { ...PayByCardPaid.args },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('radio', { name: 'Apple Pay' })
    await userEvent.click(canvas.getByText('Google Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'google_pay')).toBeVisible()
    fakes().stripe.lose('apple_pay')
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay']))
    await expect(canvas.getByRole('radio', { name: 'Google Pay' })).toBeChecked()
    await expect(await walletButton(canvasElement, 'google_pay')).toBeVisible()
    await expect(canvas.queryByRole('alert')).toBeNull()
  },
}

/**
 * W90d3: the wallet the customer was paying with goes, and later its button is drawn again (the page follows what the
 * button says for as long as it is there). It is offered again, and that is all: their choice was let go when it
 * went, so the way to pay is still the card the page told them about, never the wallet again behind their back.
 */
export const WalletComesBack: Story = {
  name: 'Apple Pay chosen, gone, then back: offered again, never chosen again for them (W90d3)',
  args: { ...PayByCardPaid.args },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByText('Apple Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'apple_pay')).toBeVisible()
    fakes().stripe.lose('apple_pay')
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay']))
    await expect(canvas.getByRole('alert').textContent).toBe(WALLET_GONE)
    fakes().stripe.back('apple_pay')
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'apple_pay', 'google_pay']))
    await stripeHasSaid()
    await expect(canvas.getByRole('radio', { name: /^Card/ })).toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-wallet-chosen]')).toBeNull()
    await keptUnseen(canvasElement, 'apple_pay')
    // An unseen button can open no sheet, even pressed by a script.
    canvasElement.querySelector<HTMLElement>('[data-fake-wallet="apple_pay"]')?.click()
    await expect(fakes().stripe.asked.filter((line) => line.startsWith('sheet'))).toEqual(['sheet not opened'])
    // Chosen again by the customer, it is the way to pay again, and the line about it is gone.
    await userEvent.click(canvas.getByText('Apple Pay', { selector: 'span' }))
    await expect(await walletButton(canvasElement, 'apple_pay')).toBeVisible()
    await expect(canvas.queryByRole('alert')).toBeNull()
  },
}

/**
 * The page's own attempt, left unsettled in this tab (a reload, the checkout opened again), is settled before anything
 * else (W89a plan 3.5). Here it turns out paid: the bag is emptied and the page goes to that order's confirmation,
 * with no new order sent.
 */
export const UnsettledAttemptPaid: Story = {
  name: 'An unsettled attempt is settled first: paid (W90b)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    orders: () => fakeOrders({ settle: [settled('paid')] }, KEPT_ATTEMPT()),
  },
  globals: DESKTOP,
  play: async () => {
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-9#token=guest-token-9', { transitionTypes: ['page'] }))
    const { orders } = fakes()
    await expect(orders.sent.map((request) => request.address)).toEqual(['/api/v1/shop/orders/order-9/settle'])
    await expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
    await expect(bagStore.getState().items).toEqual([])
    await expect(getRouter().replace).not.toHaveBeenCalled()
  },
}

/** The same, not paid: nothing was taken and nothing is held; the page says so above Pay, and the bag is kept. */
export const UnsettledAttemptNotPaid: Story = {
  name: 'An unsettled attempt is settled first: not paid (W90b)',
  args: { ...UnsettledAttemptPaid.args, orders: () => fakeOrders({ settle: [settled('not_paid', NOT_PAID)] }, KEPT_ATTEMPT()) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await expect(fakes().orders.kept.size).toBe(0)
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(getRouter().push).not.toHaveBeenCalled()
  },
}

/**
 * WQ140: until a guest's own attempt is undone it keeps their new record, so their own email would read as "on file"
 * and be sent a code. While it is being settled the email isn't asked about; once it is undone, it is.
 */
export const UnsettledAttemptHoldsEmailCheck: Story = {
  name: 'An unsettled attempt holds the email check (W90b, WQ140)',
  args: { ...UnsettledAttemptPaid.args, orders: () => fakeOrders({ settle: [settled('not_paid', NOT_PAID)], settleHeld: true }, KEPT_ATTEMPT()) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const [email] = await canvas.findAllByRole('textbox', { name: 'Email' })
    if (!email) throw new Error('No email field')
    await userEvent.type(email, 'sam@example.com')
    await userEvent.tab()
    await waitFor(() => expect(fakes().orders.sent).toHaveLength(1))
    await expect(fakes().emailChecks).toEqual([])
    fakes().orders.release()
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await waitFor(() => expect(fakes().emailChecks).toEqual(['sam@example.com']))
  },
}

const MEMBER_READY: Partial<CheckoutFields> = { agreed: { terms: true, safety: true, eventWaiver: false, membership: false } }

/** The saved card: the Worker puts it on the payment, and the page confirms it as it is, with no card form and no card of its own. */
export const SavedCardPaid: Story = {
  name: 'Saved card: confirmed as it is, no card form (W90b)',
  args: {
    bag: MAX_PUBLIC_BAG,
    quote: MAX_PUBLIC_QUOTE,
    answer: maxPublicAnswer,
    signedIn: true,
    initial: MEMBER_READY,
    orders: () => fakeOrders({ order: [placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '75.00', savedCard: true } })], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await expect(canvas.queryByRole('textbox', { name: 'Card number' })).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    // Signed in: the account shows the order, so the confirmation's address has no token.
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-1', { transitionTypes: ['page'] }))
    const { orders, stripe } = fakes()
    await expect(stripe.asked).toEqual(['saved card payment'])
    const [order, settle] = orders.sent
    await expect([order?.address, order?.headers.authorization, JSON.parse(order?.body ?? '{}').payWith]).toEqual(['/api/v1/customer/orders', 'Bearer token', 'saved_card'])
    await expect([settle?.address, settle?.body, settle?.headers.authorization]).toEqual(['/api/v1/customer/orders/order-1/settle', '{}', 'Bearer token'])
    await expect(bagStore.getState().items).toEqual([])
  },
}

/**
 * W90d3: a wallet's button that is not the way to pay is in the page all the same, unseen and out of reach. Were it
 * pressed anyway (a script, an extension), on a page with nothing left to fix, it opens no sheet and places no order:
 * only the way to pay can. The saved card then pays as it always did.
 */
export const UnseenWalletCannotPay: Story = {
  name: 'An unseen wallet button opens no sheet and places no order, even with nothing left to fix (W90d3)',
  args: { ...SavedCardPaid.args },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['saved_card', 'card', 'apple_pay', 'google_pay']))
    for (const wallet of ['apple_pay', 'google_pay'] as const) {
      await keptUnseen(canvasElement, wallet)
      canvasElement.querySelector<HTMLElement>(`[data-fake-wallet="${wallet}"]`)?.click()
    }
    await stripeHasSaid()
    const { orders, stripe } = fakes()
    await expect(stripe.asked).toEqual(['sheet not opened', 'sheet not opened'])
    await expect(orders.sent).toHaveLength(0)
    await expect(canvas.queryByRole('alert')).toBeNull()
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-1', { transitionTypes: ['page'] }))
    await expect(stripe.asked).toEqual(['sheet not opened', 'sheet not opened', 'saved card payment'])
  },
}

/**
 * W90d2 (WQ174): the saved card refused by the bank. No card fields are on the page for Stripe's own line to stand
 * under, so the notice alone says it: nothing has been charged. (Whether Stripe's line should show here too is not
 * drawn and is Wayne's to say: the W90d2 report.)
 */
export const SavedCardDeclined: Story = {
  name: 'Saved card declined: “Nothing has been charged” above Pay, nothing held (WQ174)',
  args: {
    ...SavedCardPaid.args,
    stripe: () => fakeStripe({ card: { cardWords: 'Your card was declined.' } }),
    orders: () => fakeOrders({ order: [placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '75.00', savedCard: true } })], settle: [settled('not_paid', NOT_PAID)] }),
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    const notice = await canvas.findByRole('alert')
    await waitFor(() => expect(notice.textContent).toBe(CARD_REFUSED))
    await expect(canvasElement.querySelector('[data-card-words]')).toBeNull()
    await expect(bagStore.getState().items.length).toBeGreaterThan(0)
    await expect(fakes().orders.kept.size).toBe(0)
    await expect(getRouter().push).not.toHaveBeenCalled()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).not.toHaveAttribute('aria-busy')
  },
}

/**
 * The wallet's sheet shows the figure the card pays as it stood when its button was pressed. If the Worker's answer to
 * a change made just before lands after that with another figure, nothing is placed: the sheet closes as not paid and
 * the new total is shown (the customer agreed to the old one).
 */
export const ApplePayFigureChanged: Story = {
  name: 'Apple Pay: the figure changed since its sheet opened, so nothing is placed (W90b)',
  args: { ...SavedCardPaid.args, initial: { ...MEMBER_READY, payWith: 'apple_pay' }, orders: () => fakeOrders({ order: [AWAITING_PAYMENT] }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const button = await walletButton(canvasElement, 'apple_pay')
    // Store credit is ticked and, before the Worker has answered that, the wallet's button is pressed.
    await fireEvent.click(canvas.getByRole('checkbox', { name: 'Store Credit' }))
    await fireEvent.click(button)
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('The total for your order has changed to £63 since you opened checkout.'), { timeout: 3000 })
    const { orders, stripe } = fakes()
    await expect(stripe.asked).toContain('sheet payment 7500')
    await expect(stripe.asked).toContain('sheet failed')
    await expect(stripe.asked).not.toContain('wallet payment')
    await expect(orders.sent).toHaveLength(0)
  },
}

const NEEDS_CODE = "This email already has an account. We've sent a 6-digit code to it. Enter it to carry on."

/** W90d8 (WQ191): the code owed, in the notice above Pay (lib/checkout/words.ts `own.codeOwed`). */
const CODE_OWED = "Enter the 6-digit code we've sent to your email."
/** The first of the code's six fields, where Pay and the notice take someone who owes it. */
const firstDigit = (canvas: Canvas) => canvas.getByRole('textbox', { name: 'Digit 1 of 6' })

/**
 * WQ140: the Worker finds the email has an account when Pay is pressed (it was new when the page asked): the code is
 * sent, and asked for in place in Contact. W90d8 (WQ191): the notice above Pay lists it, and focus goes to its first
 * field (until W90d8 nothing above Pay said so).
 */
export const EmailOnFileAtPay: Story = {
  name: 'The email has an account after all, found at Pay: the code is sent, listed above Pay, focus in it (W90b, WQ140, WQ191)',
  args: { ...PayByCardPaid.args, orders: () => fakeOrders({ order: [refusedWith(403, { reason: 'email_needs_code', message: NEEDS_CODE })] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await canvas.findByText(NEEDS_CODE)
    await expect(canvas.getByText('Sent to sam@example.com')).toBeVisible()
    await expect(canvas.getByRole('group', { name: 'Sign-in code' })).toBeVisible()
    await expect(fakes().codesSent).toEqual(['sam@example.com'])
    const notice = await canvas.findByRole('alert')
    await expect(within(notice).getByRole('link', { name: CODE_OWED })).toBeVisible()
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await expect(bagStore.getState().items).toHaveLength(1)
  },
}

/** A pass alone in the bag, the buyer's own fields filled in and the card typed: all that is left is the email's. */
const PASS_ALONE_READY: Partial<CheckoutFields> = { ...READY_TO_PAY, buyer: { ...NO_PERSON, firstName: 'Ann', lastName: 'New', dateOfBirth: '02/02/1990' } }

/**
 * W90d8 (WQ191, Wayne's live test of 4 Dec): a pass alone, the email typed has an account, and Pay is pressed. The
 * code is sent and asked for in Contact (its words as built); the notice above Pay lists it, Pay takes the customer to
 * its first field, and no order is sent. Pay pressed again while it is owed sends nothing, asks nothing and sends no
 * second code: it takes them back to it. The notice's link goes there too.
 */
export const PassAloneEmailOnFileAtPay: Story = {
  name: 'A pass alone, the email has an account: Pay lists the code above it and takes them to it, nothing sent (WQ191)',
  args: { ...PassAloneGuest.args, initial: PASS_ALONE_READY, orders: () => fakeOrders({ order: [PASS_AWAITING_PAYMENT] }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await typeCard(canvas)
    await userEvent.click(payButton())
    await waitFor(() => expect(contact).toHaveAttribute('data-state', 'email on file'))
    await expect(within(contact).getByText(NEEDS_CODE)).toBeVisible()
    const notice = await canvas.findByRole('alert')
    await expect(within(notice).getAllByRole('link').map((link) => link.textContent)).toEqual([CODE_OWED])
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    // In view: below the header, above the window's foot.
    const box = firstDigit(canvas).getBoundingClientRect()
    await expect(box.top).toBeGreaterThanOrEqual(0)
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)
    // The words above the code are read as a screen reader enters it.
    await expect(within(contact).getByRole('group', { name: 'Sign-in code' })).toHaveAccessibleDescription(NEEDS_CODE)
    const { orders, emailChecks, codesSent } = fakes()
    await expect(orders.sent).toEqual([])
    await expect([emailChecks, codesSent]).toEqual([['sam@example.com'], ['sam@example.com']])
    // Pay again, from Pay: nothing asked or sent again, and back to the code.
    payButton().scrollIntoView({ block: 'center' })
    ;(payButton() as HTMLElement).focus()
    await userEvent.click(payButton())
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
    await expect([emailChecks, codesSent]).toEqual([['sam@example.com'], ['sam@example.com']])
    await expect(orders.sent).toEqual([])
    // The notice's link goes there too.
    ;(payButton() as HTMLElement).focus()
    await userEvent.click(within(canvas.getByRole('alert')).getByRole('link', { name: CODE_OWED }))
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await expect(canvasElement.ownerDocument.location.hash).toBe('')
    await expect(bagStore.getState().items).toHaveLength(1)
  },
}

export const PassAloneEmailOnFileAtPayPhone: Story = {
  name: 'A pass alone, the email has an account, phone: Pay lists the code and takes them to it (WQ191)',
  args: PassAloneEmailOnFileAtPay.args,
  globals: PHONE,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await typeCard(canvas)
    // The story's frame is as tall as the page, so nothing can be out of its window here: what the page is asked to
    // bring into view is noted instead (with reduced motion, as here, the browser's own jump; Lenis's: the next story).
    const broughtIntoView: Element[] = []
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      broughtIntoView.push(this)
      scrollIntoView.call(this, options)
    }
    try {
      await userEvent.click(payButton())
      await waitFor(() => expect(contact).toHaveAttribute('data-state', 'email on file'))
      await expect(within(await canvas.findByRole('alert')).getByRole('link', { name: CODE_OWED })).toBeVisible()
      await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
    await expect(broughtIntoView).toContain(firstDigit(canvas))
    const box = firstDigit(canvas).getBoundingClientRect()
    await expect(box.top).toBeGreaterThanOrEqual(0)
    await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight)
    await expect(fakes().orders.sent).toEqual([])
  },
}

/** W90d8 (WQ191): with smooth scrolling running, Pay glides to the code as the notice's links glide to their fields (W90a3). */
export const PassAloneEmailOnFileAtPayGlide: Story = {
  name: 'A pass alone, the email has an account, smooth scrolling: Pay glides to the code (WQ191)',
  args: { ...PassAloneEmailOnFileAtPay.args, smooth: true },
  globals: PHONE,
  play: async ({ canvas }) => {
    await waitFor(() => expect(document.documentElement.classList.contains('lenis')).toBe(true))
    const lenis = running?.lenis
    if (!lenis) throw new Error('Lenis is not running in this story')
    await contactOf(canvas)
    await typeCard(canvas)
    const asked: unknown[][] = []
    const scrollTo = lenis.scrollTo.bind(lenis)
    lenis.scrollTo = (target, options) => {
      asked.push([target, options?.duration, options?.easing])
      scrollTo(target, options)
    }
    try {
      await userEvent.click(payButton())
      await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    } finally {
      lenis.scrollTo = scrollTo
    }
    await expect(asked.at(-1)).toEqual([firstDigit(canvas), DURATION_LONG, EASE_SMOOTH])
    await waitFor(() => expect(firstDigit(canvas).getBoundingClientRect().top).toBeGreaterThan(0), { timeout: 3000 })
    await waitFor(() => expect(firstDigit(canvas).getBoundingClientRect().bottom).toBeLessThan(window.innerHeight), { timeout: 3000 })
    await expect(fakes().orders.sent).toEqual([])
  },
}

/** W90d8 (WQ191): a membership alone, the same: the code listed with any other problem, first, and nothing sent. */
export const MembershipAloneEmailOnFileAtPay: Story = {
  name: 'A membership alone, the email has an account: the code listed first above Pay, focus in it, nothing sent (WQ191)',
  args: { ...MembershipAloneGuest.args, initial: { ...PASS_ALONE_READY, agreed: { terms: false, safety: false, eventWaiver: false, membership: true } }, orders: () => fakeOrders({ order: [PASS_AWAITING_PAYMENT] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await typeCard(canvas)
    await userEvent.click(payButton())
    await waitFor(() => expect(contact).toHaveAttribute('data-state', 'email on file'))
    const notice = await canvas.findByRole('alert')
    // The Terms left unticked: listed after the code, which is Contact's and first.
    await waitFor(() => expect(within(notice).getAllByRole('link').map((link) => link.textContent)).toEqual([CODE_OWED, 'Please accept the Terms & Conditions']))
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await expect(fakes().orders.sent).toEqual([])
    await expect(fakes().codesSent).toEqual(['sam@example.com'])
  },
}

/**
 * W90d8 (WQ191): the email's own arrow pressed (a membership or pass in the bag: Contact's InputWithSubmit). The field
 * it was in goes as the code is asked for, so focus goes to the code's first field; nothing is listed above Pay until
 * Pay is pressed.
 */
export const PassAloneEmailOnFileByTheArrow: Story = {
  name: 'A pass alone, the email has an account, found by the email’s arrow: focus goes to the code (WQ191)',
  args: { ...PassAloneGuest.args, initial: { ...PASS_ALONE_READY, email: '' } },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await userEvent.type(within(contact).getByRole('textbox', { name: 'Email' }), 'sam@example.com')
    await userEvent.click(within(contact).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(contact).toHaveAttribute('data-state', 'email on file'))
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await expect(canvas.queryByRole('alert')).toBeNull()
    await expect(fakes().codesSent).toEqual(['sam@example.com'])
  },
}

/**
 * W90d8 follow-up (Wayne, 4 Dec): with a membership or pass in the bag, Contact's email is the field with the arrow
 * (InputWithSubmit). Pay with it empty: the notice's "Enter an email address." goes to it (until now it had an id of
 * its own, so the link went nowhere and only changed the address's hash).
 */
export const PassAloneEmailLinkFromNotice: Story = {
  name: 'A pass alone, no email: the notice’s email line goes to the email with the arrow (W90d8 follow-up)',
  args: { ...PassAloneGuest.args, initial: { ...PASS_ALONE_READY, email: '' } },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const contact = await contactOf(canvas)
    await typeCard(canvas)
    await userEvent.click(payButton())
    const link = within(await canvas.findByRole('alert')).getByRole('link', { name: 'Enter an email address.' })
    await userEvent.click(link)
    const email = within(contact).getByRole('textbox', { name: 'Email' })
    await waitFor(() => expect(document.activeElement).toBe(email))
    await expect(email).toHaveAttribute('id', 'checkout-contact-email')
    await expect(canvasElement.ownerDocument.location.hash).toBe('')
    await expect(fakes().orders.sent).toEqual([])
  },
}

export const MembershipAloneEmailOnFileAtPayPhone: Story = { name: 'A membership alone, the email has an account, phone (WQ191)', args: MembershipAloneEmailOnFileAtPay.args, globals: PHONE, play: MembershipAloneEmailOnFileAtPay.play! }

/**
 * W90d8 (WQ191): the code typed: signed in, the code is no longer listed, and Pay carries on with their login (the
 * Worker's answer for someone signed in with a date of birth held asks nothing more).
 */
export const PassAloneCodeTypedThenPay: Story = {
  name: 'A pass alone, the email has an account: the code typed, signed in, Pay carries on (WQ191)',
  args: {
    ...PassAloneGuest.args,
    answer: (input, signedIn) => passAloneAnswerFor(signedIn ? 'signed in, date of birth held' : 'guest')(input),
    accounts: [{ status: 'signed_out' }, BOB_SIGNED_IN],
    codeRight: true,
    initial: PASS_ALONE_READY,
    orders: () => fakeOrders({ order: [PASS_AWAITING_PAYMENT], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const contact = await contactOf(canvas)
    await typeCard(canvas)
    await userEvent.click(payButton())
    await waitFor(() => expect(document.activeElement).toBe(firstDigit(canvas)))
    await userEvent.keyboard('123456')
    await waitFor(() => expect(contact).toHaveAttribute('data-state', 'logged in'))
    // Nothing is owed now: no notice.
    await waitFor(() => expect(canvas.queryByRole('alert')).toBeNull(), { timeout: 3000 })
    await expect(fakes().orders.sent).toEqual([])
    await userEvent.click(payButton())
    await waitFor(() => expect(getRouter().push).toHaveBeenCalled(), { timeout: 3000 })
    const [order] = fakes().orders.sent
    await expect([order?.address, order?.headers.authorization]).toEqual(['/api/v1/customer/orders', 'Bearer token'])
  },
}

/** A code the Worker can't take any more when Pay is pressed: its words above Pay and under the codes field, the code let go, and the figures asked again without it. */
export const CodeRefusedAtPay: Story = {
  name: 'A code that can’t be used any more, found at Pay (W90b)',
  args: {
    bag: MERCH_BAG,
    quote: MERCH_QUOTE,
    answer: merchAnswer,
    signedIn: true,
    initial: { deliveryMethod: 'collect', codes: ['WELCOME10'], agreed: { terms: true, safety: false, eventWaiver: false, membership: false } },
    orders: () => fakeOrders({ order: [refusedWith(409, { reason: 'code_problem', message: "A code you entered can't be used. Please check it and press Pay now again.", codes: [{ code: 'WELCOME10', reason: 'expired', message: 'This code has expired.' }] })] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const summary = await canvas.findByRole('complementary', { name: 'Order Summary' })
    await expect(await canvas.findByRole('button', { name: 'Remove WELCOME10' })).toBeVisible()
    await expect(summary).toHaveTextContent('Discount: WELCOME10')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent("A code you entered can't be used. Please check it and press Pay now again."))
    await expect(await canvas.findByText('This code has expired.')).toBeVisible()
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Remove WELCOME10' })).toBeNull(), { timeout: 3000 })
    await waitFor(() => expect(summary).not.toHaveTextContent('Discount: WELCOME10'), { timeout: 3000 })
  },
}

/** W90a3 noticed 2: the member frames' answer follows what the page sends, so unticking a credit or ticking store credit changes the figures here as on the site. */
export const MemberSessionTicks: Story = {
  name: 'Member (Session): the ticks change the figures (W90b)',
  args: MemberSession.args,
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const summary = await canvas.findByRole('complementary', { name: 'Order Summary' })
    await canvas.findByText('Nothing left to pay')
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Membership credit' }))
    // The place is paid for: Pay Now, a way to pay, and £15 in the summary.
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible(), { timeout: 3000 })
    await expect(summary).toHaveTextContent('£15')
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Store Credit' }))
    await waitFor(() => expect(canvas.getByText('£3 remaining to pay')).toBeVisible(), { timeout: 3000 })
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Membership credit' }))
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Book now' })).toBeVisible(), { timeout: 3000 })
  },
}

// --- W90b2: the W90b review's fixes on the page (S2, S3, S4, S7) and W90b's follow-ups (items 10 to 12, 14, 15). The
// first of S3 and the one of S4 are the review's own stories (briefs/W90b-review-logs/review-stories.txt), which failed
// on 886ad96.

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const payButton = (): Element => {
  const pay = document.querySelector('[data-checkout-pay]')
  if (!pay) throw new Error('no Pay button')
  return pay
}
/** The orders the page has sent (not its settles). */
const ordersPlaced = () => fakes().orders.sent.filter((request) => !request.address.endsWith('/settle'))
/** The page's own words for no answer (lib/checkout/words.ts, `noAnswer`). */
const COULD_NOT_REACH = 'We couldn’t reach the checkout just now. Please try again.'
const PAID_ORDER = () => fakeOrders({ order: [placed({ orderId: 'order-1', status: 'paid', token: 'guest-token-1' })] })

/** What the quote's fake does in the stories below: set by a play function, read by its story's `answer`. */
const quoteNow: { down: boolean; held: { release: () => void } | null } = { down: false, held: null }
/** Lets the quote a story is holding back answer. */
const releaseQuote = (): void => quoteNow.held?.release()
/** The quote as these stories answer it: none while it is down; for Deliver, as the story says; else the T-shirt's. */
const teeQuoteUnless = (deliver: () => BagQuoteOutput | null | Promise<BagQuoteOutput | null>) => (input: BagQuoteInput) => (quoteNow.down ? null : input.delivery?.method === 'deliver' ? deliver() : TEE_QUOTE)

/**
 * S3 (the review's story): the page's last quote got no answer (the Worker or the network down for a second, as the
 * customer changed something). Pay is pressed. The press ends: Pay asks the quote again itself, and the order goes.
 */
export const PayAfterAQuoteWithNoAnswer: Story = {
  name: 'S3: Pay after a quote that got no answer asks again itself, and ends (W90b2)',
  args: { ...PayByCardPaid.args, answer: () => (quoteNow.down ? null : TEE_QUOTE), orders: PAID_ORDER },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    try {
      await typeCard(canvas)
      await pause(600)
      // The quote gets no answer just as the customer chooses Deliver.
      quoteNow.down = true
      await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
      await pause(700)
      quoteNow.down = false
      await userEvent.click(payButton())
      await pause(3000)
      // (Once its order is paid the bag is empty and the page draws no Pay button: read as "not busy".)
      const payBusy = document.querySelector('[data-checkout-pay]')?.getAttribute('aria-busy') ?? null
      const ended = ordersPlaced().length > 0 || canvas.queryByRole('alert') !== null || payBusy !== 'true'
      await expect({ ended, ordersSent: ordersPlaced().length, alert: canvas.queryByRole('alert')?.textContent ?? null, payBusy }).toMatchObject({ ended: true })
      // It ended the right way: the quote was asked again, and the order placed for what the page shows.
      await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
      await expect(ordersPlaced()).toHaveLength(1)
    } finally {
      quoteNow.down = false
    }
  },
}

/** S3: the quote gets no answer again when Pay asks: the page says it couldn't reach the checkout, and Pay can be pressed again. */
export const PayWithNoQuoteAnswer: Story = {
  name: 'S3: with no answer again, the page says so and the press ends (W90b2)',
  args: { ...PayByCardPaid.args, answer: () => (quoteNow.down ? null : TEE_QUOTE), orders: PAID_ORDER },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    try {
      await typeCard(canvas)
      await pause(600)
      quoteNow.down = true
      await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
      await pause(700)
      await userEvent.click(payButton())
      await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(COULD_NOT_REACH), { timeout: 3000 })
      await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
      await expect(ordersPlaced()).toHaveLength(0)
      // The checkout answers again: Pay, pressed again, asks once more and the order goes.
      quoteNow.down = false
      await userEvent.click(payButton())
      await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION), { timeout: 3000 })
      await expect(ordersPlaced()).toHaveLength(1)
    } finally {
      quoteNow.down = false
    }
  },
}

/** S3: a quote that never answers at all (a request left hanging): Pay waits only so long (10 seconds on the site; half a second here). */
export const PayWhileTheQuoteNeverAnswers: Story = {
  name: 'S3: a quote that never answers: Pay stops waiting, and says so (W90b2)',
  args: { ...PayByCardPaid.args, quoteWaitMs: 500, answer: teeQuoteUnless(() => new Promise<BagQuoteOutput>(() => {})), orders: PAID_ORDER },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    await typeCard(canvas)
    await pause(600)
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await userEvent.click(payButton())
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(COULD_NOT_REACH), { timeout: 3000 })
    await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
    await expect(ordersPlaced()).toHaveLength(0)
  },
}

/**
 * S3: Pay is pressed while a quote is on its way, and the customer changes something before it lands. The answer that
 * comes is for what the page holds now, not for what was pressed: nothing is placed, and Pay is pressed again.
 */
export const ChangedWhilePayWaited: Story = {
  name: 'S3: something changed while Pay waited: nothing is placed for what the page no longer shows (W90b2)',
  args: {
    ...PayByCardPaid.args,
    answer: teeQuoteUnless(
      () =>
        new Promise<BagQuoteOutput>((answered) => {
          quoteNow.held = { release: () => answered(FIFTY_QUOTE) }
        })
    ),
    orders: PAID_ORDER,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    quoteNow.held = null
    await typeCard(canvas)
    await pause(600)
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await userEvent.click(payButton())
    await waitFor(() => expect(quoteNow.held).not.toBeNull())
    // Pay is waiting for Deliver's figures. The customer changes their mind: Collect after all.
    await userEvent.click(canvas.getByRole('radio', { name: 'Collect' }))
    await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'), { timeout: 3000 })
    await expect(ordersPlaced()).toHaveLength(0)
    await expect(canvas.queryByRole('alert')).toBeNull()
    releaseQuote()
    // Pressed again, the order is placed for what the page shows now: Collect, £45.
    await userEvent.click(payButton())
    await waitFor(() => expect(ordersPlaced()).toHaveLength(1), { timeout: 3000 })
    const sent = JSON.parse(ordersPlaced()[0]?.body ?? '{}') as { delivery: { method: string }; confirmed: { toPay: string } }
    await expect([sent.delivery.method, sent.confirmed.toPay]).toEqual(['collect', '45.00'])
  },
}

/**
 * S4 (the review's story): the customer changes something that changes the total and presses Pay Now before the new
 * total is on the screen (the quote for it is still on its way). No order is placed for a figure the page had not shown
 * when Pay was pressed: Figma's "total changed" notice with the new total, as the wallet's press does, and Pay again.
 */
export const PayBeforeTheNewTotalShows: Story = {
  name: 'S4: Pay pressed before a new total is on screen places nothing, and shows the new total (W90b2)',
  args: {
    ...PayByCardPaid.args,
    // The quote for Deliver (postage added: £50) takes a moment, as a real one does.
    answer: teeQuoteUnless(
      () =>
        new Promise<BagQuoteOutput>((answered) => {
          quoteNow.held = { release: () => answered(FIFTY_QUOTE) }
        })
    ),
    orders: PAID_ORDER,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    quoteNow.held = null
    await typeCard(canvas)
    await pause(600)
    const summary = canvas.getByRole('complementary', { name: 'Order Summary' })
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    // Pay is pressed at once: the page still shows £45.
    await expect(summary).toHaveTextContent('£45')
    await userEvent.click(payButton())
    await waitFor(() => expect(quoteNow.held).not.toBeNull())
    await expect(summary).toHaveTextContent('£45')
    releaseQuote()
    await pause(1500)
    const sent = ordersPlaced()
    const confirmed = sent.map((request) => (JSON.parse(request.body) as { confirmed: { toPay: string } }).confirmed.toPay)
    await expect({ ordersSent: sent.length, confirmed }).toEqual({ ordersSent: 0, confirmed: [] })
    // The customer is told, with the new total, and the summary shows it.
    await expect(canvas.getByRole('alert')).toHaveTextContent('The total for your order has changed to £50 since you opened checkout. Nothing has been charged. Please check your order and press Pay now again.')
    await expect(summary).toHaveTextContent('£50')
    await expect(payButton()).not.toHaveAttribute('aria-busy', 'true')
    // Pay pressed again, with £50 on the page: the order goes for that figure.
    await userEvent.click(payButton())
    await waitFor(() => expect(ordersPlaced()).toHaveLength(1), { timeout: 3000 })
    await expect((JSON.parse(ordersPlaced()[0]?.body ?? '{}') as { confirmed: { toPay: string } }).confirmed.toPay).toBe('50.00')
  },
}

/** The order's total up by £5 while the card still pays £45 (store credit takes the rest): what Deliver's quote answers in the story below. */
const MORE_DUE_SAME_TO_PAY: BagQuoteOutput = { ...TEE_QUOTE, totals: { ...TEE_QUOTE.totals, subtotal: '50.00', total: '50.00' } }

/**
 * S4: both figures the customer agreed to are kept at the press: the order's total and what the card pays. Here only
 * the total changes (the card pays the same): still nothing is placed for figures the page had not shown.
 */
export const PayBeforeTheNewAmountDueShows: Story = {
  name: 'S4: the order’s total changed though the card pays the same: nothing is placed either (W90b2)',
  args: {
    ...PayByCardPaid.args,
    answer: teeQuoteUnless(
      () =>
        new Promise<BagQuoteOutput>((answered) => {
          quoteNow.held = { release: () => answered(MORE_DUE_SAME_TO_PAY) }
        })
    ),
    orders: PAID_ORDER,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.down = false
    quoteNow.held = null
    await typeCard(canvas)
    await pause(600)
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await userEvent.click(payButton())
    await waitFor(() => expect(quoteNow.held).not.toBeNull())
    releaseQuote()
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('The total for your order has changed to £45 since you opened checkout.'), { timeout: 3000 })
    await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
    await expect(ordersPlaced()).toHaveLength(0)
  },
}

/** Item 12 (W90b noticed 1): the quote is asked once as the checkout opens; W90b asked the same question again 300 ms after its first answer. */
export const QuoteAskedOnceOnOpening: Story = {
  name: 'The quote is asked once as the checkout opens (W90b2, item 12)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, initial: READY_TO_PAY },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    await pause(900)
    await expect(fakes().quotesAsked).toHaveLength(1)
    // A change still asks, once (a moment after it).
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await pause(900)
    await expect(fakes().quotesAsked.map((asked) => asked.delivery?.method)).toEqual(['collect', 'deliver'])
  },
}

/**
 * Item 14 (the review's noticed 1): the Worker couldn't say who is signed in. W90b drew nothing at all. Now: the page's
 * fault words and a press that asks again; nothing is priced or settled until it knows, and once it does, what this
 * browser kept is settled as on any visit.
 */
export const CannotLearnWhoIsSignedIn: Story = {
  name: 'The checkout can’t learn who is signed in: its fault words and Try again (W90b2, item 14)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, accounts: [{ status: 'unknown' }, { status: 'signed_out' }], orders: () => fakeOrders({ settle: [settled('not_paid', NOT_PAID)] }, KEPT_ATTEMPT()) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("We couldn't sign you in just now. Please try again.")).toBeVisible()
    await expect(canvas.queryByRole('heading', { name: 'Contact' })).toBeNull()
    await pause(400)
    await expect(fakes().quotesAsked).toHaveLength(0)
    await expect(fakes().orders.sent).toHaveLength(0)
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }))
    // It knows now (nobody is signed in): the checkout is drawn, and the attempt this browser kept is settled.
    await canvas.findByRole('heading', { name: 'Contact' })
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await expect(fakes().orders.sent.map((request) => request.address)).toEqual(['/api/v1/shop/orders/order-9/settle'])
  },
}

export const CannotLearnWhoIsSignedInPhone: Story = {
  name: 'The checkout can’t learn who is signed in, phone (W90b2, item 14)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, accounts: [{ status: 'unknown' }] },
  globals: PHONE,
  play: async ({ canvas }) => {
    const words = await canvas.findByText("We couldn't sign you in just now. Please try again.")
    // Clear of the header that lies over the top of the page (57px on a phone).
    await expect(words.getBoundingClientRect().top).toBeGreaterThanOrEqual(57)
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible()
  },
}

/** WQ153 (Wayne, 1 Dec): a membership with nothing to pay today. The card is only saved, and the button reads JOIN NOW. */
export const MembershipNothingToPayToday: Story = {
  name: 'A membership with nothing to pay today: the button reads JOIN NOW (WQ153)',
  args: {
    bag: WITH_MEMBERSHIP_BAG,
    quote: WITH_MEMBERSHIP_QUOTE,
    // The membership's first payment is covered today: a card is still asked for, to save for the renewals.
    answer: (input) => {
      const base = withMembershipAnswer(input)
      return base.checkout ? { ...base, checkout: { ...base.checkout, toPay: '0.00', cardNeeded: true } } : base
    },
    newEmail: true,
    initial: { ...ApplePayWithMembership.args?.initial, payWith: 'card', cardName: 'Sam Test', cardPostcode: 'HX7 8SW' },
    orders: () => fakeOrders({ order: [placed({ orderId: 'order-1', status: 'pending_payment', token: 'guest-token-1', payment: { kind: 'setup', clientSecret: 'seti_1_secret_1', amount: '0.00', savedCard: false } })], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const join = await canvas.findByRole('button', { name: 'Join Now' })
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
    await expect(canvas.queryByRole('button', { name: 'Book now' })).toBeNull()
    await typeCard(canvas)
    await userEvent.click(join)
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    // The card is only saved: Stripe is asked for a card-save, never a payment.
    await expect(fakes().stripe.asked).toEqual(['card setup Sam Test HX7 8SW'])
    await expect((JSON.parse(ordersPlaced()[0]?.body ?? '{}') as { confirmed: { toPay: string } }).confirmed.toPay).toBe('0.00')
  },
}

/**
 * S2: a signed-in customer's attempt, and nobody signed in (they logged out, or their login can't be read just now).
 * W90b let it go unasked. Now it is kept: nothing is asked, nothing cleared, the page says to log in again and never
 * that nothing was charged. When they are signed in again the page settles it at once: here it was paid all along.
 */
export const SignedInAttemptNobodySignedIn: Story = {
  name: 'S2: a signed-in customer’s attempt with nobody signed in is kept, and settled when they log in again (W90b2)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    initial: READY_TO_PAY,
    accounts: [{ status: 'signed_out' }, BOB_SIGNED_IN],
    orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('paid')] }, keptAttempt({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: null, lines: [TEE_LINE] })),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('Please log in again to carry on.'))
    await expect(canvas.getByRole('alert')).not.toHaveTextContent(/charged/i)
    const { orders } = fakes()
    await expect(orders.sent).toHaveLength(0)
    await expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
    // Pay pressed meanwhile places nothing new: the same words, the attempt still kept, the bag still full.
    await typeCard(canvas)
    await userEvent.click(payButton())
    await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
    await expect(canvas.getByRole('alert')).toHaveTextContent('Please log in again to carry on.')
    await expect(orders.sent).toHaveLength(0)
    await expect(bagStore.getState().items).toHaveLength(1)
    // They log in again: settled at once, with their login. Paid: its confirmation, and its line leaves the bag.
    nextAccount()
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-9', { transitionTypes: ['page'] }), { timeout: 3000 })
    await expect(orders.sent.map((request) => [request.address, request.headers.authorization])).toEqual([['/api/v1/customer/orders/order-9/settle', 'Bearer token']])
    await expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
    await expect(bagStore.getState().items).toEqual([])
  },
}

/**
 * Item 10: a press that had no answer, kept across a reload. The page asks about that same press again under its key,
 * with no new Turnstile token (so an order is never placed that nobody pressed for). Here the Worker had placed the
 * order: it is settled (its payment was never handed to any page), nothing is held, and the bag is kept.
 */
export const PressKeptAcrossAReload: Story = {
  name: 'A press that had no answer, found after a reload: asked about again under its key (W90b2, item 10)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    orders: () =>
      fakeOrders(
        { order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] },
        new Map([[PRESS_STORAGE_KEY, JSON.stringify({ key: 'press-key-of-the-last-visit', body: '{"the":"order as it was sent"}', signedIn: false, at: FAKE_NOW - 5_000, lines: [TEE_LINE] })]])
      ),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    const { orders, stripe } = fakes()
    const [again, settle] = orders.sent
    await expect([again?.address, again?.headers['idempotency-key'], again?.body]).toEqual(['/api/v1/shop/orders', 'press-key-of-the-last-visit', '{"the":"order as it was sent"}'])
    await expect(again?.headers).not.toHaveProperty('turnstile-token')
    await expect([settle?.address, settle?.body]).toEqual(['/api/v1/shop/orders/order-1/settle', JSON.stringify({ token: 'guest-token-1' })])
    await expect(orders.sent).toHaveLength(2)
    // Stripe was never asked for a payment nobody pressed for.
    await expect(stripe.asked).toEqual([])
    await expect(orders.kept.size).toBe(0)
    await expect(bagStore.getState().items).toHaveLength(1)
  },
}

/**
 * Item 15 (the review's noticed 4): an order found paid on a later visit takes only its own lines out of the bag. Here
 * the order was for the T-shirt and the gift card; the session and the event (added since, or left out of it) stay.
 */
export const PaidOnArrivalTakesItsOwnLines: Story = {
  name: 'An order found paid on arrival takes only its own lines out of the bag (W90b2, item 15)',
  args: {
    bag: ALL_SECTIONS_BAG,
    quote: ALL_SECTIONS_QUOTE,
    answer: allSectionsAnswer,
    newEmail: true,
    orders: () => fakeOrders({ settle: [settled('paid')] }, keptAttempt({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: 'guest-token-9', lines: ['line-tee', 'line-gift'] })),
  },
  globals: DESKTOP,
  play: async () => {
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-9#token=guest-token-9', { transitionTypes: ['page'] }))
    await expect(bagStore.getState().items.map((item) => item.lineId)).toEqual(['line-session', 'line-event'])
    await expect(fakes().orders.kept.size).toBe(0)
  },
}

/**
 * S7: the attempt is the browser's, so another tab's press changes what this tab holds. When another tab's order is
 * paid, its lines leave the bag this browser keeps: this tab reads the bag again (here it is empty, so it goes home,
 * as an empty bag does) rather than offer to pay for it a second time.
 */
export const AnotherTabPaidForThisBag: Story = {
  name: 'S7: another tab paid for this bag: this tab reads the bag again (W90b2)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    const kept = window.localStorage.getItem(BAG_STORAGE_KEY)
    try {
      // A change to something else this browser keeps is none of the checkout's.
      window.localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify({ state: { items: [] }, version: 1 }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }))
      await pause(300)
      await expect(bagStore.getState().items).toHaveLength(1)
      // The other tab's order is paid: what it kept for it is gone, and its lines have left the bag.
      window.dispatchEvent(new StorageEvent('storage', { key: ATTEMPT_STORAGE_KEY, newValue: null }))
      await waitFor(() => expect(bagStore.getState().items).toEqual([]))
      await waitFor(() => expect(getRouter().replace).toHaveBeenCalledWith('/', { transitionTypes: ['page'] }))
      await expect(fakes().orders.sent).toHaveLength(0)
    } finally {
      if (kept === null) window.localStorage.removeItem(BAG_STORAGE_KEY)
      else window.localStorage.setItem(BAG_STORAGE_KEY, kept)
    }
  },
}

/** Two T-shirts, a Medium and a Large, each a line of its own; the quote keeps both (the stories' figures stay the T-shirt's). */
const LARGE_TEE: BagItem = { ...(MERCH_BAG[0] as BagItem), lineId: 'line-tee-large' }
const TWO_TEES_BAG: BagItem[] = [MERCH_BAG[0] as BagItem, LARGE_TEE]
const TWO_TEES_QUOTE: BagQuoteOutput = { ...TEE_QUOTE, products: [...TEE_QUOTE.products, ...TEE_QUOTE.products.map((line) => ({ ...line, lineId: LARGE_TEE.lineId }))] }

/**
 * S7: Pay is pressed here while another tab's press is still running, and waits. That tab's order is paid: its line
 * (the Large) leaves the bag this browser keeps. This tab's press then finds the bag is no longer the one it holds, and
 * places nothing for it (here before it has even heard of the change: no `storage` event is sent). The page shows the
 * bag as it is now, and Pay, pressed again, places an order for what is left.
 */
export const PaidInAnotherTabWhilePayWaited: Story = {
  name: 'S7: a line was paid for in another tab while Pay waited here: nothing is placed for the bag as it was (W90b2)',
  args: {
    ...PayByCardPaid.args,
    bag: TWO_TEES_BAG,
    quote: TWO_TEES_QUOTE,
    // Deliver's quote takes a moment, as a real one does: that is the wait in which the other tab's order is paid.
    answer: (input) =>
      input.delivery?.method === 'deliver'
        ? new Promise<BagQuoteOutput>((answered) => {
            quoteNow.held = { release: () => answered(TWO_TEES_QUOTE) }
          })
        : (input.products ?? []).length === 2
          ? TWO_TEES_QUOTE
          : TEE_QUOTE,
    orders: PAID_ORDER,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.held = null
    await typeCard(canvas)
    await pause(600)
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await userEvent.click(payButton())
    await waitFor(() => expect(quoteNow.held).not.toBeNull())
    const kept = window.localStorage.getItem(BAG_STORAGE_KEY)
    try {
      // The other tab's order is paid: the Large has left the bag this browser keeps.
      window.localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify({ state: { items: [MERCH_BAG[0]] }, version: 1 }))
      releaseQuote()
      // Nothing is placed for the bag as it was, and this tab now shows the bag as it is: the Medium alone.
      await waitFor(() => expect(bagStore.getState().items.map((item) => item.lineId)).toEqual([TEE_LINE]), { timeout: 3000 })
      await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
      await expect(ordersPlaced()).toHaveLength(0)
      // Pay pressed again: an order for what the bag holds now, and only that.
      await userEvent.click(canvas.getByRole('radio', { name: 'Collect' }))
      await pause(600)
      await userEvent.click(payButton())
      await waitFor(() => expect(ordersPlaced()).toHaveLength(1), { timeout: 3000 })
      await expect((JSON.parse(ordersPlaced()[0]?.body ?? '{}') as { products: { lineId: string }[] }).products.map((line) => line.lineId)).toEqual([TEE_LINE])
    } finally {
      if (kept === null) window.localStorage.removeItem(BAG_STORAGE_KEY)
      else window.localStorage.setItem(BAG_STORAGE_KEY, kept)
    }
  },
}

/**
 * W90c (W90b2 needs-decision 3; the lead's words): Pay is pressed here in the moment another tab of this browser is
 * placing its own order. The press is turned away (`busy`), nothing is sent, and the page says why. Once that tab is
 * done, Pay pressed again places the order.
 */
export const PayingInAnotherTab: Story = {
  name: 'W90c: Pay pressed while another tab is paying says so, and sends nothing',
  args: {
    ...PayByCardPaid.args,
    // Deliver's quote takes a moment: that is the wait in which the other tab starts to pay.
    answer: (input) =>
      input.delivery?.method === 'deliver'
        ? new Promise<BagQuoteOutput>((answered) => {
            quoteNow.held = { release: () => answered(TEE_QUOTE) }
          })
        : TEE_QUOTE,
    orders: PAID_ORDER,
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    quoteNow.held = null
    await typeCard(canvas)
    await pause(600)
    await userEvent.click(canvas.getByRole('radio', { name: 'Deliver' }))
    await userEvent.click(payButton())
    await waitFor(() => expect(quoteNow.held).not.toBeNull())
    // The other tab's press takes the browser's lock between its tabs, and holds it while it is with the bank.
    let otherTabDone: () => void = () => {}
    const otherTab = fakes().orders.lock?.(false, () => new Promise<void>((done) => (otherTabDone = done)))
    try {
      releaseQuote()
      await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent('You’re already paying in another tab.'), { timeout: 3000 })
      await waitFor(() => expect(payButton()).not.toHaveAttribute('aria-busy', 'true'))
      await expect(ordersPlaced()).toHaveLength(0)
    } finally {
      otherTabDone()
      await otherTab
    }
    // That tab is done: Pay, pressed again, places the order.
    await userEvent.click(payButton())
    await waitFor(() => expect(ordersPlaced()).toHaveLength(1), { timeout: 3000 })
  },
}

/** W90c (W90b2 noticed 2): the checkout's first quote gets no answer: the checkout's own words, not the sign-in's. */
export const FirstQuoteHasNoAnswer: Story = {
  name: 'W90c: the first quote has no answer: “We couldn’t open the checkout just now.”',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, answer: () => null },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('We couldn’t open the checkout just now. Please try again.', undefined, { timeout: 3000 })).toBeVisible()
    await expect(canvas.queryByText(/sign you in/)).toBeNull()
  },
}

/** S7: an attempt another tab left in this browser (its tab closed part way) is settled here as soon as this tab hears of it. */
export const AnotherTabLeftAnAttempt: Story = {
  name: 'S7: an attempt another tab left is settled here when this tab hears of it (W90b2)',
  args: { bag: TEE_BAG, quote: TEE_QUOTE, newEmail: true, orders: () => fakeOrders({ settle: [settled('not_paid', NOT_PAID)] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByRole('heading', { name: 'Payment' })
    const { orders } = fakes()
    await expect(orders.sent).toHaveLength(0)
    for (const [name, value] of KEPT_ATTEMPT()) orders.kept.set(name, value)
    window.dispatchEvent(new StorageEvent('storage', { key: ATTEMPT_STORAGE_KEY }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await expect(orders.sent.map((request) => request.address)).toEqual(['/api/v1/shop/orders/order-9/settle'])
    await expect(orders.kept.size).toBe(0)
  },
}
