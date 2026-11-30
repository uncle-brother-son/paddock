import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent } from 'storybook/test'
import { useState } from 'react'

import { ALL_SECTIONS_BAG, ALL_SECTIONS_QUOTE, MERCH_BAG, MERCH_QUOTE } from '@/components/checkout/sample-checkout'
import { summaryItems, summaryTotals } from '@/lib/checkout/summary'

import { CheckoutNotice } from './CheckoutNotice'
import { ConfirmSection, type ConfirmSectionProps } from './ConfirmSection'
import { DiscountGiftCardField, type DiscountGiftCardFieldProps } from './DiscountGiftCardField'
import { OrderSummary } from './OrderSummary'

// W90a: Figma "OrderSummary" (968:11846; the desktop as the Stage 1 pages draw it), "DiscountGiftCardField"
// (1164:11832), "CheckoutNotice" (1166:11851) and "ConfirmSection" (950:12518), 05 Modules > Checkout, each variant
// under Figma's name, in Dark.

const codes = (over: Partial<DiscountGiftCardFieldProps> = {}): DiscountGiftCardFieldProps => ({ value: '', onValue: fn(), onApply: fn(), applying: false, error: null, applied: [], onRemove: fn(), ...over })

const ALL = { items: summaryItems(ALL_SECTIONS_BAG, ALL_SECTIONS_QUOTE), totals: summaryTotals(ALL_SECTIONS_QUOTE) }

function PhoneSummary() {
  const [open, setOpen] = useState(false)
  return <OrderSummary device="mobile" {...ALL} codes={codes()} open={open} onToggle={() => setOpen((now) => !now)} />
}

const meta = {
  title: 'Modules/Checkout/OrderSummary',
  component: OrderSummary,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[464px]">{Story()}</div>],
  args: { device: 'desktop', ...ALL, codes: codes() },
} satisfies Meta<typeof OrderSummary>

export default meta
type Story = StoryObj<typeof meta>

export const Desktop: Story = {
  name: 'Open=yes, Device=desktop',
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Subtotal')).toBeVisible()
    await expect(canvas.getByText('£193')).toBeVisible()
    await expect(canvas.getByText('2 people - £15')).toBeVisible()
  },
}

/** "Account holder (Merch)": the codes applied, and what each takes off. */
export const DesktopCodesApplied: Story = {
  name: 'Device=desktop, codes applied',
  args: {
    items: summaryItems(MERCH_BAG, MERCH_QUOTE),
    totals: summaryTotals(MERCH_QUOTE),
    codes: codes({ applied: [{ code: 'WELCOME10', chip: 'WELCOME10', line: null }, { code: 'PWC-7H3KPKDS', chip: '••••PKDS', line: 'Gift card ••••PKDS: £20 used - £30 left on this card' }] }),
  },
}

export const MobileClosed: Story = {
  name: 'Open=no, Device=mobile (pressed: Open=yes)',
  globals: { theme: 'dark', viewport: { value: 'mobile', isRotated: false } },
  render: () => <PhoneSummary />,
  play: async ({ canvas }) => {
    const bar = canvas.getByRole('button', { name: /Order Summary/ })
    await expect(bar).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(bar)
    await expect(bar).toHaveAttribute('aria-expanded', 'true')
    await expect(canvas.getByText('Standard UK Delivery')).toBeVisible()
  },
}

export const CodesEmpty: Story = { name: 'DiscountGiftCardField State=empty', render: () => <DiscountGiftCardField {...codes()} /> }
export const CodesApplying: Story = {
  name: 'DiscountGiftCardField State=applying',
  render: () => <DiscountGiftCardField {...codes({ value: 'WELCOME10', applying: true })} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Checking code…', { selector: 'p' })).toBeVisible()
  },
}
export const CodesError: Story = { name: 'DiscountGiftCardField State=error', render: () => <DiscountGiftCardField {...codes({ value: 'WELCOM10', error: "We don't recognise this code." })} /> }
export const CodesApplied: Story = {
  name: 'DiscountGiftCardField State=applied',
  render: () => <DiscountGiftCardField {...codes({ applied: [{ code: 'WELCOME10', chip: 'WELCOME10', line: null }, { code: 'PWC-7H3KPKDS', chip: '••••PKDS', line: 'Gift card ••••PKDS: £20 used - £30 left on this card' }] })} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Remove ••••PKDS' })).toBeVisible()
  },
}

export const NoticeErrors: Story = {
  name: 'CheckoutNotice Type=errors',
  render: () => (
    <CheckoutNotice
      notice={{
        type: 'errors',
        problems: [
          { path: 'bookings.0.guests.0.dateOfBirth', message: 'Enter a date of birth.', fieldId: 'a' },
          { path: 'bookings.0.guestsOver18Confirmed', message: 'Please confirm everyone else is 18 or over.', fieldId: 'b' },
          { path: 'agreed.terms', message: 'Please accept the Terms & Conditions', fieldId: 'c' },
        ],
      }}
    />
  ),
}
export const NoticePaymentNotConfirmed: Story = { name: 'CheckoutNotice Type=payment not confirmed', render: () => <CheckoutNotice notice={{ type: 'payment not confirmed' }} /> }
export const NoticeTotalChanged: Story = { name: 'CheckoutNotice Type=total changed', render: () => <CheckoutNotice notice={{ type: 'total changed', total: '£48' }} /> }

const confirm = (over: Partial<ConfirmSectionProps>): ConfirmSectionProps => ({ ticks: { safety: true, eventWaiver: true }, agreed: { terms: false, safety: false, eventWaiver: false }, onAgreed: fn(), onOpen: fn(), nothingToPay: false, paying: false, onPay: fn(), ...over })

export const ConfirmAll: Story = {
  name: 'ConfirmSection Types=All',
  render: () => <ConfirmSection {...confirm({})} />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Terms & Conditions' }))
    await expect(canvas.getByRole('checkbox', { name: /^I agree to the Terms & Conditions/ })).not.toBeChecked()
  },
}
export const ConfirmBooking: Story = { name: 'ConfirmSection Types=Booking', render: () => <ConfirmSection {...confirm({ ticks: { safety: true, eventWaiver: false } })} /> }
export const ConfirmEvent: Story = { name: 'ConfirmSection Types=Event', render: () => <ConfirmSection {...confirm({ ticks: { safety: false, eventWaiver: true } })} /> }
export const ConfirmNone: Story = { name: 'ConfirmSection Types=None', render: () => <ConfirmSection {...confirm({ ticks: { safety: false, eventWaiver: false } })} /> }
/** WQ109: Pay working: the ring in the button's place, which can't be pressed again. */
export const ConfirmPaying: Story = {
  name: 'ConfirmSection, Pay working',
  render: () => <ConfirmSection {...confirm({ ticks: { safety: false, eventWaiver: false }, paying: true })} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Pay Now' })).toHaveAttribute('aria-busy', 'true')
  },
}
