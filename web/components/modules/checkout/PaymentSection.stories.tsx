import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { fakeStripe } from '@/components/checkout/sample-payment'
import { painted, whenStill } from '@/components/ui/story-kit'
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
  // Both wallets, as every Figma variant draws them (W90d2, WQ175: the page gives only those the device has).
  wallets: ['apple_pay', 'google_pay'],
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
    // W92x (WQ217): the numbers' setting is read from the box and handed over with the rest (the fake sets what Stripe
    // would be given on the field itself, so this is what the look carried, not what the box passed down).
    await expect(number.style.fontVariantNumeric).toBe('lining-nums proportional-nums')
    await expect(getComputedStyle(number).color).toBe(painted(box, 'text-text-primary', 'color'))
    await expect(Math.round(box.getBoundingClientRect().height)).toBe(Math.round(name.getBoundingClientRect().height))
    await expect(getComputedStyle(box).backgroundColor).toBe(painted(box, 'bg-surface-card'))
    await userEvent.click(number)
    await expect(number).toHaveFocus()
    // The box has been told, and its colour has finished fading (W108: waited for itself, however slowly the browser draws).
    await waitFor(() => expect(box).toHaveClass('bg-surface-card-selected'))
    await whenStill(box)
    await expect(getComputedStyle(box).backgroundColor).toBe(painted(box, 'bg-surface-card-selected'))
    // The three boxes are where Stripe's fields are, and nothing of a card is a field of the page's own.
    await expect(canvasElement.querySelectorAll('[data-stripe-field] [data-fake-stripe]')).toHaveLength(3)
  },
}

/**
 * W129 (WQ462, Wayne, 19 Dec; not drawn): a card the browser fills in looks as one typed in. Stripe.js then writes its
 * own pale yellow on the element each field is mounted in; it never shows, so the box's own fill does, resting and with
 * focus. (The fake never does this, so the colour is written here as Stripe writes it.)
 */
