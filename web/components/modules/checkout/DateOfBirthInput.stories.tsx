import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent } from 'storybook/test'

import { DateOfBirthInput } from './DateOfBirthInput'

// W90d3 (W90d2 noticed 4): the checkout's date of birth field by itself, for a key its two homes' stories don't press:
// Forward Delete. The field is Figma's Input as SessionBookingSection and MembershipOfferSection draw it, and their
// stories hold its typing and Backspace; this one is a test of the key, kept out of the sidebar.

/** The field holding what is typed, as the checkout does. */
function Held({ onValue }: { onValue: (value: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <DateOfBirthInput
      value={value}
      onValue={(next) => {
        setValue(next)
        onValue(next)
      }}
      id="date-of-birth"
      error={null}
    />
  )
}

const meta = {
  title: 'Modules/Checkout/DateOfBirthInput',
  component: DateOfBirthInput,
  globals: { theme: 'dark', viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <div className="max-w-[641px]">{Story()}</div>],
  args: { value: '', onValue: fn(), id: 'date-of-birth', error: null },
} satisfies Meta<typeof DateOfBirthInput>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Forward Delete just before a slash goes on past it and takes nothing, as Backspace steps back over one; pressed
 * again it takes the digit after the slash. Before the slash at the field's end it takes nothing either.
 */
export const ForwardDelete: Story = {
  name: 'Forward Delete goes on past a slash',
  tags: ['!dev'],
  render: (args) => <Held onValue={args.onValue} />,
  play: async ({ canvas, args }) => {
    const field = canvas.getByRole<HTMLInputElement>('textbox', { name: 'Date of birth (DD/MM/YYYY)' })
    await userEvent.type(field, '08031990')
    await expect(field).toHaveValue('08/03/1990')
    // Just before the first slash: nothing is taken, and the caret is past the slash.
    field.setSelectionRange(2, 2)
    await userEvent.keyboard('{Delete}')
    await expect(field).toHaveValue('08/03/1990')
    await expect(field.selectionStart).toBe(3)
    // Pressed again it takes the digit after the slash, and stays after the slash: held down, a digit a press.
    await userEvent.keyboard('{Delete}')
    await expect(field).toHaveValue('08/31/990')
    await expect(field.selectionStart).toBe(3)
    await userEvent.keyboard('{Delete}{Delete}')
    await expect(field).toHaveValue('08/99/0')
    await expect(field.selectionStart).toBe(3)
    // Backspace there is as it was: back over the slash first, taking nothing, then the digit behind it.
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('08/99/0')
    await expect(field.selectionStart).toBe(2)
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('09/90/')
    await expect(field.selectionStart).toBe(1)
    // Just before the second slash, the same.
    await userEvent.clear(field)
    await userEvent.type(field, '08031990')
    field.setSelectionRange(5, 5)
    await userEvent.keyboard('{Delete}')
    await expect(field).toHaveValue('08/03/1990')
    await expect(field.selectionStart).toBe(6)
    // Inside a part it takes the digit after the caret, as it did, and the caret stays where it was.
    field.setSelectionRange(1, 1)
    await userEvent.keyboard('{Delete}')
    await expect(field).toHaveValue('00/31/990')
    await expect(field.selectionStart).toBe(1)
    // Before the slash at the field's end: nothing is taken (it took the 8), and the caret goes to the end.
    await userEvent.clear(field)
    await userEvent.type(field, '08')
    await expect(field).toHaveValue('08/')
    field.setSelectionRange(2, 2)
    await userEvent.keyboard('{Delete}')
    await expect(field).toHaveValue('08/')
    await expect(field.selectionStart).toBe(3)
    await expect(args.onValue).toHaveBeenLastCalledWith('08/')
    // And Backspace at the end is as it was: the slash goes with the digit before it.
    await userEvent.keyboard('{Backspace}')
    await expect(field).toHaveValue('0')
  },
}
