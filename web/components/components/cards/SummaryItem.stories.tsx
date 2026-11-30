import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { ALL_SECTIONS_BAG, ALL_SECTIONS_QUOTE, WITH_MEMBERSHIP_BAG, WITH_MEMBERSHIP_QUOTE } from '@/components/checkout/sample-checkout'
import { passLine } from '@/components/modules/bag/sample-bag'
import { summaryItems, type SummaryItemView } from '@/lib/checkout/summary'

import { SummaryItem } from './SummaryItem'

// W90a: Figma "SummaryItem" (04 Components, 956:15641), each Type under Figma's name, in Dark as the checkout is drawn,
// from the Worker's sample answers (components/checkout/sample-checkout.ts).

const all = summaryItems(ALL_SECTIONS_BAG, ALL_SECTIONS_QUOTE)
const withMembership = summaryItems(WITH_MEMBERSHIP_BAG, WITH_MEMBERSHIP_QUOTE)
const pass = summaryItems([passLine], { ...ALL_SECTIONS_QUOTE, bookings: [], events: [], products: [], giftCards: [], sessionPass: { sessionPass: 'pass-5-core', price: '80.00', discount: '0.00', sessions: 5, expiresOn: '2027-02-28', leftOut: false, problem: null } })

const one = (items: SummaryItemView[], index: number): SummaryItemView => {
  const item = items[index]
  if (!item) throw new Error('No sample line there')
  return item
}

const meta = {
  title: 'Components/Cards/SummaryItem',
  component: SummaryItem,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <ul className="max-w-[428px]">{Story()}</ul>],
  args: { item: one(all, 0) },
} satisfies Meta<typeof SummaryItem>

export default meta
type Story = StoryObj<typeof meta>

export const Session: Story = {
  name: 'Type=session',
  args: { item: one(withMembership, 1) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('You 1 credit - Guest £15')).toBeVisible()
  },
}
export const Membership: Story = { name: 'Type=membership', args: { item: one(withMembership, 0) } }
export const Pass: Story = { name: 'Type=pass', args: { item: one(pass, 0) } }
export const Event: Story = { name: 'Type=event', args: { item: one(all, 1) } }
export const Merch: Story = { name: 'Type=merch', args: { item: one(all, 2) } }
export const GiftCard: Story = { name: 'Type=gift card', args: { item: one(all, 3) } }
