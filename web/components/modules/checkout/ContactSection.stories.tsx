import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn } from 'storybook/test'

import { ContactSection } from './ContactSection'

// W90a: Figma "ContactSection" (05 Modules > Checkout, 947:2953), each State under Figma's name, in Dark as the
// checkout is drawn.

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
    name: null,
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
  args: { name: { firstName: '', lastName: '', onName: fn(), errors: { firstName: null, lastName: null } } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('textbox', { name: 'First name' })).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Last name' })).toBeVisible()
  },
}

export const IfMembershipInBag: Story = { name: 'State=if membership in bag', args: { state: 'if membership in bag' } }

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
