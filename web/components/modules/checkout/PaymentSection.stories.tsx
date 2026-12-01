import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { painted } from '@/components/ui/story-kit'
import type { BagCheckoutAnswer } from '@/contracts/bag'

import { AlternatePaymentMethods, type AlternatePaymentMethodsProps } from './AlternatePaymentMethods'
import { PaymentMethods, type PaymentMethodsProps } from './PaymentMethods'
import { PaymentSection } from './PaymentSection'

// W90a: Figma "PaymentSection" (950:12276), "PaymentMethods" (952:14973) and "AlternatePaymentMethods" (1157:18172),
// 05 Modules > Checkout, each variant under Figma's name, in Dark. Every figure is as the Worker's quote gives it.

const TERMS: BagCheckoutAnswer['membershipTerms'] = { today: '45.00', recurring: '45.00', billing: 'monthly', renewsFrom: '2026-12-12', minimumMonths: 2 }
const ALL_CREDITS: BagCheckoutAnswer['credits'] = { membership: { used: 1, left: 2, of: 4, boughtHere: false, covers: true }, sessionPass: { used: 0, left: 2, of: 5, boughtHere: false, covers: false }, addOns: { used: 1, left: 0, of: 1, boughtHere: false, covers: true } }
const NONE: BagCheckoutAnswer['credits'] = { membership: null, sessionPass: null, addOns: null }

const credits = (over: Partial<AlternatePaymentMethodsProps> = {}): AlternatePaymentMethodsProps => ({
  credits: NONE,
  storeCredit: null,
  allowed: { membership: true, sessionPass: true, addOns: true },
  onAllowed: fn(),
  storeCreditOn: false,
  storeCreditAmount: '0.00',
  onStoreCredit: fn(),
  ...over,
})

const methods = (over: Partial<PaymentMethodsProps> = {}): PaymentMethodsProps => ({
  device: 'desktop',
  savedCard: null,
  payWith: 'card',
  onPayWith: fn(),
  cardName: '',
  onCardName: fn(),
  cardPostcode: '',
  onCardPostcode: fn(),
  saveOptional: true,
  saveCard: false,
  onSaveCard: fn(),
  membershipTerms: null,
  agreedMembership: false,
  onAgreedMembership: fn(),
  ...over,
})

const meta = {
  title: 'Modules/Checkout/PaymentSection',
  component: PaymentSection,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: { credits: credits(), toPay: '48.00', cardNeeded: true, methods: methods({ saveOptional: false }) },
} satisfies Meta<typeof PaymentSection>

export default meta
type Story = StoryObj<typeof meta>

export const Card: Story = {
  name: 'Type=card',
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('radio', { name: 'Card' })).toBeChecked()
    await expect(canvas.getByText('Card number')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Name on card' })).toBeVisible()
  },
}

export const SavedCard: Story = {
  name: 'Type=saved card',
  args: { credits: credits({ credits: ALL_CREDITS, storeCredit: { available: '12.00', used: '0.00', most: '12.00' } }), methods: methods({ savedCard: { brand: 'visa', last4: '1234' }, payWith: 'saved_card' }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('radio', { name: 'Saved Card (•••• 1234)' })).toBeChecked()
    await expect(canvas.getByRole('radio', { name: 'New Card' })).not.toBeChecked()
    await expect(canvas.getByText('£12 available')).toBeVisible()
  },
}

export const StoreCredit: Story = {
  name: 'Type=store credit',
  args: { toPay: '36.00', credits: credits({ storeCredit: { available: '12.00', used: '12.00', most: '12.00' }, storeCreditOn: true, storeCreditAmount: '12.00' }), methods: methods() },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('spinbutton', { name: 'Store credit to use' })).toHaveValue('12')
    await expect(canvas.getByText('£36 remaining to pay')).toBeVisible()
    await expect(canvas.getByRole('checkbox', { name: 'Save this card for next time (Optional).' })).toBeVisible()
  },
}

