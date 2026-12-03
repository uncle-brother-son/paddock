import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState, type ComponentProps } from 'react'
import { expect, fn, userEvent } from 'storybook/test'

import { ContactSection, type ContactBuyer } from './ContactSection'

// W90a: Figma "ContactSection" (05 Modules > Checkout, 947:2953), each State under Figma's name, in Dark as the
// checkout is drawn.

/** The buyer's fields, empty, asking what is given. */
const buyerAsking = (asks: { name: boolean; dateOfBirth: boolean }): ContactBuyer => ({
  ...asks,
  person: { firstName: '', lastName: '', dateOfBirth: '' },
  onPerson: fn(),
  errors: { firstName: null, lastName: null, dateOfBirth: null },
})

/** The section holding what is typed in the buyer's fields, as the checkout does (the other stories only show what they are given). */
function HoldsBuyer({ buyer, ...rest }: ComponentProps<typeof ContactSection>) {
  const [person, setPerson] = useState<ContactBuyer['person']>(buyer?.person ?? { firstName: '', lastName: '', dateOfBirth: '' })
  const held = buyer
    ? {
        ...buyer,
        person,
        onPerson: (change: Partial<ContactBuyer['person']>) => {
          setPerson((now) => ({ ...now, ...change }))
          buyer.onPerson(change)
        },
      }
    : null
  return <ContactSection {...rest} buyer={held} />
}

const meta = {
  title: 'Modules/Checkout/ContactSection',
  component: ContactSection,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: {
    state: 'guest',
    email: '',
    onEmail: fn(),
    onEmailDone: fn(),
    emailNews: false,
    onEmailNews: fn(),
    buyer: null,
    onLogIn: fn(),
    onGuest: fn(),
    onSendCode: fn(),
    code: '',
    onCode: fn(),
    onChangeEmail: fn(),
    onResend: fn(),
    onNotYou: fn(),
  },
} satisfies Meta<typeof ContactSection>

export default meta
type Story = StoryObj<typeof meta>

export const Guest: Story = {
  name: 'State=guest',
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Have an account?')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Log in' })).toBeVisible()
    await expect(canvas.getByRole('checkbox', { name: 'Email me with news and offers' })).not.toBeChecked()
  },
}

/** WQ131: a guest's First name and Last name under Email, when no other section asks for them. */
export const GuestWithName: Story = {
  name: 'State=guest, with the name (WQ131)',
  args: { buyer: buyerAsking({ name: true, dateOfBirth: false }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('textbox', { name: 'First name' })).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Last name' })).toBeVisible()
    await expect(canvas.queryByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })).toBeNull()
  },
}

export const IfMembershipInBag: Story = { name: 'State=if membership in bag', args: { state: 'if membership in bag' } }

/**
 * W90d7 (WQ182), not drawn: a guest with a pass or membership alone, attending nothing: their name and date of birth
 * under the email, as the session's "You" draws them. Each with the Worker's words beneath once named.
 */
export const IfMembershipInBagBuyer: Story = {
  name: 'Not drawn: State=if membership in bag, the buyer’s name and date of birth (WQ182)',
  args: { state: 'if membership in bag', buyer: buyerAsking({ name: true, dateOfBirth: true }) },
  play: async ({ canvas, canvasElement }) => {
    for (const name of ['First name', 'Last name', 'Date of birth (DD/MM/YYYY)']) await expect(canvas.getByRole('textbox', { name })).toBeVisible()
    // Under the email, above "Email me with news and offers": Email, the names, the date, the tick, in that order.
    const inOrder = [
      canvas.getByRole('textbox', { name: 'Email' }),
      canvas.getByRole('textbox', { name: 'First name' }),
      canvas.getByRole('textbox', { name: 'Last name' }),
      canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' }),
      canvas.getByRole('checkbox', { name: 'Email me with news and offers' }),
    ]
    for (const [at, field] of inOrder.entries()) if (at > 0) await expect(inOrder[at - 1]?.compareDocumentPosition(field) ?? 0).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await expect(canvasElement.querySelector('[data-checkout-buyer]')).not.toBeNull()
  },
}