export const CardFieldsFilledByTheBrowser: Story = {
  name: 'Type=card, filled in by the browser: no yellow (W129, not drawn)',
  args: { methods: methods({ saveOptional: false, card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  play: async ({ canvas, canvasElement }) => {
    const number = await canvas.findByRole('textbox', { name: 'Card number' })
    const mounts = [...canvasElement.querySelectorAll<HTMLElement>('[data-stripe-mount]')]
    await expect(mounts).toHaveLength(3)
    const box = number.closest<HTMLElement>('[data-stripe-field]') as HTMLElement
    for (const mount of mounts) mount.style.backgroundColor = '#faffbd'
    const shown = () => mounts.map((mount) => getComputedStyle(mount).backgroundColor)
    await expect(shown()).toEqual(Array(3).fill('rgba(0, 0, 0, 0)'))
    await expect(getComputedStyle(box).backgroundColor).toBe(painted(box, 'bg-surface-card'))
    await userEvent.click(number)
    await waitFor(() => expect(box).toHaveClass('bg-surface-card-selected'))
    await expect(shown()).toEqual(Array(3).fill('rgba(0, 0, 0, 0)'))
  },
}

/** The same in Light: the look is read from the tokens where each box is drawn, so Stripe's fields follow the theme. */
export const CardFieldsFromStripeLight: Story = {
  ...CardFieldsFromStripe,
  name: 'Type=card, Stripe’s fields in the boxes, Light (W90b)',
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
}

/**
 * WQ252 (Wayne, 10 Dec; not drawn): under 768px wide Stripe's fields are handed 16px, as the page's own fields have, so a
 * phone doesn't zoom the page in as one takes focus. (The fake sets what Stripe would be given on the field itself: this
 * is the size the look carried.)
 */
export const CardFieldsFromStripePhone: Story = {
  name: 'Type=card, Stripe’s fields at 16px on a phone (WQ252, not drawn)',
  args: { methods: methods({ device: 'mobile', saveOptional: false, card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  globals: { theme: 'dark', viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas }) => {
    const number = await canvas.findByRole('textbox', { name: 'Card number' })
    const stripes = [number, canvas.getByRole('textbox', { name: 'Expiry (MM/YY)' }), canvas.getByRole('textbox', { name: 'Security code' })]
    await expect(stripes.map((field) => field.style.fontSize)).toEqual(['16px', '16px', '16px'])
    for (const name of ['Name on card', 'Postcode']) await expect(getComputedStyle(canvas.getByRole('textbox', { name })).fontSize).toBe('16px')
    // Still the page's own fields' height.
    const stripeBox = number.closest<HTMLElement>('[data-stripe-field]') as HTMLElement
    await expect(Math.round(stripeBox.getBoundingClientRect().height)).toBe(Math.round(canvas.getByRole('textbox', { name: 'Name on card' }).getBoundingClientRect().height))
  },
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

// --- W90d2 (WQ175; Wayne, 2 Dec): a wallet this device can't pay with is not drawn (W90b greyed it, with a line saying
// so). Figma draws every arrangement with both wallets, so the three below are not drawn (the W90d2 report lists them):
// they are the component's own layout with the missing options left out, as Figma's auto layout would leave them.

const PHONE = { theme: 'dark', viewport: { value: 'mobile', isRotated: false } }
const optionOf = (radio: HTMLElement) => radio.closest('[data-payment-method]') as HTMLElement
const box = (element: Element) => element.getBoundingClientRect()
const values = (radios: HTMLElement[]) => radios.map((radio) => radio.getAttribute('value'))

/** One wallet only: the row holds two, sharing it equally (each fills it, as Figma's three do), 2px apart; nothing says the other is missing. */
export const OneWalletOnly: Story = {
  name: 'One wallet only: a row of two (WQ175)',
  args: { methods: methods({ saveOptional: false, wallets: ['google_pay'] }) },
  play: async ({ canvas, canvasElement, args }) => {
    const radios = canvas.getAllByRole('radio')
    await expect(values(radios)).toEqual(['card', 'google_pay'])
    await expect(canvas.queryByText('Apple Pay')).toBeNull()
    await expect(canvas.queryByText(/available on this device/)).toBeNull()
    const row = box(canvasElement.querySelector('[data-checkout-methods-row]') as HTMLElement)
    const [card, google] = radios.map((radio) => box(optionOf(radio))) as [DOMRect, DOMRect]
    // The two fill the row between them: the same width each, 2px apart, from edge to edge.
    await expect([Math.round(card.width * 10), Math.round(google.left - card.right), Math.round(card.left - row.left), Math.round(row.right - google.right)]).toEqual([Math.round(google.width * 10), 2, 0, 0])
    await userEvent.click(canvas.getByText('Google Pay', { selector: 'span' }))
    await expect(args.methods.onPayWith).toHaveBeenCalledWith('google_pay')
  },
}

export const OneWalletOnlyPhone: Story = {
  name: 'One wallet only, phone: a stack of two (WQ175)',
  args: { methods: methods({ saveOptional: false, device: 'mobile', wallets: ['apple_pay'], card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await expect(values(canvas.getAllByRole('radio'))).toEqual(['card', 'apple_pay'])
    // The chosen one is opened (Figma's SelectedOption), the other a plain option 2px beneath it.
    const opened = canvasElement.querySelector('[data-selected-option]') as HTMLElement
    const apple = optionOf(canvas.getByRole('radio', { name: 'Apple Pay' }))
    await expect(Math.round(box(apple).top - box(opened).bottom)).toBe(2)
    await expect(canvas.queryByText('Google Pay')).toBeNull()
  },
}

/**
 * Neither wallet and no saved card: nothing to choose, so no choice is drawn. "All payments are secure and encrypted.",
 * then the card's fields 16px below it (the section's own gap) at the section's whole width, then the Save tick.
 */
export const NeitherWalletNoSavedCard: Story = {
  name: 'Neither wallet, no saved card: the card fields straight away (WQ175)',
  args: { methods: methods({ saveOptional: true, wallets: [], card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    await expect(canvas.queryAllByRole('radio')).toHaveLength(0)
    await expect(canvas.queryByRole('radiogroup')).toBeNull()
    await expect(canvasElement.querySelector('[data-selected-option]')).toBeNull()
    const methodsBox = canvasElement.querySelector('[data-checkout-methods]') as HTMLElement
    await expect(methodsBox).toHaveAttribute('data-checkout-choice', 'none')
    const note = box(canvas.getByText('All payments are secure and encrypted.'))
    const fields = box(canvasElement.querySelector('[data-checkout-card-fields]') as HTMLElement)
    const save = box(canvas.getByRole('checkbox', { name: 'Save this card for next time (Optional).' }).closest('[data-checkbox]') as HTMLElement)
    await expect([Math.round(fields.top - note.bottom), Math.round(save.top - fields.bottom), Math.round(fields.width)]).toEqual([16, 16, Math.round(box(methodsBox).width)])
    // A CheckoutNotice link can still go to the ways to pay.
    await expect([methodsBox.id.length > 0, methodsBox.tabIndex]).toEqual([true, -1])
  },
}

export const NeitherWalletNoSavedCardPhone: Story = {
  name: 'Neither wallet, no saved card, phone (WQ175)',
  args: { methods: methods({ saveOptional: true, device: 'mobile', wallets: [], card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  globals: PHONE,
  play: NeitherWalletNoSavedCard.play!,
}

/**
 * WQ252: the window crossing 768px with the card's fields already in the page (a phone turned on its side), which with
 * nothing to choose keeps the very same fields. Stripe's are told their size again where they stand (its frames are out
 * of the stylesheet's reach), so they stay the page's own fields' size, and what was typed stays. The story makes the
 * window it is drawn in wide, then puts it back.
 */
export const CrossingTheWidth: Story = {
  name: 'The window crossing 768px: Stripe’s fields follow (WQ252, not drawn)',
  args: NeitherWalletNoSavedCardPhone.args!,
  globals: PHONE,
  play: async ({ canvas }) => {
    const frame = window.frameElement as HTMLElement | null
    if (!frame) throw new Error('The story has no frame to widen')
    const number = await canvas.findByRole('textbox', { name: 'Card number' })
    const name = canvas.getByRole('textbox', { name: 'Name on card' })
    const sizes = () => [number.style.fontSize, getComputedStyle(name).fontSize]
    await expect(sizes()).toEqual(['16px', '16px'])
    await userEvent.type(number, '4242')
    const narrow = frame.style.width
    frame.style.width = '1024px'
    try {
      await waitFor(() => expect(sizes()).toEqual(['14px', '14px']))
      await expect([number.isConnected, (number as HTMLInputElement).value]).toEqual([true, '4242'])
    } finally {
      frame.style.width = narrow
    }
    await waitFor(() => expect(sizes()).toEqual(['16px', '16px']))
  },
}

/** Neither wallet, a saved card: two choices. From 768px the saved card on its own row (as drawn) and New Card alone in the row beneath, its whole width, 16px below. */
export const NeitherWalletSavedCard: Story = {
  name: 'Neither wallet, a saved card: Saved Card and New Card (WQ175)',
  args: { methods: methods({ wallets: [], savedCard: { brand: 'visa', last4: '1234' }, payWith: 'saved_card' }) },
  play: async ({ canvas, args }) => {
    const radios = canvas.getAllByRole('radio')
    await expect(values(radios)).toEqual(['saved_card', 'card'])
    await expect(canvas.getByRole('radio', { name: 'Saved Card (•••• 1234)' })).toBeChecked()
    const [saved, fresh] = radios.map((radio) => box(optionOf(radio))) as [DOMRect, DOMRect]
    await expect([Math.round(fresh.width), Math.round(fresh.left), Math.round(fresh.top - saved.bottom)]).toEqual([Math.round(saved.width), Math.round(saved.left), 16])
    await userEvent.click(canvas.getByText('New Card', { selector: 'span' }))
    await expect(args.methods.onPayWith).toHaveBeenCalledWith('card')
  },
}

/** The same with New Card chosen: its fields beneath the two. */
export const NeitherWalletSavedCardNewChosen: Story = {
  name: 'Neither wallet, a saved card, New Card chosen (WQ175)',
  args: { methods: methods({ wallets: [], savedCard: { brand: 'visa', last4: '1234' }, payWith: 'card', card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('radio', { name: 'New Card' })).toBeChecked()
    await expect(await canvas.findByRole('textbox', { name: 'Card number' })).toBeVisible()
  },
}

/** On a phone: the stack of two, 2px apart, each with its marks. */
export const NeitherWalletSavedCardPhone: Story = {
  name: 'Neither wallet, a saved card, phone (WQ175)',
  args: { methods: methods({ device: 'mobile', wallets: [], savedCard: { brand: 'visa', last4: '1234' }, payWith: 'saved_card' }) },
  globals: PHONE,
  play: async ({ canvas }) => {
    const radios = canvas.getAllByRole('radio')
    await expect(values(radios)).toEqual(['saved_card', 'card'])
    const [saved, fresh] = radios.map((radio) => box(optionOf(radio))) as [DOMRect, DOMRect]
    await expect([Math.round(fresh.width), Math.round(fresh.top - saved.bottom)]).toEqual([Math.round(saved.width), 2])
  },
}

/** The opened option on a phone: its box's padding (left, right, top, bottom), the gap under its radio row, that row's own side padding, and how far in the radio stands. */
const openedOption = (canvasElement: HTMLElement) => {
  const opened = canvasElement.querySelector('[data-selected-option]') as HTMLElement
  const row = opened.querySelector('label') as HTMLElement
  const [style, rowStyle] = [getComputedStyle(opened), getComputedStyle(row)]
  const radio = row.firstElementChild as HTMLElement
  return {
    opened,
    paddings: [style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom],
    gap: style.rowGap,
    rowSides: [rowStyle.paddingLeft, rowStyle.paddingRight],
    radioIn: Math.round(box(radio).left - box(opened).left),
    inside: Math.round(box(opened).width - 32),
  }
}

/**
 * W90d3 (W90d2 noticed 2; Figma PaymentMethods Device=mobile, Type=apple 975:5692, read fresh): a wallet's opened box
 * has 16px at its sides, 16 above and below, and 12 under its radio row, which has no side padding of its own. With a
 * membership the agreement comes first, then the line, each filling the box between its paddings (311 of 343).
 */
export const WalletOpenedBoxPhone: Story = {
  name: 'A wallet’s opened box on a phone: 16px at its sides, as drawn (W90d3)',
  args: { methods: methods({ device: 'mobile', payWith: 'apple_pay', membershipTerms: TERMS, saveOptional: false }) },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const wallet = openedOption(canvasElement)
    await expect([wallet.paddings, wallet.gap, wallet.rowSides, wallet.radioIn]).toEqual([['16px', '16px', '16px', '16px'], '12px', ['0px', '0px'], 16])
    const line = canvas.getByText('Pay with Apple Pay using the button below')
    await expect([Math.round(box(line).left - box(wallet.opened).left), Math.round(box(line).width)]).toEqual([16, wallet.inside])
    const agreement = canvas.getByRole('checkbox', { name: /I agree to pay/ }).closest('[data-checkbox]') as HTMLElement
    await expect([Math.round(box(agreement).left - box(wallet.opened).left), Math.round(box(agreement).width)]).toEqual([16, wallet.inside])
    // The agreement, then the line.
    await expect(agreement.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  },
}

/** The same for Google Pay (Type=google 975:5712). */
export const GoogleOpenedBoxPhone: Story = {
  name: 'Google Pay’s opened box on a phone: 16px at its sides (W90d3)',
  args: { methods: methods({ device: 'mobile', payWith: 'google_pay', saveOptional: false }) },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    const wallet = openedOption(canvasElement)
    await expect([wallet.paddings, wallet.gap, wallet.rowSides, wallet.radioIn]).toEqual([['16px', '16px', '16px', '16px'], '12px', ['0px', '0px'], 16])
    const line = canvas.getByText('Pay with Google Pay using the button below')
    await expect([Math.round(box(line).left - box(wallet.opened).left), Math.round(box(line).width)]).toEqual([16, wallet.inside])
  },
}

/** A card's opened box is as it was (Type=card 975:5447): 12px at its sides and 4 more on its radio row, so its radio stands 16px in too. */
export const CardOpenedBoxPhone: Story = {
  name: 'A card’s opened box on a phone: 12px at its sides and 4 on its radio row, as drawn',
  args: { methods: methods({ device: 'mobile', payWith: 'card', saveOptional: true, card: { seam: STRIPE, onChange: fn(), errors: {} } }) },
  globals: PHONE,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByRole('textbox', { name: 'Card number' })
    const card = openedOption(canvasElement)
    await expect([card.paddings, card.gap, card.rowSides, card.radioIn]).toEqual([['12px', '12px', '16px', '16px'], '12px', ['4px', '4px'], 16])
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

/**
 * W92c2 (WQ201), not drawn: the add-on row with bonus add-on credits left after the order ("+ 2 bonus"), and with only a
 * bonus left where the plan gives none ("2 bonus left"). Words for Wayne. On a phone the note wraps inside the row.
 */
export const AlternateBonusAddOnCredits: Story = {
  name: 'AlternatePaymentMethods, bonus add-on credits (W92c2, not drawn)',
  render: () => (
    <div className="flex flex-col gap-32">
      <AlternatePaymentMethods {...credits({ credits: { ...ALL_CREDITS, addOns: { used: 1, left: 0, of: 1, boughtHere: false, covers: true, bonus: 2 } } })} />
      <AlternatePaymentMethods {...credits({ credits: { ...NONE, addOns: { used: 1, left: 0, of: null, boughtHere: false, covers: true, bonus: 2 } } })} />
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('1 used - 0/1 left this month + 2 bonus')).toBeVisible()
    await expect(canvas.getByText('1 used - 2 bonus left')).toBeVisible()
    await expect(canvasElement.scrollWidth).toBe(canvasElement.clientWidth)
  },
}

export const AlternateBonusAddOnCreditsPhone: Story = {
  ...AlternateBonusAddOnCredits,
  name: 'AlternatePaymentMethods, bonus add-on credits, on a phone (W92c2, not drawn)',
  globals: PHONE,
}

export const AlternateUntickedStaysOpen: Story = {
  name: 'AlternatePaymentMethods, a credit unticked',
  render: () => <AlternatePaymentMethods {...credits({ credits: ALL_CREDITS, allowed: { membership: true, sessionPass: false, addOns: true } })} />,
  play: async ({ canvas }) => {
    const pass = canvas.getByRole('checkbox', { name: 'Session pass' })
    await expect([pass.hasAttribute('disabled'), (pass as HTMLInputElement).checked]).toEqual([false, false])
  },
}
