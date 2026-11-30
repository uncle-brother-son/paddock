import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn } from 'storybook/test'

import { SAMPLE_OFFERS } from '@/components/checkout/sample-checkout'
import { NO_PERSON } from '@/lib/checkout/form'

import { MembershipOfferSection, NO_OFFER } from './MembershipOfferSection'

// W90a: Figma "MembershipOfferSection" (05 Modules > Checkout, 1157:18617), each State under Figma's name, in Dark.

const meta = {
  title: 'Modules/Checkout/MembershipOfferSection',
  component: MembershipOfferSection,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: { choices: SAMPLE_OFFERS, value: NO_OFFER, onChoose: fn(), billing: 'monthly', onBilling: fn(), buyer: null, errorAt: () => null },
} satisfies Meta<typeof MembershipOfferSection>

export default meta
type Story = StoryObj<typeof meta>

export const Start: Story = {
  name: 'State=start',
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('combobox', { name: 'Add a Membership or pass' })).toHaveValue(NO_OFFER)
    await expect(canvas.getByText('No Selection', { selector: 'span' })).toBeVisible()
  },
}

export const Membership: Story = {
  name: 'State=membership',
  args: { value: 'membership:plan-core-4', buyer: { person: NO_PERSON, onPerson: fn(), held: { firstName: null, lastName: null } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Core credits can’t be used on Peak sessions. You get 12.5% off Peak instead.')).toBeVisible()
    await expect(canvas.getByRole('radio', { name: /Monthly \(2 month minimum\)/ })).toBeChecked()
    await expect(canvas.getByText('£490')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })).toBeVisible()
  },
}

export const Pass: Story = {
  name: 'State=pass',
  args: { value: 'pass:pass-all-10' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('This pass is valid for 6 months')).toBeVisible()
  },
}
