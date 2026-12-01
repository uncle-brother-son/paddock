import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { useState } from 'react'
import { expect, fireEvent, fn, userEvent, waitFor } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'
import { ATTEMPT_STORAGE_KEY } from '@/lib/checkout/attempt'
import { NO_PERSON, partyFor, type CheckoutFields } from '@/lib/checkout/form'
import { DURATION_LONG, EASE_SMOOTH } from '@/lib/motion/tokens'
import { bagStore, type BagItem } from '@/lib/shop/bag'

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
import { fakeOrders, fakeStripe, placed, refusedWith, settled, type FakeOrders, type FakeStripe } from './sample-payment'

// W90a: the checkout page as each of Figma's Stage 1 checkout frames draws it (02 Designs - Stage 1), desktop and
// phone, in Dark. Each story's bag is the frame's and the Worker's answer is the sample's (sample-checkout.ts): the
// page shows what the Worker would answer, where Figma's own figures differ (the W90a report lists them).

const SIGNED_IN: Account = {
  state: { status: 'signed_in', me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard'] } },
  check: fn(async () => ({ status: 'signed_in' as const, me: { firstName: 'Bob', email: 'bob@gmail.com', sections: ['dashboard' as const] } })),
  logOut: fn(async () => {}),
}

const INFO: CheckoutProps['info'] = {
  safety: { id: 'safety', label: 'Health & Safety', content: <p className="text-copy-14">The Health & Safety page&apos;s words.</p> },
  eventWaiver: { id: 'eventWaiver', label: 'Event Waiver', content: <p className="text-copy-14">Events settings&apos; terms.</p> },
  terms: { id: 'terms', label: 'Terms & Conditions', content: <p className="text-copy-14">The Terms page&apos;s words.</p> },
}

type Frame = {
  bag: BagItem[]
  quote: BagQuoteOutput
  /** W90a3: an answer that follows what the page sends (the credit ticks); without it every ask gets `quote`. */
  answer?: (input: BagQuoteInput) => BagQuoteOutput
  signedIn?: boolean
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
type Faked = { stripe: FakeStripe; orders: FakeOrders; emailChecks: string[]; codesSent: string[] }
let faked: Faked | null = null
const fakes = (): Faked => {
  if (!faked) throw new Error('This story has drawn no checkout yet')
  return faked
}

function Page({ bag, quote, answer, signedIn = false, initial, checked = false, summaryOpen = false, contactStart = 'guest', smooth = false, stripe, orders, newEmail = false }: Frame) {
  bagStore.setState({ items: bag })
  const [made] = useState(() => {
    faked = { stripe: (stripe ?? fakeStripe)(), orders: (orders ?? (() => fakeOrders({})))(), emailChecks: [], codesSent: [] }
    return faked
  })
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
        ask={async (input) => (answer ? answer(input) : quote)}
        askDetails={async () => BOB}
        askEmail={async (email) => {
          made.emailChecks.push(email)
          return { kind: 'answer', onFile: !newEmail }
        }}
        token={async () => (signedIn ? 'token' : null)}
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
        {...(initial ? { initial } : {})}
      />
    </main>
  )
  return signedIn ? <AccountContext value={SIGNED_IN}>{page}</AccountContext> : page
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
const CONFIRMATION = ['/checkout/confirmation/order-1?token=guest-token-1', { transitionTypes: ['page'] }] as const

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

/** A card the bank refuses: Stripe's own words under the card's fields, the Worker's above Pay, nothing held, the bag kept. */
export const CardDeclined: Story = {
  name: 'Card declined: the bank’s words under the card, nothing held (W90b)',
  args: { ...PayByCardPaid.args, stripe: () => fakeStripe({ card: { cardWords: 'Your card was declined.' } }), orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas, '4000 0000 0000 0002')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await expect(canvas.getByText('Your card was declined.')).toBeVisible()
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

/** 3D Secure given up: Stripe has no words of the card's own; the Worker says the payment wasn't confirmed, and nothing is held. */
export const ThreeDSecureCancelled: Story = {
  name: '3D Secure cancelled: nothing charged, nothing held (W90b)',
  args: { ...PayByCardPaid.args, orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('not_paid', NOT_PAID)] }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await typeCard(canvas, '4000 0027 6000 3184')
    await userEvent.click(canvas.getByRole('button', { name: 'Pay Now' }))
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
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
    // The page asks its quote a second time shortly after the first answer (W90a): that is let land before Pay, so
    // only the ask the refusal brings can show the new figures.
    await new Promise((landed) => setTimeout(landed, 600))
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

/** WQ128: a device with neither wallet: both choices are greyed and can't be made, with a line saying so; the saved card stays the way to pay. */
export const WalletUnavailable: Story = {
  name: 'Apple Pay and Google Pay not on this device (W90b)',
  args: { bag: MAX_PUBLIC_BAG, quote: MAX_PUBLIC_QUOTE, answer: maxPublicAnswer, signedIn: true, stripe: () => fakeStripe({ wallets: { applePay: false, googlePay: false } }) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const apple = await canvas.findByRole('radio', { name: 'Apple Pay' })
    await waitFor(() => expect(apple).toBeDisabled())
    await expect(canvas.getByRole('radio', { name: 'Google Pay' })).toBeDisabled()
    await expect(canvas.getByText('Apple Pay and Google Pay aren’t available on this device.')).toBeVisible()
    await expect(apple).toHaveAccessibleDescription('Apple Pay and Google Pay aren’t available on this device.')
    await expect(canvas.getByRole('radio', { name: /Saved Card \(•••• 1234\)/ })).toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toBeVisible()
  },
}

export const WalletUnavailablePhone: Story = { name: 'Apple Pay and Google Pay not on this device, phone (W90b)', args: WalletUnavailable.args, globals: PHONE }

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
 * Stripe says the device has Apple Pay, then draws no button for it after all: its choice is greyed with the line
 * saying so, and the way to pay goes back to a card, so Pay Now always has something behind it.
 */
export const WalletButtonNotDrawn: Story = {
  name: 'Apple Pay chosen, its button not drawn after all: back to a card (W90b)',
  args: {
    bag: TEE_BAG,
    quote: TEE_QUOTE,
    newEmail: true,
    initial: { ...READY_TO_PAY, payWith: 'apple_pay' },
    stripe: () => fakeStripe({ drawn: { applePay: false, googlePay: true } }),
    orders: () => fakeOrders({ order: [AWAITING_PAYMENT], settle: [settled('paid')] }),
  },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    const apple = await canvas.findByRole('radio', { name: 'Apple Pay' })
    await waitFor(() => expect(apple).toBeDisabled())
    await expect(canvas.getByText('Apple Pay isn’t available on this device.')).toBeVisible()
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
    orders: () => fakeOrders({ settle: [settled('paid')] }, new Map([[ATTEMPT_STORAGE_KEY, JSON.stringify({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: 'guest-token-9' })]])),
  },
  globals: DESKTOP,
  play: async () => {
    await waitFor(() => expect(getRouter().push).toHaveBeenLastCalledWith('/checkout/confirmation/order-9?token=guest-token-9', { transitionTypes: ['page'] }))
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
  args: { ...UnsettledAttemptPaid.args, orders: () => fakeOrders({ settle: [settled('not_paid', NOT_PAID)] }, new Map([[ATTEMPT_STORAGE_KEY, JSON.stringify({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: 'guest-token-9' })]])) },
  globals: DESKTOP,
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent(NOT_PAID))
    await expect(fakes().orders.kept.size).toBe(0)
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(getRouter().push).not.toHaveBeenCalled()
  },
}

const KEPT_ATTEMPT = (): Map<string, string> => new Map([[ATTEMPT_STORAGE_KEY, JSON.stringify({ orderId: 'order-9', key: 'press-key-of-the-last-visit', token: 'guest-token-9' })]])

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
