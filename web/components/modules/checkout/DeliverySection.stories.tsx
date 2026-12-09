import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent } from 'storybook/test'

import { NO_ADDRESS } from '@/lib/checkout/form'

import { AddressFields } from './AddressFields'
import { DeliverySection } from './DeliverySection'
import { ShippingMethod } from './ShippingMethod'

// W90a: Figma "DeliverySection" (947:4303), "AddressFields" (956:17656) and "ShippingMethod" (956:17754), 05 Modules >
// Checkout, each variant under Figma's name, in Dark.

const FILLED = { firstName: 'Bob', lastName: 'Test', line1: '12 Market Street', line2: '', city: 'Hebden Bridge', postcode: 'HX7 6AA' }
const OPTIONS = [
  { method: 'standard' as const, amount: '5.00' },
  { method: 'express' as const, amount: '10.00' },
]
const address = (filled: boolean) => ({ address: filled ? FILLED : NO_ADDRESS, onAddress: fn(), phone: '', onPhone: fn(), textNews: false, onTextNews: fn() })

const meta = {
  title: 'Modules/Checkout/DeliverySection',
  component: DeliverySection,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: { choice: true, method: 'collect', onMethod: fn(), posted: false, collected: true, address: address(false), shipping: { options: [], value: 'standard', onChange: fn() } },
} satisfies Meta<typeof DeliverySection>

export default meta
type Story = StoryObj<typeof meta>

export const Collect: Story = {
  name: 'State=Collect',
  play: async ({ canvas }) => {
    await expect(canvas.getByText('You can pick up your order any time from:')).toBeVisible()
    // W93a (WQ232): a link that opens a new tab says so in its name (hidden words, heard by a screen reader).
    await expect(canvas.getByRole('link', { name: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW (opens in a new tab)' })).toBeVisible()
    // WQ155 (Wayne, 1 Dec): Deliver on the left, Collect on the right, whichever is chosen.
    const left = (name: string): number => (canvas.getByRole('radio', { name }).closest('label') as HTMLElement).getBoundingClientRect().left
    await expect(left('Deliver')).toBeLessThan(left('Collect'))
    await expect(canvas.getByRole('radio', { name: 'Collect' })).toBeChecked()
  },
}

export const Delivery: Story = {
  name: 'State=Delivery',
  args: { method: 'deliver', posted: true, collected: false },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('textbox', { name: 'Address' })).toBeVisible()
    await expect(canvas.getByText('Enter your shipping address to view available shipping methods.')).toBeVisible()
    // WQ155: the first of the two, at the Toggle's left edge, and chosen.
    const toggle = canvas.getByRole('radiogroup', { name: 'Delivery' })
    const deliver = canvas.getByRole('radio', { name: 'Deliver' })
    await expect(deliver).toBeChecked()
    await expect((deliver.closest('label') as HTMLElement).getBoundingClientRect().left).toBe(toggle.getBoundingClientRect().left)
  },
}

export const AddressFieldsContentNo: Story = { name: 'AddressFields content=no', render: () => <AddressFields {...address(false)} /> }

export const AddressFieldsContentYes: Story = {
  name: 'AddressFields content=yes',
  render: () => <AddressFields {...address(true)} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('textbox', { name: 'Country' })).toBeDisabled()
    await expect(canvas.getByDisplayValue('12 Market Street')).toBeVisible()
    // W92e2 (WQ205): the country's ⓘ, pressed, says the club delivers in the UK only.
    await userEvent.click(canvas.getByRole('button', { name: 'About country' }))
    await expect(canvas.getByText('We deliver in the UK only.')).toBeVisible()
  },
}

export const ShippingMethodContextNo: Story = { name: 'ShippingMethod Context=no', render: () => <ShippingMethod options={[]} value="standard" onChange={fn()} /> }

export const ShippingMethodContextYes: Story = {
  name: 'ShippingMethod Context=yes',
  render: () => <ShippingMethod options={OPTIONS} value="standard" onChange={fn()} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('radio', { name: /Standard UK Delivery/ })).toBeChecked()
    await expect(canvas.getByText('£10')).toBeVisible()
  },
}