export const IfMembershipInBagBuyerErrors: Story = {
  name: 'Not drawn: State=if membership in bag, the buyer’s fields named (WQ182)',
  args: { state: 'if membership in bag', buyer: { ...buyerAsking({ name: true, dateOfBirth: true }), person: { firstName: 'Kid', lastName: '', dateOfBirth: '01/01/2012' }, errors: { firstName: null, lastName: 'Enter a last name.', dateOfBirth: 'Everyone must be 18 or over.' } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Enter a last name.')).toBeVisible()
    await expect(canvas.getByText('Everyone must be 18 or over.')).toBeVisible()
  },
}

/**
 * WQ190: the email's words (InputWithSubmit) and the date's (Input) under each other in Contact: both 16px in from
 * their field's edge, 8px under it, with 4px beneath, as Figma now draws both.
 */
export const IfMembershipInBagEmailAndDateNamed: Story = {
  name: 'State=if membership in bag, the email and the date of birth named (WQ190)',
  args: {
    state: 'if membership in bag',
    email: 'sam@example',
    emailError: 'Enter a valid email address.',
    buyer: { ...buyerAsking({ name: true, dateOfBirth: true }), person: { firstName: 'Kid', lastName: 'Young', dateOfBirth: '01/01/2012' }, errors: { firstName: null, lastName: null, dateOfBirth: 'Everyone must be 18 or over.' } },
  },
  play: async ({ canvas }) => {
    const lines = ['Enter a valid email address.', 'Everyone must be 18 or over.'].map((words) => canvas.getByText(words))
    const fields = [canvas.getByRole('textbox', { name: 'Email' }), canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })]
    const edges = fields.map((field) => (field.closest('[data-input-with-submit]')?.firstElementChild ?? field).getBoundingClientRect())
    const starts = lines.map((line) => {
      const words = document.createRange()
      words.selectNodeContents(line)
      return words.getBoundingClientRect()
    })
    await expect(starts.map((start, at) => Math.round(start.left - (edges[at]?.left ?? 0)))).toEqual([16, 16])
    await expect(lines.map((line, at) => Math.round(line.getBoundingClientRect().top - (edges[at]?.bottom ?? 0)))).toEqual([8, 8])
    // 4px from the words' bottom to the field's own bottom (InputWithSubmit pads the line; Input pads its wrapper).
    const beneath = lines.map((line, at) => {
      const whole = fields[at]?.closest('[data-input-with-submit], [data-field]')?.getBoundingClientRect().bottom ?? 0
      return Math.round(whole - (line.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(line).paddingBottom)))
    })
    await expect(beneath).toEqual([4, 4])
  },
}

/** W90d7 (WQ182), not drawn: signed in, the account holding their name but no date of birth: the date alone. */
export const LoggedInDateOfBirth: Story = {
  name: 'Not drawn: State=logged in, no date of birth on the account (WQ182)',
  args: { state: 'logged in', me: { firstName: 'Bob', email: 'bob@gmail.com' }, buyer: buyerAsking({ name: false, dateOfBirth: true }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Logged in as Bob')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })).toBeVisible()
    await expect(canvas.queryByRole('textbox', { name: 'First name' })).toBeNull()
  },
}

const onBuyer = fn()

/**
 * W90d2 (WQ177), in Contact since W90d7: the buyer's date of birth formats as it is typed, as the card's expiry does:
 * digits only, the two slashes added by the field, and Backspace back through them.
 */
export const DateOfBirthAsTyped: Story = {
  name: 'The buyer’s date of birth as it is typed (WQ177)',
  args: { state: 'if membership in bag', buyer: { ...buyerAsking({ name: true, dateOfBirth: true }), onPerson: onBuyer } },
  render: (args) => <HoldsBuyer {...args} />,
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

export const Login: Story = { name: 'State=login', args: { state: 'login' } }

export const Code: Story = {
  name: 'State=code',
  args: { state: 'code', email: 'bob@gmail.com' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Sent to bob@gmail.com')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Checkout as guest' })).toBeVisible()
  },
}

export const LoggedIn: Story = {
  name: 'State=logged in',
  args: { state: 'logged in', me: { firstName: 'Bob', email: 'bob@gmail.com' } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Logged in as Bob')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Not you?' })).toBeVisible()
  },
}

/** WQ140: the lead's words, the code in place. */
export const EmailOnFile: Story = { name: 'State=email on file', args: { state: 'email on file', email: 'bob@gmail.com' } }

/** State=code with a wrong code: every box in its error state and the sign-in popup's words beneath. */
export const CodeWrong: Story = { name: 'State=code, wrong code', args: { state: 'code', email: 'bob@gmail.com', code: '123456', wrongCode: true, codeError: "That code isn't right or has expired. Check the latest email, or resend a new code." } }
