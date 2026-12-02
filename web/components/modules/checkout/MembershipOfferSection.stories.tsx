import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState, type ComponentProps } from 'react'
import { expect, fn, userEvent } from 'storybook/test'

import { SAMPLE_OFFERS } from '@/components/checkout/sample-checkout'
import { NO_PERSON, type PersonFields } from '@/lib/checkout/form'

import { MembershipOfferSection, NO_OFFER } from './MembershipOfferSection'

// W90a: Figma "MembershipOfferSection" (05 Modules > Checkout, 1157:18617), each State under Figma's name, in Dark.

/** The section holding its buyer's fields, as the checkout does (the other stories only show what they are given). */
function Held({ buyer, ...rest }: ComponentProps<typeof MembershipOfferSection>) {
  const [person, setPerson] = useState<PersonFields>(buyer?.person ?? NO_PERSON)
  const held = buyer
    ? {
        ...buyer,
        person,
        onPerson: (change: Partial<PersonFields>) => {
          setPerson((now) => ({ ...now, ...change }))
          buyer.onPerson(change)
        },
      }
    : null
  return <MembershipOfferSection {...rest} buyer={held} />
}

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

const onBuyer = fn()

/**
 * W90d2 (WQ177): the buyer's date of birth formats as it is typed, as the card's expiry does: digits only, the two
 * slashes added by the field, and Backspace back through them.
 */
export const DateOfBirthAsTyped: Story = {
  name: 'State=membership, date of birth as it is typed',
  args: { value: 'membership:plan-core-4', buyer: { person: NO_PERSON, onPerson: onBuyer, held: { firstName: null, lastName: null } } },
  render: (args) => <Held {...args} />,
  play: async ({ canvas }) => {
    const field = canvas.getByRole<HTMLInputElement>('textbox', { name: 'Date of birth (DD/MM/YYYY)' })
    await userEvent.type(field, '01011980')
    await expect(field).toHaveValue('01/01/1980')
    await expect(onBuyer).toHaveBeenLastCalledWith({ dateOfBirth: '01/01/1980' })
    // Backspace through the year, then through a slash: it goes with the digit before it.
    await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}')
    await expect(field).toHaveValue('01/01/')
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('01/0')
    // And on again as it was: the slash comes back by itself.
    await userEvent.keyboard('11980')
    await expect(field).toHaveValue('01/01/1980')
    await expect(onBuyer).toHaveBeenLastCalledWith({ dateOfBirth: '01/01/1980' })
  },
}
