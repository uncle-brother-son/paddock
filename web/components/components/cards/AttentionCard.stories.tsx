import { fontOf } from '@/components/ui/story-kit'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ComponentProps } from 'react'
import { expect, waitFor, within } from 'storybook/test'

import { SecondaryLink } from '@/components/account/account-parts'
import { SecondaryButton } from '@/components/ui/buttons/Button'

import { AttentionCard } from './AttentionCard'

// W92d: Figma "AttentionCard" (04 Components, 1236:4120): Device=desktop (1236:4118, 865 wide) with its button at the
// right, and Device=mobile (1236:4119, 358 wide) with its button under the words, in Light as the account's Dashboard
// draws it, with the Dashboard's two drawn items (Dashboard (Full), 1080:7833). The card follows its own width, not the
// window's: under 560 it is drawn as Device=mobile.

const WIDTHS = { desktop: 'w-[865px]', row: 'w-[600px]', mobile: 'w-[358px]', narrow: 'w-[288px]' } as const

const meta = {
  title: 'Components/Cards/AttentionCard',
  component: AttentionCard,
  globals: { theme: 'light', viewport: { value: 'desktop', isRotated: false } },
  parameters: { layout: 'padded' },
} satisfies Meta<typeof AttentionCard>

export default meta
type Story = StoryObj<typeof meta>

/** The Dashboard's own buttons (components/account/AccountDashboard.tsx): a link, or a press. */
const BOOK = <SecondaryLink href="/book">Book a Session</SecondaryLink>

const PASS = { kind: 'pass_expiring', title: 'Session Pass expiring soon', message: 'Your Session Pass expires on 12 January 2027', action: BOOK }
const CARD = { kind: 'card_expiring', title: 'Card expiring', message: 'Your Visa •••• 1234 expires at the end of March.', action: <SecondaryButton>Replace card</SecondaryButton> }

const drawn = (args: ComponentProps<typeof AttentionCard>, width: keyof typeof WIDTHS, device: 'desktop' | 'mobile' = 'desktop') => ({
  args,
  globals: { theme: 'light', viewport: { value: device, isRotated: false } },
  render: (props: NonNullable<Story['args']>) => (
    <div className={`${WIDTHS[width]} max-w-full`}>
      <AttentionCard {...props} />
    </div>
  ),
})

const box = (element: Element): DOMRect => element.getBoundingClientRect()
const middle = (element: Element): number => (box(element).top + box(element).bottom) / 2

const parts = async (canvasElement: HTMLElement) => {
  const card = canvasElement.querySelector('[data-attention-card]') as HTMLElement
  const words = card.querySelector('[data-attention-words]') as HTMLElement
  const [title, message] = [...words.children] as [HTMLElement, HTMLElement]
  await document.fonts.ready
  await waitFor(() => expect(document.fonts.check(fontOf(title))).toBe(true))
  return { card, words, title, message, press: card.querySelector('a, button') as HTMLElement | null }
}

/**
 * Device=desktop (1236:4118, 865 × 65): the words at the left, 16 in, the title (Label 12) 8 over the message (Copy 12,
 * muted); the button (Type=secondary, Big=No) at the right, 16 in, centred on the words.
 */
export const Desktop: Story = {
  ...drawn(PASS, 'desktop'),
  play: async ({ canvasElement }) => {
    const { card, words, title, message, press } = await parts(canvasElement)
    if (!press) throw new Error('no button')
    await expect(Math.round(box(card).width)).toBe(865)
    await expect(Math.round(box(card).height)).toBe(65)
    await expect([Math.round(box(words).left - box(card).left), Math.round(box(card).right - box(press).right), Math.round(box(press).top - box(card).top)]).toEqual([16, 16, 16])
    await expect(Math.round(box(message).top - box(title).bottom)).toBe(8)
    await expect(Math.abs(middle(press) - middle(words))).toBeLessThan(1)
    await expect(within(card).getByRole('heading', { level: 3, name: 'Session Pass expiring soon' })).toBeVisible()
    await expect(getComputedStyle(message).color).not.toBe(getComputedStyle(title).color)
  },
}

