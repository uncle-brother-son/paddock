import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { expect, fireEvent, fn, userEvent, waitFor, within } from 'storybook/test'

import { AccountContext, type Account, type AccountState } from '@/components/frame/useAccount'
import { InfoParts } from '@/components/info/InfoParts'
import { HEALTH_AND_SAFETY, TERMS } from '@/components/info/sample-info'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'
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
  ERRORS_QUOTE,
  MAX_PUBLIC_BAG,
  MAX_PUBLIC_QUOTE,
  maxPublicAnswer,
  MEMBER_SESSION_BAG,
  MEMBER_SESSION_QUOTE,
  MEMBER_WITH_PASS_BAG,
  memberSessionAnswer,
  memberWithPassQuote,
  MERCH_BAG,
  MERCH_QUOTE,
  merchAnswer,
  SAMPLE_OFFERS,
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
   * may come late (a promise) or not at all (null: the Worker or the network gave the quote no answer).
   */
  answer?: (input: BagQuoteInput) => BagQuoteOutput | null | Promise<BagQuoteOutput | null>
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
}

/** Lenis as the story now on show runs it (`smooth`), for a play function to note what it is asked for. */
let running: LenisRef | null = null

/** W90b: the faked Stripe and order routes of the story now on show, and what it was asked, for its play function. */
type Faked = { stripe: FakeStripe; orders: FakeOrders; emailChecks: string[]; codesSent: string[]; quotesAsked: BagQuoteInput[] }
let faked: Faked | null = null
const fakes = (): Faked => {
  if (!faked) throw new Error('This story has drawn no checkout yet')
  return faked
}
/** W90b2: moves the story's sign-in on to its next state (`accounts`), as a sign-in or a log-out does. */
let nextAccount: () => void = () => {}

function Page({ bag, quote, answer, signedIn = false, accounts, quoteWaitMs, initial, checked = false, summaryOpen = false, contactStart = 'guest', smooth = false, stripe, orders, newEmail = false }: Frame) {
  const [made] = useState(() => {
    // The story's bag, once: a paid order's lines then leave it, as on the site (W90b2).
    bagStore.setState({ items: bag })
    faked = { stripe: (stripe ?? fakeStripe)(), orders: (orders ?? (() => fakeOrders({})))(), emailChecks: [], codesSent: [], quotesAsked: [] }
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
      return answer ? answer(input) : quote
    },
    token: async () => (loggedIn.current ? 'token' : null),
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
        ask={seams.ask}
        askDetails={async () => BOB}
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
          verifyCode: async () => 'wrong',
        }}
        stripe={made.stripe}
        orders={made.orders}
        bagReady
        checked={checked}
        summaryOpen={summaryOpen}
        contactStart={contactStart}
        {...(quoteWaitMs === undefined ? {} : { quoteWaitMs })}
        {...(initial ? { initial } : {})}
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

