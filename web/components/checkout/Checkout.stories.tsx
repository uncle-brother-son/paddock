import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { ReactLenis, type LenisRef } from 'lenis/react'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { AccountContext, type Account } from '@/components/frame/useAccount'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import type { BagQuoteInput, BagQuoteOutput } from '@/contracts/bag'
import { NO_PERSON, partyFor, type CheckoutFields } from '@/lib/checkout/form'
import { DURATION_LONG, EASE_SMOOTH } from '@/lib/motion/tokens'
import { bagStore, type BagItem } from '@/lib/shop/bag'

import { Checkout, type CheckoutProps } from './Checkout'
import {
  ALL_SECTIONS_BAG,
  ALL_SECTIONS_QUOTE,
  BOB,
  ERRORS_QUOTE,
  MAX_PUBLIC_BAG,
  MAX_PUBLIC_QUOTE,
  MEMBER_SESSION_BAG,
  MEMBER_SESSION_QUOTE,
  MEMBER_WITH_PASS_BAG,
  memberWithPassQuote,
  MERCH_BAG,
  MERCH_QUOTE,
  SAMPLE_OFFERS,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
} from './sample-checkout'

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
}

/** Lenis as the story now on show runs it (`smooth`), for a play function to note what it is asked for. */
let running: LenisRef | null = null

function Page({ bag, quote, answer, signedIn = false, initial, checked = false, summaryOpen = false, contactStart = 'guest', smooth = false }: Frame) {
  bagStore.setState({ items: bag })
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
        askEmail={async () => ({ kind: 'answer', onFile: true })}
        token={async () => (signedIn ? 'token' : null)}
        auth={{ sendCode: async () => 'sent', verifyCode: async () => 'wrong' }}
        place={fn(async () => ({ kind: 'not_built' as const }))}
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
  args: { bag: ALL_SECTIONS_BAG, quote: ALL_SECTIONS_QUOTE, initial: { address: { firstName: 'Bob', lastName: 'Test', line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' } } },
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
  args: { bag: WITH_MEMBERSHIP_BAG, quote: WITH_MEMBERSHIP_QUOTE },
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
  args: { bag: MEMBER_SESSION_BAG, quote: MEMBER_SESSION_QUOTE, signedIn: true, initial: { parties: { 'line-session': { ...partyFor(undefined, 1), includeMessage: true } } } },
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
  args: { bag: MAX_PUBLIC_BAG, quote: MAX_PUBLIC_QUOTE, signedIn: true },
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
  args: { bag: MERCH_BAG, quote: MERCH_QUOTE, signedIn: true, initial: { deliveryMethod: 'collect', storeCredit: { on: true, amount: '12.00' }, codes: ['WELCOME10', 'PWC-7H3KPKDS'] } },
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