export const Membership: Story = {
  name: 'Type=membership',
  args: { credits: credits({ credits: { ...NONE, membership: { used: 1, left: 3, of: 4, boughtHere: true, covers: true } } }), methods: methods({ payWith: 'google_pay', membershipTerms: TERMS, saveOptional: false }) },
  play: async ({ canvas }) => {
    // W90b (WQ128): Pay Now's place is the wallet's own button, so the line names it (a draft: Wayne updates Figma's line).
    await expect(canvas.getByText('Pay with Google Pay using the button below')).toBeVisible()
    await expect(canvas.getByText(/I agree to pay £45 today and £45 monthly from 12 December until I cancel \(2-month minimum\)\./)).toBeVisible()
  },
}

export const Nothing: Story = {
  name: 'PaymentMethods Type=nothing',
  args: { cardNeeded: false, toPay: '0.00' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Nothing left to pay')).toBeVisible()
  },
}

// --- W90b: Stripe's own card fields in the boxes (here a faked Stripe's: plain fields drawn with the look the page
// reads from its tokens), and a wallet this device hasn't.

/** One faked Stripe for these stories (its fields take anything typed). */
const STRIPE = fakeStripe()

/**
 * The card's number, expiry and security code are Stripe's fields, mounted in Figma's boxes with Figma's prompts, in
 * the checkout's own text style (Copy 14, Text/Primary, the site's font), the same height as the page's own fields.
 * While Stripe's field has focus its box is the Input's focus state (Surface/Card Selected).
 */