/** Figma "New (all sections)", phone (968:11283): the ORDER SUMMARY bar under the header, the sections beneath it. */
export const NewAllSectionsPhone: Story = {
  name: 'New (all sections), phone',
  args: NewAllSections.args,
  globals: PHONE,
  play: async ({ canvas }) => {
    const bar = await canvas.findByRole('button', { name: /Order Summary/ })
    await expect(bar).toHaveAttribute('aria-expanded', 'false')
    await expect(bar).toHaveTextContent('£193')
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
    await expect(canvas.getByText('Contrast Therapy', { selector: 'p' })).toBeVisible()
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

/** Figma "New (incl Membership)" (960:21133): a guest buying a Core membership; its credit on their own place; the agreement. */
export const NewInclMembership: Story = {
  name: 'New (incl Membership)',
  args: { bag: WITH_MEMBERSHIP_BAG, quote: WITH_MEMBERSHIP_QUOTE, answer: withMembershipAnswer(true) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await canvas.findByText('Log in or create an account')
    await expect(canvas.getByRole('checkbox', { name: 'Membership credit' })).toBeChecked()
    await expect(canvas.getByText('1 used - 3/4 left this month')).toBeVisible()
    await expect(canvas.getByText(/I agree to pay £45 today and £45 monthly from 12 December until I cancel \(2-month minimum\)\./)).toBeVisible()
  },
}

export const NewInclMembershipPhone: Story = { name: 'New (incl Membership), phone', args: NewInclMembership.args, globals: PHONE }

/** Figma "New (Errors)" (975:6575): signed in, Pay pressed with problems: under each field and listed above Pay, each a link to its field. */
export const NewErrors: Story = {
  name: 'New (Errors)',
  args: {
    bag: WITH_MEMBERSHIP_BAG,
    quote: ERRORS_QUOTE,
    answer: withMembershipAnswer(false),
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

/** WQ174 (Wayne, 2 Dec): what the notice above Pay says once the bank has refused the card (Stripe's own line is under the card's fields). */
const CARD_REFUSED = 'Nothing has been charged. Please try again or use another card.'

/**
 * A card the bank refuses: Stripe's own words under the card's fields, nothing held, the bag kept. W90d2 (WQ174): the
 * notice above Pay then says only that nothing was charged, not the Worker's "Your bank didn't confirm the payment…",
 * which is for a 3D Secure check that wasn't completed (the next story but one).
 */
export const CardDeclined: Story = {
  name: 'Card declined: the bank’s words under the card, “Nothing has been charged” above Pay (W90b, WQ174)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ card: { cardWords: 'Your card was declined.' } }), orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] }) },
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
    await expect(await canvas.findByRole('button', { name: 'Google Pay' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Pay Now' })).toBeNull()
  },
}

/** Until Stripe has said which wallets the device has, none is offered: a wallet is never drawn and then taken away. */
export const WalletsNotOfferedUntilStripeSays: Story = {
  name: 'No wallet is offered until Stripe has said the device has it (WQ175)',
  args: { ...PayByCardPaid.args, stripe: () => ({ ...fakeStripe(), wallets: () => new Promise(() => {}) }) },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    await stripeHasSaid()
    await expect(waysToPay(canvasElement)).toEqual([])
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
  },
}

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
    answer: withMembershipAnswer(true),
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
  play: async ({ canvas }) => {
    const button = await canvas.findByRole('button', { name: 'Apple Pay' })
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
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Apple Pay' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Please accept the Terms & Conditions')
    const { orders, stripe } = fakes()
    await expect(stripe.asked).toContain('sheet not opened')
    await expect(orders.sent).toHaveLength(0)
  },
}

/**
 * Stripe says the device has Apple Pay, then draws no button for it after all: its choice goes (WQ175: it was greyed,
 * with a line saying so), and the way to pay goes back to a card, so Pay Now always has something behind it.
 */
export const WalletButtonNotDrawn: Story = {
  name: 'Apple Pay chosen, its button not drawn after all: its choice goes, back to a card (W90b, WQ175)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    initial: { ...READY_TO_PAY, payWith: 'apple_pay' },
    stripe: () => fakeStripe({ drawn: { applePay: false, googlePay: true } }),
    orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    // Stripe has said both are here (Google Pay is offered); Apple Pay's own button then draws nothing, and it goes.
    await canvas.findByRole('radio', { name: 'Google Pay' })
    await waitFor(() => expect(waysToPay(canvasElement)).toEqual(['card', 'google_pay']))
    await expect(canvas.queryByText(/available on this device/)).toBeNull()
    await expect(canvas.getByRole('radio', { name: 'Google Pay' })).toBeEnabled()
    // A card is the way to pay again: its fields, and Pay Now in its place.
    await expect(canvas.getByRole('radio', { name: /^Card/ })).toBeChecked()
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith(...CONFIRMATION))
    // Paid by the card typed in; no wallet's sheet was ever opened.
    const { stripe } = fakes()
    await expect(stripe.asked).toContain('card payment Sam Test HX7 8SW')
    await expect(stripe.asked.filter((line) => line.startsWith('sheet') || line.startsWith('wallet'))).toEqual([])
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
  play: async ({ canvas }) => {
    const button = await canvas.findByRole('button', { name: 'Apple Pay' })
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

/** WQ140: the Worker finds the email has an account when Pay is pressed (it was new when the page asked): the code is sent, and asked for in place in Contact. */
export const EmailOnFileAtPay: Story = {
  name: 'The email has an account after all, found at Pay: the code is sent (W90b, WQ140)',
  args: { ...PayByCardPaid.args, orders: () => fakeOrders({ order: [refusedWith(403, { reason: 'email_needs_code', message: NEEDS_CODE })] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas)
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await canvas.findByText(NEEDS_CODE)
    await expect(canvas.getByText('Sent to sam@example.com')).toBeVisible()
    await expect(canvas.getByRole('group', { name: 'Sign-in code' })).toBeVisible()
    await expect(fakes().codesSent).toEqual(['sam@example.com'])
    // Contact says it where the code is typed: not a second time above Pay.
    await expect(canvas.queryByRole('alert')).toBeNull()
    await expect(bagStore.getState().items).toHaveLength(1)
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
      const base = withMembershipAnswer(true)(input)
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
