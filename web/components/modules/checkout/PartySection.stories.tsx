import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState, type ComponentProps } from 'react'
import { expect, fn, userEvent } from 'storybook/test'

import { NO_PERSON } from '@/lib/checkout/form'

import { Message, PartySection } from './PartySection'

// W90a: Figma "SessionBookingSection" (948:10779), "EventBookingSection" (948:10826) and "Message" (952:13272), 05
// Modules > Checkout, each variant under Figma's name, in Dark.

const BOB = { firstName: 'Bob', lastName: 'Test', email: 'bob@gmail.com', dateOfBirth: null }
const NO_ERRORS: (path: string) => string | null = () => null
const GUEST_HOLDER = { firstName: null, lastName: null, email: 'bob@gmail.com', dateOfBirth: null }

/** The section holding its people's fields, as the checkout does (the other stories only show what they are given). */
function Held({ people: start, onPerson, ...rest }: ComponentProps<typeof PartySection>) {
  const [people, setPeople] = useState(start)
  return (
    <PartySection
      {...rest}
      people={people}
      onPerson={(index, change) => {
        setPeople((now) => now.map((person, at) => (at === index ? { ...person, ...change } : person)))
        onPerson(index, change)
      }}
    />
  )
}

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

/**
 * W90d2 (WQ177): the date of birth formats as it is typed, as the card's expiry does: digits only, the two slashes
 * added by the field, Backspace back through them, and a digit corrected in the middle keeps the caret beside it.
 */
export const DateOfBirthAsTyped: Story = {
  name: 'Date of birth, as it is typed',
  args: { holder: GUEST_HOLDER },
  render: (args) => <Held {...args} />,
  play: async ({ canvas, args }) => {
    const field = canvas.getByRole<HTMLInputElement>('textbox', { name: 'Date of birth (DD/MM/YYYY)' })
    await userEvent.type(field, '01011980')
    await expect(field).toHaveValue('01/01/1980')
    await expect(args.onPerson).toHaveBeenLastCalledWith(0, { dateOfBirth: '01/01/1980' })
    // A ninth digit, and a letter, add nothing.
    await userEvent.keyboard('5x')
    await expect(field).toHaveValue('01/01/1980')
    // Backspace goes back through both slashes, each with the digit before it, down to nothing.
    await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}')
    await expect(field).toHaveValue('01/01/')
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('01/0')
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('01/')
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('0')
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('')
    // A separator typed after one digit fills the day, and the month, out.
    await userEvent.keyboard('7/3/1990')
    await expect(field).toHaveValue('07/03/1990')
    // A digit corrected in the middle: the caret stays beside it, never thrown to the end.
    field.setSelectionRange(2, 2)
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('00/31/990')
    await expect(field.selectionStart).toBe(1)
    await userEvent.keyboard('8')
    await expect(field).toHaveValue('08/03/1990')
    await expect(field.selectionStart).toBe(2)
    // A letter typed there changes nothing, and neither does Backspace over a slash in the middle: the caret stays put.
    await userEvent.keyboard('x')
    await expect(field).toHaveValue('08/03/1990')
    await expect(field.selectionStart).toBe(2)
    field.setSelectionRange(3, 3)
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('08/03/1990')
    await expect(field.selectionStart).toBe(2)
    // A whole date pasted with spaces round its slashes is longer than the field shows, and keeps its year.
    await userEvent.clear(field)
    await userEvent.paste('01 / 01 / 1980')
    await expect(field).toHaveValue('01/01/1980')
    await expect(args.onPerson).toHaveBeenLastCalledWith(0, { dateOfBirth: '01/01/1980' })
  },
}

/** Signed in with a date of birth on the account: shown as the account holds it, disabled, as before. */
export const DateOfBirthHeld: Story = {
  name: 'Date of birth, the account’s own',
  args: { holder: { ...BOB, dateOfBirth: '07/03/1990' } },
  play: async ({ canvas }) => {
    const field = canvas.getByRole('textbox', { name: 'Date of birth (DD/MM/YYYY)' })
    await expect(field).toHaveValue('07/03/1990')
    await expect(field).toBeDisabled()
  },
}
