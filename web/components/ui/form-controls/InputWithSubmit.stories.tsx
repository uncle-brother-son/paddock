import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor } from 'storybook/test'

import { CLEAR, heardNow, InBothModes, inEachMode, painted } from '@/components/ui/story-kit'

import { TextInput } from './Field'
import { InputWithSubmit } from './InputWithSubmit'

// Figma "InputWithSubmit" (03 UI, 911:9431): a story for each of Figma's four states, under Figma's name for it. On
// the site it is the footer's newsletter field (components/frame/NewsletterForm.tsx).

type SampleProps = {
  /** What is typed in it to begin with: none for State=empty. */
  typed?: string
  error?: string | null
  onSend: (value: string) => void
}

function Sample({ typed = '', error = null, onSend }: SampleProps) {
  const [value, setValue] = useState(typed)
  return (
    <form
      noValidate
      className="w-full"
      onSubmit={(event) => {
        event.preventDefault()
        onSend(value)
      }}
    >
      <InputWithSubmit label="Label" submitLabel="Send" value={value} onValue={setValue} error={error} />
    </form>
  )
}

const meta = {
  title: 'UI/Form controls/InputWithSubmit',
  component: Sample,
  parameters: { padded: false },
  args: { onSend: fn() },
  render: (args) => (
    <InBothModes width="w-320">
      <Sample {...args} />
    </InBothModes>
  ),
} satisfies Meta<typeof Sample>

export default meta
type Story = StoryObj<typeof meta>

const fields = (canvasElement: HTMLElement) => inEachMode<HTMLInputElement>(canvasElement, 'input')

/** The field as drawn: the box round the words and the arrow, which is what carries the fill. */
const boxOf = (field: HTMLInputElement) => field.parentElement as HTMLElement
const arrowOf = (field: HTMLInputElement) => boxOf(field).querySelector('button') as HTMLButtonElement

/** Surface/Card with 4px corners, 16px to its left and 6px round the arrow; the prompt in Text/Muted Primary, the arrow with no fill. */
export const Empty: Story = {
  name: 'State=empty',
  play: async ({ canvasElement }) => {
    const found = fields(canvasElement)
    await expect(found).toHaveLength(2)
    for (const field of found) {
      const box = getComputedStyle(boxOf(field))
      await expect(box.backgroundColor).toBe(painted(boxOf(field), 'bg-surface-card'))
      await expect([box.paddingLeft, box.paddingRight, box.paddingTop, box.borderRadius]).toEqual(['16px', '6px', '6px', '4px'])
      await expect(field).toHaveAccessibleName('Label')
      await expect(getComputedStyle(field, '::placeholder').color).toBe(painted(field, 'text-text-muted-primary', 'color'))
      await expect(arrowOf(field)).toHaveAccessibleName('Send')
      await expect(getComputedStyle(arrowOf(field)).backgroundColor).toBe(CLEAR)
      // The arrow is the scale's 32px (Figma's 30; Wayne, 24 Nov), so the field is 44px tall.
      await expect(boxOf(field).getBoundingClientRect().height).toBe(44)
    }
  },
}

/**
 * With the cursor in it: Surface/Card Selected. Only one field of a page can have the cursor, so here it is put in
 * the Light one and then in the Dark one, where it stays.
 */
export const Focus: Story = {
  name: 'State=focus',
  play: async ({ canvasElement }) => {
    for (const field of fields(canvasElement)) {
      await userEvent.click(field)
      await expect(field).toHaveFocus()
      // The token's colour is read first: reading it inside the wait would change the page and start the wait again.
      const selected = painted(boxOf(field), 'bg-surface-card-selected')
      await waitFor(() => expect(getComputedStyle(boxOf(field)).backgroundColor).toBe(selected))
    }
  },
}

/** With something typed: the words in Text/Primary, and the arrow gains Surface/Card. Enter, or the arrow, sends it. */
export const Full: Story = {
  name: 'State=full',
  args: { typed: 'Input' },
  play: async ({ canvasElement, args }) => {
    for (const field of fields(canvasElement)) {
      await expect(field.value).toBe('Input')
      await expect(getComputedStyle(field).color).toBe(painted(field, 'text-text-primary', 'color'))
      await expect(getComputedStyle(boxOf(field)).backgroundColor).toBe(painted(boxOf(field), 'bg-surface-card'))
      await expect(getComputedStyle(arrowOf(field)).backgroundColor).toBe(painted(arrowOf(field), 'bg-surface-card'))
    }
    await userEvent.click(arrowOf(fields(canvasElement)[0]!))
    await expect(args.onSend).toHaveBeenCalledWith('Input')
  },
}

/**
 * Something is wrong: Surface/Card Error, with the message 8px beneath in Copy 12 and Text/Error, tied to the field and
 * read out at once. WQ190: in Figma's Note wrapper (2086:5278), 16px in at each side with 4px beneath, as Input.
 */
