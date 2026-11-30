import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, fn, userEvent } from 'storybook/test'

import { NO_PERSON } from '@/lib/checkout/form'

import { Message, PartySection } from './PartySection'

// W90a: Figma "SessionBookingSection" (948:10779), "EventBookingSection" (948:10826) and "Message" (952:13272), 05
// Modules > Checkout, each variant under Figma's name, in Dark.

const BOB = { firstName: 'Bob', lastName: 'Test', email: 'bob@gmail.com', dateOfBirth: null }
const NO_ERRORS: (path: string) => string | null = () => null
const GUEST_HOLDER = { firstName: null, lastName: null, email: 'bob@gmail.com', dateOfBirth: null }

const meta = {
  title: 'Modules/Checkout/SessionBookingSection',
  component: PartySection,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: {
    kind: 'session',
    path: 'bookings.0',
    title: 'Contrast Therapy Info',
    line: '08:00 - Thursday 12 November - Public - 2 people',
    attending: true,
    onAttending: fn(),
    people: [NO_PERSON, NO_PERSON],
    onPerson: fn(),
    holder: BOB,
    onRemove: fn(),
    canAdd: true,
    onAdd: fn(),
    over18: false,
    onOver18: fn(),
    errorAt: NO_ERRORS,
    message: { include: true, onInclude: fn(), text: '', onText: fn() },
  },
} satisfies Meta<typeof PartySection>

export default meta
type Story = StoryObj<typeof meta>

/** Signed in: "You" is the account's, disabled (backend log 10). */
export const AttendingYes: Story = {
  name: 'Attending=Yes',
  play: async ({ canvas }) => {
    await expect(canvas.getByText('You')).toBeVisible()
    await expect(canvas.getByDisplayValue('Bob')).toBeDisabled()
    await expect(canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })).toBeEnabled()
    await expect(canvas.getByRole('button', { name: 'Remove guest' })).toBeVisible()
    await expect(canvas.getByRole('checkbox', { name: 'I confirm that everyone attending this booking is 18 or over' })).not.toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Add a guest' })).toBeVisible()
    // W90a3: a guest's Email ⓘ says what the email is for.
    await userEvent.click(canvas.getByRole('button', { name: 'About guest email' }))
    await expect(canvas.getByText('We’ll email them a link to sign the waiver before their session.')).toBeVisible()
    await userEvent.keyboard('{Escape}')
  },
}

/** A guest: their own name and date of birth, their email Contact's. */
export const AttendingYesGuest: Story = { name: 'Attending=Yes, a guest', args: { holder: GUEST_HOLDER } }

export const AttendingNo: Story = {
  name: 'Attending=No',
  args: { attending: false, holder: GUEST_HOLDER, message: { include: false, onInclude: fn(), text: '', onText: fn() } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Attendee 1')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Remove attendee' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add an attendee' })).toBeVisible()
  },
}

/** Figma "EventBookingSection" Attending=Yes: no message; "…this event is 18 or over". */
export const EventAttendingYes: Story = {
  name: 'EventBookingSection Attending=Yes',
  args: { kind: 'event', path: 'events.0', title: 'Aufguss Session with Henry', line: '16:00 - Sunday 27 December - Event - 2 people', holder: GUEST_HOLDER, message: null },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('checkbox', { name: 'I confirm that everyone attending this event is 18 or over' })).toBeVisible()
    await expect(canvas.queryByRole('checkbox', { name: 'Include a message to your booking' })).toBeNull()
  },
}

export const EventAttendingNo: Story = {
  name: 'EventBookingSection Attending=No',
  args: { kind: 'event', path: 'events.0', title: 'Aufguss Session with Henry', line: '16:00 - Sunday 27 December - Event - 2 people', attending: false, holder: GUEST_HOLDER, message: null },
}

export const MessageIncludeNo: Story = { name: 'Message Include=No', render: () => <Message include={false} onInclude={fn()} text="" onText={fn()} /> }

export const MessageIncludeYes: Story = { name: 'Message Include=Yes', render: () => <Message include onInclude={fn()} text="" onText={fn()} /> }

/** Errors as Pay shows them (Figma "New (Errors)"): under each field, in the Worker's words. */
export const WithErrors: Story = {
  name: 'Attending=Yes, after Pay with problems',
  args: { errorAt: (path: string) => (path.endsWith('guestsOver18Confirmed') ? 'Please confirm everyone else is 18 or over.' : path.endsWith('1.firstName') ? 'Enter a name.' : null) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Please confirm everyone else is 18 or over.')).toBeVisible()
    await expect(canvas.getByText('Enter a name.')).toBeVisible()
  },
}