/**
 * Device=mobile (1236:4119, 358 × 107): the words 16 in, the button 16 under them, at the left, 16 from the foot. Figma's
 * 107 counts the two trimmed lines a little taller than the browser draws them (as Stat): the browser's card is 106, so
 * the gaps are compared, not the height.
 */
export const Mobile: Story = {
  ...drawn(PASS, 'mobile', 'mobile'),
  play: async ({ canvasElement }) => {
    const { card, words, title, message, press } = await parts(canvasElement)
    if (!press) throw new Error('no button')
    await expect(Math.round(box(card).width)).toBe(358)
    await expect([Math.round(box(words).top - box(card).top), Math.round(box(message).top - box(title).bottom)]).toEqual([16, 8])
    await expect([Math.round(box(press).top - box(words).bottom), Math.round(box(press).left - box(card).left), Math.round(box(card).bottom - box(press).bottom)]).toEqual([16, 16, 16])
  },
}

/** The Dashboard's other drawn item: Card expiring, with Replace card (a press, not built yet: W92h). */
export const CardExpiring: Story = {
  ...drawn(CARD, 'desktop'),
  play: async ({ canvasElement }) => {
    const { card, press } = await parts(canvasElement)
    await expect(press?.textContent).toBe('Replace card')
    await expect(Math.round(box(card).height)).toBe(65)
  },
}

/** Not drawn: its words alone (a press not built yet, WQ198): the card is the words, 16 all round. */
export const WordsOnly: Story = {
  ...drawn({ ...CARD, action: null }, 'desktop'),
  play: async ({ canvasElement }) => {
    const { card, words, press } = await parts(canvasElement)
    await expect(press).toBeNull()
    await expect([Math.round(box(words).top - box(card).top), Math.round(box(card).bottom - box(words).bottom), Math.round(box(card).right - box(words).right)]).toEqual([16, 16, 16])
  },
}

const FAILED = {
  kind: 'payment_failed',
  title: 'Membership payment failed',
  message: 'We couldn’t take £45 on 12 November. We’ll try again on 13 November. Update your card to keep your membership.',
  action: <SecondaryButton>Update card (••••1234)</SecondaryButton>,
}

/**
 * Not drawn: a long message beside the button (a failed renewal's whole note, as drawn once Update card is built) at
 * 600, just over the card's 560: the words wrap, the button keeps its one line at the right, centred on them.
 */
export const LongMessage: Story = {
  ...drawn(FAILED, 'row'),
  play: async ({ canvasElement }) => {
    const { card, words, message, press } = await parts(canvasElement)
    if (!press) throw new Error('no button')
    // Two lines (one line of Copy 12 is about 9 high once trimmed).
    await expect(box(message).height).toBeGreaterThan(20)
    await expect([Math.round(box(card).right - box(press).right), Math.round(box(press).height)]).toEqual([16, 33])
    await expect(Math.abs(middle(press) - middle(words))).toBeLessThan(1)
    await expect(Math.round(box(press).left - box(words).right)).toBe(16)
    await expect(card.scrollWidth).toBe(card.clientWidth)
  },
}

/** Not drawn: the same at 288 (a narrow phone's card): the button under the words; nothing runs out of the card. */
export const Narrow: Story = {
  ...drawn(FAILED, 'narrow', 'mobile'),
  play: async ({ canvasElement }) => {
    const { card, words, press } = await parts(canvasElement)
    if (!press) throw new Error('no button')
    await expect([Math.round(box(press).top - box(words).bottom), Math.round(box(press).left - box(card).left)]).toEqual([16, 16])
    await expect(card.scrollWidth).toBe(card.clientWidth)
    await expect(press.scrollWidth).toBe(press.clientWidth)
  },
}