export const CardFieldsFromStripe: Story = {
  name: 'Type=card, Stripe’s fields in the boxes (W90b)',
  args: { methods: methods({ saveOptional: false, card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  play: async ({ canvas, canvasElement }) => {
    const number = await canvas.findByRole('textbox', { name: 'Card number' })
    const name = canvas.getByRole('textbox', { name: 'Name on card' })
    for (const prompt of ['Expiry (MM/YY)', 'Security code']) await expect(canvas.getByRole('textbox', { name: prompt })).toBeVisible()
    const box = number.closest<HTMLElement>('[data-stripe-field]')
    if (!box) throw new Error('The card number has no box')
    // Drawn as the page's own fields are: the same type, colour and height.
    await expect([getComputedStyle(number).fontSize, getComputedStyle(number).fontFamily]).toEqual([getComputedStyle(name).fontSize, getComputedStyle(name).fontFamily])
    await expect(getComputedStyle(number).color).toBe(painted(box, 'text-text-primary', 'color'))
    await expect(Math.round(box.getBoundingClientRect().height)).toBe(Math.round(name.getBoundingClientRect().height))
    await expect(getComputedStyle(box).backgroundColor).toBe(painted(box, 'bg-surface-card'))
    await userEvent.click(number)
    const focused = painted(box, 'bg-surface-card-selected')
    await waitFor(() => expect(getComputedStyle(box).backgroundColor).toBe(focused))
    // The three boxes are where Stripe's fields are, and nothing of a card is a field of the page's own.
    await expect(canvasElement.querySelectorAll('[data-stripe-field] [data-fake-stripe]')).toHaveLength(3)
  },
}

/** The same in Light: the look is read from the tokens where each box is drawn, so Stripe's fields follow the theme. */
export const CardFieldsFromStripeLight: Story = {
  ...CardFieldsFromStripe,
  name: 'Type=card, Stripe’s fields in the boxes, Light (W90b)',
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
}

/**
 * What is wrong with the card: each field's words beneath it (Figma's Input, State=error: Surface/Card Error and the
 * words in Text/Error), and the bank's own words for a card it refused beneath the card's fields.
 */
export const CardFieldsWithErrors: Story = {
  name: 'Type=card, the card’s errors (W90b)',
  args: {
    methods: methods({
      saveOptional: false,
      card: {
        seam: STRIPE,
        onChange: fn(),
        errors: { cardNumber: 'Your card number is incomplete.', cardExpiry: 'Enter your card’s expiry date.', cardCvc: 'Enter your card’s security code.', name: 'Enter the name on your card.', postcode: 'Enter your card’s postcode.', card: 'Your card was declined.' },
      },
    }),
  },
  play: async ({ canvas }) => {
    const number = await canvas.findByRole('textbox', { name: 'Card number' })
    const box = number.closest<HTMLElement>('[data-stripe-field]')
    if (!box) throw new Error('The card number has no box')
    await expect(getComputedStyle(box).backgroundColor).toBe(painted(box, 'bg-surface-card-error'))
    const words = canvas.getByText('Your card number is incomplete.')
    await expect(getComputedStyle(words).color).toBe(painted(box, 'text-text-error', 'color'))
    await expect(box).toHaveAccessibleDescription('Your card number is incomplete.')
    for (const line of ['Enter your card’s expiry date.', 'Enter your card’s security code.', 'Enter the name on your card.', 'Enter your card’s postcode.', 'Your card was declined.']) await expect(canvas.getByText(line)).toBeVisible()
  },
}

export const CardFieldsWithErrorsPhone: Story = {
  name: 'Type=card, the card’s errors, phone (W90b)',
  args: { methods: methods({ ...CardFieldsWithErrors.args?.methods, device: 'mobile' } as Partial<PaymentMethodsProps>) },
  globals: { theme: 'dark', viewport: { value: 'mobile', isRotated: false } },
}

/** WQ128: a wallet this device hasn't is greyed and can't be chosen, with a line saying so under the ways to pay. */
export const WalletsNotOnThisDevice: Story = {
  name: 'A wallet this device hasn’t (W90b)',
  args: { methods: methods({ saveOptional: false, unavailable: ['apple_pay'] }) },
  play: async ({ canvas }) => {
    const apple = canvas.getByRole('radio', { name: 'Apple Pay' })
    await expect(apple).toBeDisabled()
    await expect(apple).toHaveAccessibleDescription('Apple Pay isn’t available on this device.')
    await expect(canvas.getByRole('radio', { name: 'Google Pay' })).toBeEnabled()
    await userEvent.click(canvas.getByText('Apple Pay', { selector: 'span' }))
    await expect(apple).not.toBeChecked()
    await expect(canvas.getByRole('radio', { name: 'Card' })).toBeChecked()
  },
}

export const WalletsNotOnThisDevicePhone: Story = {
  name: 'Neither wallet on this device, phone (W90b)',
  args: { methods: methods({ saveOptional: false, device: 'mobile', unavailable: ['apple_pay', 'google_pay'] }) },
  globals: { theme: 'dark', viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas }) => {
    for (const name of ['Apple Pay', 'Google Pay']) await expect(canvas.getByRole('radio', { name })).toBeDisabled()
    await expect(canvas.getByText('Apple Pay and Google Pay aren’t available on this device.')).toBeVisible()
  },
}

type Device = 'desktop' | 'mobile'
const TYPES = { card: { payWith: 'card' }, saved: { payWith: 'saved_card', savedCard: { brand: 'visa', last4: '1234' } }, apple: { payWith: 'apple_pay' }, google: { payWith: 'google_pay' } } as const

const methodsStory = (device: Device, type: keyof typeof TYPES): Story => ({
  name: `PaymentMethods Device=${device}, Type=${type}`,
  globals: { theme: 'dark', viewport: { value: device, isRotated: false } },
  render: () => <PaymentMethods {...methods({ device, membershipTerms: type === 'saved' ? null : TERMS, saveOptional: type === 'card', ...TYPES[type] })} />,
})

export const MethodsDesktopCard = methodsStory('desktop', 'card')
export const MethodsMobileCard = methodsStory('mobile', 'card')
export const MethodsDesktopSaved = methodsStory('desktop', 'saved')
export const MethodsMobileSaved = methodsStory('mobile', 'saved')
export const MethodsDesktopApple = methodsStory('desktop', 'apple')
export const MethodsMobileApple = methodsStory('mobile', 'apple')
export const MethodsDesktopGoogle = methodsStory('desktop', 'google')
export const MethodsMobileGoogle = methodsStory('mobile', 'google')

export const AlternateDefault: Story = {
  name: 'AlternatePaymentMethods Type=Default',
  render: () => <AlternatePaymentMethods {...credits({ credits: ALL_CREDITS, storeCredit: { available: '12.00', used: '0.00', most: '12.00' } })} />,
  play: async ({ canvas }) => {
    for (const name of ['Store Credit', 'Session pass', 'Membership credit', 'Add-on credit']) await expect(canvas.getByRole('checkbox', { name })).toBeVisible()
    await expect(canvas.getByText('1 used - 2/4 left this month')).toBeVisible()
    await expect(canvas.getByText('0 used - 2/5 left')).toBeVisible()
  },
}

/**
 * W90a2 (the lead's call): a kind the customer has that covers nothing in this order (here the pass beside sessions it
 * can't pay for: W90a3, the Worker's `covers` false) is drawn disabled and empty, as Figma's Session pass; the kinds the
 * order uses stay ticked. Unticked by the customer, the same row stays as it is, so it can be ticked again.
 */
export const AlternateCoversNothing: Story = {
  name: 'AlternatePaymentMethods, a credit that covers nothing',
  render: () => <AlternatePaymentMethods {...credits({ credits: ALL_CREDITS })} />,
  play: async ({ canvas, canvasElement }) => {
    const pass = canvas.getByRole('checkbox', { name: 'Session pass' })
    await expect([pass.hasAttribute('disabled'), (pass as HTMLInputElement).checked]).toEqual([true, false])
    for (const name of ['Membership credit', 'Add-on credit']) await expect(canvas.getByRole('checkbox', { name })).toBeChecked()
    const rows = [...canvasElement.querySelectorAll<HTMLElement>('[data-checkbox]')]
    const fill = (row: HTMLElement | undefined) => (row ? getComputedStyle(row).backgroundColor : '')
    // Surface/Card Disabled under the pass; Surface/Card under the others (as Checkbox's Disabled=yes draws it).
    await expect(fill(rows[0])).not.toBe(fill(rows[1]))
    await expect(fill(rows[1])).toBe(fill(rows[2]))
  },
}

const COULD_COVER_TICKS = fn()

/**
 * W90a3: a pass beside a membership that took the place uses none of it, but would take the place were the membership
 * unticked (the Worker's `covers`): it is drawn ticked, and unticking it is the customer's.
 */
export const AlternateCouldCover: Story = {
  name: 'AlternatePaymentMethods, a credit that could cover the place (W90a3)',
  render: () => <AlternatePaymentMethods {...credits({ credits: { ...ALL_CREDITS, sessionPass: { used: 0, left: 2, of: 5, boughtHere: false, covers: true } }, onAllowed: COULD_COVER_TICKS })} />,
  play: async ({ canvas }) => {
    const pass = canvas.getByRole('checkbox', { name: 'Session pass' })
    await expect([pass.hasAttribute('disabled'), (pass as HTMLInputElement).checked]).toEqual([false, true])
    await userEvent.click(pass)
    await expect(COULD_COVER_TICKS).toHaveBeenCalledWith({ sessionPass: false })
  },
}

export const AlternateUntickedStaysOpen: Story = {
  name: 'AlternatePaymentMethods, a credit unticked',
  render: () => <AlternatePaymentMethods {...credits({ credits: ALL_CREDITS, allowed: { membership: true, sessionPass: false, addOns: true } })} />,
  play: async ({ canvas }) => {
    const pass = canvas.getByRole('checkbox', { name: 'Session pass' })
    await expect([pass.hasAttribute('disabled'), (pass as HTMLInputElement).checked]).toEqual([false, false])
  },
}
