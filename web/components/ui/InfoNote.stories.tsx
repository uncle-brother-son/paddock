import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'

import { TextInput } from '@/components/ui/form-controls/Field'
import { INFO_NOTES } from '@/lib/checkout/words'

import { InfoNote } from './InfoNote'

// W90a2: the ⓘ at a checkout field's right, with the words the lead drafted (Wayne approves them on the preview).

/** A checkout field with its ⓘ, as the Contact section draws Email, room above it for the words. */
function FieldWithNote({ note }: { note: keyof typeof INFO_NOTES }) {
  const [value, setValue] = useState('')
  return (
    <div className="max-w-[420px] pt-80">
      <TextInput label="Email" icon="info" iconNote={INFO_NOTES[note]} value={value} onValue={setValue} />
    </div>
  )
}

const meta = {
  title: 'UI/InfoNote',
  component: FieldWithNote,
  args: { note: 'email' },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof FieldWithNote>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()

/** Shut at first: the icon is a button named for what it explains, saying it is closed; its words aren't shown. */
export const Shut: Story = {
  play: async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: 'About email' })
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(canvas.queryByText(INFO_NOTES.email.words)).not.toBeVisible()
  },
}

/** A press opens it above the icon, at its right edge; Escape closes it; a press anywhere else does too. */
export const PressedThenEscape: Story = {
  play: async ({ canvas, canvasElement }) => {
    const button = canvas.getByRole('button', { name: 'About email' })
    await userEvent.click(button)
    const words = canvas.getByText(INFO_NOTES.email.words)
    await expect(words).toBeVisible()
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(button.getAttribute('aria-controls')).toBe(words.id)
    // Above the icon, 8px up, its right edge on the icon's.
    await expect([Math.round(box(button).top - box(words).bottom), Math.round(box(words).right - box(button).right)]).toEqual([8, 0])
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(button.getAttribute('aria-expanded'), 'after Escape').toBe('false'))
    await expect(words).not.toBeVisible()
    await userEvent.click(button)
    await expect(words).toBeVisible()
    await userEvent.click(canvasElement.querySelector('input') as HTMLElement)
    await waitFor(() => expect(button.getAttribute('aria-expanded'), 'after a press elsewhere').toBe('false'))
    await expect(words).not.toBeVisible()
  },
}

/** The keyboard: Tab reaches it after the field, Enter opens it, Enter again closes it. */
export const ByKeyboard: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('textbox', { name: 'Email' }))
    await userEvent.tab()
    const button = canvas.getByRole('button', { name: 'About email' })
    await expect(button).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText(INFO_NOTES.email.words)).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText(INFO_NOTES.email.words)).not.toBeVisible()
  },
}

/** A mouse over it shows it while there (a pointer event, as a mouse sends it); moving away closes it. */
export const Hovered: Story = {
  play: async ({ canvasElement }) => {
    const note = canvasElement.querySelector('[data-info-note]') as HTMLElement
    const words = within(note).getByText(INFO_NOTES.email.words)
    fireEvent.pointerOver(note, { pointerType: 'mouse' })
    await waitFor(() => expect(words).toBeVisible())
    fireEvent.pointerOut(note, { pointerType: 'mouse' })
    await waitFor(() => expect(words).not.toBeVisible())
  },
}

/**
 * Each of the notes' words, as the lead drafted them (W90a3: a guest's email is the fifth; W92e2, WQ205: the country's
 * the sixth).
 */
export const TheFourNotes: Story = {
  name: 'The notes',
  render: () => (
    <div className="flex flex-col items-start gap-16 pt-80">
      {Object.values(INFO_NOTES).map((note) => (
        <InfoNote key={note.name} name={note.name} words={note.words} className="relative size-[32px]" />
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    for (const note of Object.values(INFO_NOTES)) {
      const button = canvas.getByRole('button', { name: note.name })
      await userEvent.click(button)
      await expect(canvas.getByText(note.words)).toBeVisible()
      await userEvent.keyboard('{Escape}')
    }
    await expect(Object.values(INFO_NOTES).map((note) => note.words)).toEqual([
      'We’ll send your confirmation and any booking updates here.',
      'We’ll email them a link to sign the waiver before their session.',
      'Only used if we need to reach you about your booking.',
      'Everyone using the sauna and cold plunges must be 18 or over. We only ask once.',
      'The 3 digits on the back of your card (4 on the front for American Express).',
      // W92e2 (WQ205): the country field's.
      'We deliver in the UK only.',
    ])
  },
}
