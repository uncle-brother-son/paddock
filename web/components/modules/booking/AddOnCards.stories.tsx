import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { fontOf } from '@/components/ui/story-kit'

import { AddOnCards } from './AddOnCards'
import { SAMPLE_ADD_ONS } from './sample-book'

// W124 (WQ430): the cards' buttons on one line across a row, whatever the names' lengths. The same cards are the booking
// panel's add-ons step and the account's Add add-ons panel, whose own stories show the whole panel.

/** As they are on live (19 Dec 2026): the fifth's name takes two lines or more. */
const NAMES = ['Robe Hire', 'Towel Hire', 'High Brown Knoll', 'Hot Chocolate', 'Hot Chocolate (with Marshmallow)', 'Lumb Falls', 'Tom Tittiman']
const ADD_ONS = NAMES.map((name, index) => ({ ...SAMPLE_ADD_ONS[index % 5]!, id: `add-on-${index + 1}`, name }))

/** The cards with how many are chosen kept, as the panel keeps them, in the panel's columns. */
function Kept() {
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  return (
    <div className="grid grid-cols-6 gap-x-4 p-12 md:grid-cols-24">
      <AddOnCards addOns={ADD_ONS} quantities={quantities} onQuantity={(addOn, quantity) => setQuantities((was) => ({ ...was, [addOn]: quantity }))} />
    </div>
  )
}

const meta = {
  title: 'Modules/Booking/Add-on cards',
  component: Kept,
  parameters: { padded: false, layout: 'fullscreen' },
  globals: { theme: 'dark' },
} satisfies Meta<typeof Kept>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element): DOMRect => element.getBoundingClientRect()

/** Every card's parts, a row at a time. */
const rowsOf = (canvasElement: HTMLElement) => {
  const cards = [...canvasElement.querySelectorAll('[data-book="add-on"]')].map((card) => {
    const [name, price] = card.querySelectorAll('p')
    return { card, picture: card.querySelector('img')!.parentElement as HTMLElement, name: name as HTMLElement, price: price as HTMLElement, control: card.lastElementChild as HTMLElement }
  })
  return Map.groupBy(cards, ({ card }) => Math.round(box(card).top))
}

const inLine = async (canvasElement: HTMLElement) => {
  const rows = [...rowsOf(canvasElement).values()]
  await expect(rows.map((row) => row.length)).toEqual([3, 3, 1])
  for (const row of rows) {
    // The button (or the stepper) on one line, at the foot of its card, and as tall as its neighbours.
    await expect(new Set(row.map(({ control }) => Math.round(box(control).top))).size).toBe(1)
    await expect(new Set(row.map(({ control }) => Math.round(box(control).bottom))).size).toBe(1)
    for (const { picture, name, price } of row) {
      await expect([Math.round(box(name).top - box(picture).bottom), Math.round(box(price).top - box(name).bottom)]).toEqual([8, 8])
    }
    // The 12px beneath the words is the tallest card's: no row is taller than it was.
    await expect(Math.min(...row.map(({ price, control }) => Math.round(box(control).top - box(price).bottom)))).toBe(12)
  }
  return rows
}

const wraps: NonNullable<Story['play']> = async ({ canvas, canvasElement }) => {
  const long = canvas.getByText('Hot Chocolate (with Marshmallow)')
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(long))).toBe(true))
  const rows = await inLine(canvasElement)
  // It does wrap beside names that don't, so the line is not one only by chance.
  await expect(box(long).height).toBeGreaterThan(box(rows[1]![0]!.name).height + 8)
  // Chosen, the short name's stepper takes the button's place on the same line.
  await userEvent.click(canvas.getByRole('button', { name: 'Add Hot Chocolate' }))
  await expect(within(rows[1]![0]!.card as HTMLElement).getByRole('group', { name: 'Hot Chocolate: how many' })).toBeVisible()
  await inLine(canvasElement)
}

export const ANameThatWraps: Story = {
  name: 'A name that wraps',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: wraps,
}

export const ANameThatWrapsMobile: Story = {
  name: 'A name that wraps, mobile',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: wraps,
}
