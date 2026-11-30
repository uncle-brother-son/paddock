import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent } from 'storybook/test'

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
    await expect(canvas.getByText('Pay with Google Pay when you press Pay now')).toBeVisible()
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