export const Wrong: Story = {
  name: 'State=error',
  args: { typed: 'Input', error: 'Error message' },
  play: async ({ canvasElement }) => {
    for (const field of fields(canvasElement)) {
      await expect(getComputedStyle(boxOf(field)).backgroundColor).toBe(painted(boxOf(field), 'bg-surface-card-error'))
      const message = field.closest('[data-input-with-submit]')!.querySelector<HTMLElement>('p')!
      await expect(message).toHaveTextContent('Error message')
      await expect(getComputedStyle(message).color).toBe(painted(field, 'text-text-error', 'color'))
      await expect(getComputedStyle(message).fontSize).toBe('12px')
      await expect(Math.round(message.getBoundingClientRect().top - boxOf(field).getBoundingClientRect().bottom)).toBe(8)
      // WQ190: the words start 16px in from the field's left edge, the line keeps 16px at its right, and 4px is left
      // beneath them, the last thing in the component.
      const words = document.createRange()
      words.selectNodeContents(message)
      await expect(Math.round(words.getBoundingClientRect().left - boxOf(field).getBoundingClientRect().left)).toBe(16)
      await expect([getComputedStyle(message).paddingLeft, getComputedStyle(message).paddingRight, getComputedStyle(message).paddingBottom]).toEqual(['16px', '16px', '4px'])
      await expect(Math.round(field.closest('[data-input-with-submit]')!.getBoundingClientRect().bottom - message.getBoundingClientRect().bottom)).toBe(0)
      await expect([field.getAttribute('aria-invalid'), field.getAttribute('aria-describedby')]).toEqual(['true', message.id])
      await expect(message.parentElement?.getAttribute('aria-live')).toBe('assertive')
    }
  },
}

/**
 * WQ252 (Wayne, 10 Dec; not drawn): under 768px wide what is typed and the prompt are 16px, so a phone doesn't zoom the
 * page in as the field takes focus. The row stays 44px, and nothing of the words lies outside the field (WQ192).
 */
export const OnAPhone: Story = {
  name: 'Under 768px: 16px, so a phone doesn’t zoom in (WQ252, not drawn)',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: { typed: 'ygjp' },
  play: async ({ canvasElement }) => {
    const found = fields(canvasElement)
    await expect(found).toHaveLength(2)
    for (const field of found) {
      await expect([getComputedStyle(field).fontSize, getComputedStyle(field, '::placeholder').fontSize]).toEqual(['16px', '16px'])
      await expect(boxOf(field).getBoundingClientRect().height).toBe(44)
      await expect(getComputedStyle(field).getPropertyValue('text-box-trim')).toBe('none')
      await expect(field.scrollHeight).toBeLessThanOrEqual(field.clientHeight)
    }
  },
}

/** WQ192: the field with an Input (Field.tsx) under it, to compare the two. */
function BesideInput({ onSend }: { onSend: (value: string) => void }) {
  const [input, setInput] = useState('')
  return (
    <div className="flex flex-col gap-16">
      <Sample onSend={onSend} />
      <TextInput label="Input" value={input} onValue={setInput} />
    </div>
  )
}

/**
 * WQ192 (Wayne, 4 Dec): the bottoms of g, j, p and y are whole, as in Input, and selecting the words doesn't move them.
 * Copy 14 trimmed to its capitals (as it was) made Chrome cut the box the words scroll in at their baseline, and a
 * drag to select them scrolled them down 4px. Now the field is untrimmed and as tall as Input's, set in the row's
 * middle: nothing of the words lies outside its box, so nothing is cut and there is nowhere to scroll them.
 */
export const DescendersWhole: Story = {
  name: 'Descenders whole, still when selected (WQ192)',
  render: (args) => (
    <InBothModes width="w-320">
      <BesideInput onSend={args.onSend} />
    </InBothModes>
  ),
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const inputs = inEachMode<HTMLInputElement>(canvasElement, '[data-field] input')
    const found = inEachMode<HTMLInputElement>(canvasElement, '[data-input-with-submit] input')
    await expect([found.length, inputs.length]).toEqual([2, 2])
    for (const [index, field] of found.entries()) {
      await userEvent.type(field, 'ygjp')
      await expect(field.value).toBe('ygjp')
      // Not cut: untrimmed, as Input, and the words take no more room than the field has (trimmed, Chrome gave them
      // 29px in a 20px box and cut the rest).
      await expect(getComputedStyle(field).getPropertyValue('text-box-trim')).toBe('none')
      await expect(field.scrollHeight).toBeLessThanOrEqual(field.clientHeight)
      // Set as Input sets its words: the same height (Chrome places the line by the field's own height), in the middle
      // of the row, which stays 44px.
      const own = field.getBoundingClientRect()
      const row = boxOf(field).getBoundingClientRect()
      await expect(own.height).toBe(inputs[index]!.getBoundingClientRect().height)
      await expect(Math.abs((own.top + own.bottom) / 2 - (row.top + row.bottom) / 2)).toBeLessThan(0.01)
      await expect(row.height).toBe(44)
      // Selected, the words stay put: a drag scrolls them to keep the selection in sight, and here there is nowhere
      // to scroll them to.
      field.setSelectionRange(0, field.value.length)
      field.scrollTop = 20
      await expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4])
      await expect(field.scrollTop).toBe(0)
      await expect(field.getBoundingClientRect().top).toBe(own.top)
    }
  },
}

/**
 * W92z2 (the W92z audit's M-a11y 3): where the message goes is in the page, drawn and empty, before there is one (it was
 * not displayed until it had words, which a screen reader often skips). Empty, it takes no room: the component is as
 * tall as its box.
 */
export const MessagePlace: Story = {
  name: 'State=empty: the message’s place is there before its words (W92z2)',
  play: async ({ canvasElement }) => {
    for (const field of fields(canvasElement)) {
      const whole = field.closest('[data-input-with-submit]') as HTMLElement
      const place = whole.querySelector('[aria-live="assertive"]') as HTMLElement
      await expect([place.textContent, heardNow(place), Math.round(place.getBoundingClientRect().height)]).toEqual(['', true, 0])
      await expect(Math.round(whole.getBoundingClientRect().height)).toBe(Math.round(boxOf(field).getBoundingClientRect().height))
    }
  },
}
