import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { CodeInput } from './CodeInput'
import { TextArea, TextInput } from './Field'
import { InputWithSubmit } from './InputWithSubmit'
import { PriceStepper } from './PriceStepper'

// W92z2 (the W92z audit's M-a11y 6; Wayne's yes, 14 Dec): a field shows the site's keyboard ring, as a link or a button
// does (app/globals.css: 2px of Text/Primary, 2px out), in its error state too. Never after a pointer or a touch, and
// typing into a field that was clicked doesn't bring it (components/frame/InputKind.tsx). A field's fill is as drawn.

/** Every kind of field the site has, top to bottom, as the Tab key reaches them. */
function Fields() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('not an address')
  const [message, setMessage] = useState('')
  const [code, setCode] = useState('')
  const [refused, setRefused] = useState('123456')
  const [newsletter, setNewsletter] = useState('')
  const [amount, setAmount] = useState(10)
  return (
    <div className="flex w-[358px] max-w-full flex-col gap-16 p-16">
      <TextInput label="First name" value={name} onValue={setName} />
      <TextInput label="Email" value={email} onValue={setEmail} error="Enter a valid email address" />
      <TextArea label="Message" value={message} onValue={setMessage} />
      <CodeInput label="Code" value={code} onValue={setCode} />
      <CodeInput label="Refused code" value={refused} onValue={setRefused} invalid />
      <form onSubmit={(event) => event.preventDefault()}>
        <InputWithSubmit label="Email address" submitLabel="Sign up" value={newsletter} onValue={setNewsletter} />
      </form>
      <PriceStepper label="Amount" value={amount} min={5} max={50} onChange={setAmount} />
    </div>
  )
}

const meta = {
  title: 'UI/Form controls/Keyboard ring on fields',
  component: Fields,
  parameters: { padded: false },
} satisfies Meta<typeof Fields>

export default meta
type Story = StoryObj<typeof meta>

/** The ring as the browser draws it round an element: its line, its width, its gap and its colour. */
const ringOf = (element: Element): string[] => {
  const style = getComputedStyle(element)
  return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.outlineColor]
}
const noRing = (element: Element): boolean => getComputedStyle(element).outlineStyle === 'none'
/** The site's ring is round it: 2px of Text/Primary, 2px out. The colour is read first (never inside `waitFor`). */
const ringed = async (element: Element) => {
  const ring = ['solid', '2px', '2px', painted(element, 'text-text-primary', 'color')]
  await waitFor(() => expect(ringOf(element)).toEqual(ring))
}

/**
 * Tab through every field: each shows the ring, the one in its error state and each of the code's boxes too (a refused
 * code's as well). A field with a button in its box (InputWithSubmit, PriceStepper) shows it round the box while the
 * field itself has the focus; the arrow then shows its own.
 */
export const ByKeyboard: Story = {
  name: 'By keyboard: every field shows the ring, in its error state too (W92z2)',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const stop = async (field: HTMLElement) => {
      await userEvent.tab()
      await expect(document.activeElement).toBe(field)
    }
    const first = canvas.getByRole('textbox', { name: 'First name' })
    await stop(first)
    await ringed(first)
    const wrong = canvas.getByRole('textbox', { name: 'Email' })
    await stop(wrong)
    await expect(wrong).toHaveAttribute('aria-invalid', 'true')
    await ringed(wrong)
    const area = canvas.getByRole('textbox', { name: 'Message' })
    await stop(area)
    await ringed(area)
    for (const group of ['Code', 'Refused code']) {
      for (const digit of within(canvas.getByRole('group', { name: group })).getAllByRole('textbox')) {
        await stop(digit)
        await ringed(digit)
      }
    }
    const newsletter = canvas.getByRole('textbox', { name: 'Email address' })
    const row = newsletter.parentElement as HTMLElement
    await stop(newsletter)
    await ringed(row)
    await expect(noRing(newsletter)).toBe(true)
    const arrow = canvas.getByRole('button', { name: 'Sign up' })
    await stop(arrow)
    await ringed(arrow)
    await expect(noRing(row)).toBe(true)
    const amount = canvas.getByRole('spinbutton', { name: 'Amount' })
    await stop(amount)
    await ringed(amount.closest('[data-price-stepper]') as HTMLElement)
    await expect(noRing(amount)).toBe(true)
  },
}

/**
 * A field clicked shows no ring, and typing into it brings none: writing isn't getting about by keyboard. A code's box
 * clicked and a digit typed moves on to the next box with no ring. Tab from a clicked field is the keyboard again.
 */
export const ByPointer: Story = {
  name: 'By pointer: no ring, and typing after a click brings none (W92z2)',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const first = canvas.getByRole<HTMLInputElement>('textbox', { name: 'First name' })
    await userEvent.click(first)
    await expect([document.activeElement === first, document.documentElement.dataset.input, noRing(first)]).toEqual([true, 'pointer', true])
    await userEvent.keyboard('Bob')
    await expect([first.value, document.documentElement.dataset.input, noRing(first)]).toEqual(['Bob', 'pointer', true])
    const digits = within(canvas.getByRole('group', { name: 'Code' })).getAllByRole('textbox')
    await userEvent.click(digits[0] as HTMLElement)
    await userEvent.keyboard('1')
    await expect([document.activeElement === digits[1], noRing(digits[1] as HTMLElement)]).toEqual([true, true])
    const newsletter = canvas.getByRole('textbox', { name: 'Email address' })
    await userEvent.click(newsletter)
    await expect(noRing(newsletter.parentElement as HTMLElement)).toBe(true)
    await userEvent.tab()
    await ringed(canvas.getByRole('button', { name: 'Sign up' }))
    await userEvent.tab({ shift: true })
    await ringed(newsletter.parentElement as HTMLElement)
  },
}
