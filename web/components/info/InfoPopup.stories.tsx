import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { OverlayTexture } from '@/components/ui/media/Overlay'
import { painted } from '@/components/ui/story-kit'
import { EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { InfoParts } from './InfoParts'
import { InfoPopup, type InfoDocument } from './InfoPopup'
import { HEALTH_AND_SAFETY, HEALTH_AND_SAFETY_BULLETS, HEALTH_AND_SAFETY_CLOSING, HEALTH_AND_SAFETY_HEADINGS, HEALTH_AND_SAFETY_INTRO, TERMS } from './sample-info'

// W90c2 (WQ156): the popup the checkout's ticks open, as Figma draws each (02 Designs - Stage 1): Health & Safety
// 1292:41504 / 1305:43670, Terms & Conditions 1301:42862 / 1305:44550, Event Waiver 1301:42398. On a Dark page, as the
// checkout is, opened by the page's own buttons, as a visitor opens it. What each holds is what the checkout's server
// hands over (app/checkout/page.tsx): the two info pages' own parts, every section shut (WQ163: Figma draws the first
// open; Wayne asked for none).

const DOCUMENTS: InfoDocument[] = [
  { id: 'safety', label: 'Health & Safety', title: null, content: <InfoParts page={HEALTH_AND_SAFETY} outline="part" /> },
  { id: 'eventWaiver', label: 'Event Waiver', title: 'Event Waiver', content: <p className="text-copy-14">Events run in all weathers. Places can be cancelled for store credit up to the cut-off.</p> },
  { id: 'terms', label: 'Terms & Conditions', title: 'Terms & Conditions', content: <InfoParts page={TERMS} outline="part" /> },
]

/** A Dark page with the three links, as the checkout's Confirm section has them. */
function Page({ documents }: { documents: InfoDocument[] }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <>
      <OverlayTexture />
      <div data-theme="dark" data-behind-popups="" className="flex min-h-dvh flex-col items-start gap-16 bg-surface-primary p-16 text-text-primary">
        {documents.map((one) => (
          <button key={one.id} type="button" onClick={() => setOpen(one.id)} className="text-copy-14 underline">
            {`Open ${one.label}`}
          </button>
        ))}
      </div>
      <InfoPopup documents={documents} open={open} onClose={() => setOpen(null)} />
    </>
  )
}

const meta = {
  title: 'Info/Info popup',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { theme: 'dark' },
  args: { documents: DOCUMENTS },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const DESKTOP = { viewport: { value: 'desktop', isRotated: false }, theme: 'dark' }
const PHONE = { viewport: { value: 'mobile', isRotated: false }, theme: 'dark' }

const box = (element: Element) => element.getBoundingClientRect()
const near = (value: number) => Math.round(value)
const dialogIn = (canvasElement: HTMLElement) => canvasElement.querySelector('[role="dialog"]') as HTMLElement

/** Opens the popup by one of the page's buttons, and waits until it has risen into place, 12px from the top (WQ165). */
const open = async (context: Parameters<Play>[0], label: string) => {
  const dialog = dialogIn(context.canvasElement)
  await expect(dialog).not.toBeVisible()
  await userEvent.click(context.canvas.getByRole('button', { name: `Open ${label}` }))
  await waitFor(() => expect(dialog).toBeVisible())
  await waitFor(() => expect(near(box(dialog).top)).toBe(12), { timeout: 3000 })
  await document.fonts.ready
  // The document on show: the others are in the page and hidden.
  const shown = [...dialog.querySelectorAll<HTMLElement>('[data-info-document]')].find((one) => !one.hidden) as HTMLElement
  return { dialog, panel: within(dialog), shown, words: dialog.querySelector('[data-info="popup-words"]') as HTMLElement }
}

/**
 * Health & Safety (1292:41504): a Light panel in the middle of the window, 12px from its top and bottom, 14 columns
 * wide (Figma's 808 is no column: 818); Close at its top right; the words 80px down and 16px in: the sub-heading (no
 * title over it), "Last updated", the intro, the eight sections all shut (WQ163), and the closing line.
 */
export const HealthAndSafetyDesktop: Story = {
  name: 'Health & Safety, desktop (1292:41504)',
  globals: DESKTOP,
  play: async (context) => {
    const { dialog, panel, shown, words } = await open(context, 'Health & Safety')
    await expect(dialog).toHaveAccessibleName('Health & Safety')
    await expect([dialog.getAttribute('aria-modal'), dialog.getAttribute('data-theme')]).toEqual(['true', 'light'])
    // In the middle: 12px from the top and the bottom, as far from the left as from the right.
    await expect([near(box(dialog).top), near(window.innerHeight - box(dialog).bottom), near(box(dialog).width)]).toEqual([12, 12, 818])
    await expect(near(box(dialog).left)).toBe(near(window.innerWidth - box(dialog).right))
    await expect([getComputedStyle(dialog).backgroundColor, getComputedStyle(dialog).borderRadius]).toEqual([painted(words, 'bg-surface-primary'), '4px'])
    // Close, with its label, 12px in from the top and the right; it has the focus.
    const close = panel.getByRole('button', { name: 'Close' })
    await expect([near(box(close).top - box(dialog).top), near(box(dialog).right - box(close).right)]).toEqual([12, 12])
    await expect(close).toHaveFocus()
    // No tabs, and no title over the words: they start at the sub-heading, 80px down and 16px in.
    await expect(panel.queryAllByRole('tab')).toEqual([])
    const name = panel.getByRole('heading', { level: 2, name: 'Sauna & Cold Plunge Disclaimer' })
    await expect(within(shown).getAllByRole('heading', { level: 2 })).toHaveLength(1)
    await expect([near(box(name).top - box(dialog).top), near(box(name).left - box(dialog).left), near(box(dialog).right - box(name).right), getComputedStyle(name).fontSize]).toEqual([80, 16, 16, '16px'])
    // (Looked for in the document on show: the Terms are in the page too, hidden, with the same date.)
    const updated = within(shown).getByText('Last updated: 20 October 2026')
    const intro = within(shown).getByText(HEALTH_AND_SAFETY_INTRO).closest('p') as HTMLElement
    await expect([near(box(updated).top - box(name).bottom), near(box(intro).top - box(updated).bottom)]).toEqual([16, 32])
    await expect(getComputedStyle(updated).color).toBe(painted(updated, 'text-text-muted-primary', 'color'))
    // The sections: all shut (WQ163), 8px apart. Opened, the first shows its six bullets 24px under its heading.
    const cards = [...shown.querySelectorAll<HTMLElement>('[data-accordion]')]
    await expect(cards.map((card) => card.querySelector('button')?.textContent)).toEqual(HEALTH_AND_SAFETY_HEADINGS.map((heading, index) => `${index + 1}. ${heading}`))
    await expect(cards.map((card) => card.querySelector('button')?.getAttribute('aria-expanded'))).toEqual(Array(8).fill('false'))
    await expect(within(shown).getAllByRole('heading', { level: 3 })).toHaveLength(8)
    await expect(near(box(cards[0]!).top - box(intro).bottom)).toBe(32)
    await expect(cards.slice(1).map((card, index) => near(box(card).top - box(cards[index]!).bottom))).toEqual(Array(7).fill(8))
    const list = within(cards[0]!).getByRole('list', { hidden: true })
    await expect(list).not.toBeVisible()
    await userEvent.click(cards[0]!.querySelector('button') as HTMLElement)
    await waitFor(() => expect(list).toBeVisible())
    const label = (cards[0]!.querySelector('button') as HTMLElement).children[0] as HTMLElement
    await expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(HEALTH_AND_SAFETY_BULLETS)
    await waitFor(() => expect([near(box(list).top - box(label).bottom), near(box(cards[0]!).bottom - box(list).bottom)]).toEqual([24, 16]))
    await expect(getComputedStyle(cards[0]!).backgroundColor).toBe(painted(cards[0]!, 'bg-surface-card'))
    // The closing line 32px under the last section, with 80px beneath it when the words are scrolled to their end.
    const closing = within(shown).getByText(HEALTH_AND_SAFETY_CLOSING).closest('p') as HTMLElement
    await expect(near(box(closing).top - box(cards[7]!).bottom)).toBe(32)
    await expect(getComputedStyle(words).overflowY).toBe('auto')
    words.scrollTo({ top: words.scrollHeight, behavior: 'instant' })
    await waitFor(() => expect(near(box(dialog).bottom - box(closing).bottom)).toBe(80))
  },
}

/** Health & Safety on a phone (1305:43670): 12px inside every edge of the window. */
export const HealthAndSafetyPhone: Story = {
  name: 'Health & Safety, phone (1305:43670)',
  globals: PHONE,
  play: async (context) => {
    const { dialog, panel, shown } = await open(context, 'Health & Safety')
    await expect([near(box(dialog).top), near(box(dialog).left), near(box(dialog).width), near(window.innerHeight - box(dialog).bottom)]).toEqual([12, 12, 366, 12])
    const name = panel.getByRole('heading', { level: 2, name: 'Sauna & Cold Plunge Disclaimer' })
    await expect([near(box(name).top - box(dialog).top), near(box(name).left - box(dialog).left)]).toEqual([80, 16])
    const cards = [...shown.querySelectorAll<HTMLElement>('[data-accordion]')]
    await expect(cards.map((card) => near(box(card).width))).toEqual(Array(8).fill(334))
    const close = panel.getByRole('button', { name: 'Close' })
    await expect([near(box(close).top - box(dialog).top), near(box(dialog).right - box(close).right)]).toEqual([12, 12])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Terms & Conditions (1301:42862): the page's title over the words in Label 12, then the same parts: 19 sections, the first with its sub-headings, two closing paragraphs. */
export const TermsDesktop: Story = {
  name: 'Terms & Conditions, desktop (1301:42862)',
  globals: DESKTOP,
  play: async (context) => {
    const { dialog, panel, shown } = await open(context, 'Terms & Conditions')
    await expect(dialog).toHaveAccessibleName('Terms & Conditions')
    const title = panel.getByRole('heading', { level: 2, name: 'Terms & Conditions' })
    await expect([near(box(title).top - box(dialog).top), getComputedStyle(title).fontSize, getComputedStyle(title).textTransform]).toEqual([80, '12px', 'uppercase'])
    const name = panel.getByRole('heading', { level: 2, name: 'The Paddock Wellness Club' })
    await expect(near(box(name).top - box(title).bottom)).toBe(32)
    const cards = [...shown.querySelectorAll<HTMLElement>('[data-accordion]')]
    await expect(cards).toHaveLength(19)
    // (Shut, the first section's sub-headings are in the page but hidden: WQ163.)
    await expect(within(cards[0]!).getAllByRole('heading', { level: 4, hidden: true }).map((heading) => heading.textContent)).toEqual(['1.1 Making a Booking', '1.2 Session Pricing', '1.3 Booking Confirmation'])
    await expect(panel.getByText('We look forward to welcoming you to The Paddock Wellness Club.')).toBeInTheDocument()
    // Only this document is shown; the others are in the page, hidden.
    await expect([...dialog.querySelectorAll<HTMLElement>('[data-info-document]')].map((one) => [one.getAttribute('data-info-document'), one.hidden])).toEqual([
      ['safety', true],
      ['eventWaiver', true],
      ['terms', false],
    ])
  },
}

/** Terms & Conditions on a phone (1305:44550). */
export const TermsPhone: Story = {
  name: 'Terms & Conditions, phone (1305:44550)',
  globals: PHONE,
  play: async (context) => {
    const { dialog, panel } = await open(context, 'Terms & Conditions')
    await expect([near(box(dialog).left), near(box(dialog).width)]).toEqual([12, 366])
    await expect(panel.getByRole('heading', { level: 2, name: 'Terms & Conditions' })).toBeVisible()
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Event Waiver (1301:42398: Figma draws its title only): the title in Label 12, then Events settings' terms. */
export const EventWaiverDesktop: Story = {
  name: 'Event Waiver, desktop (1301:42398)',
  globals: DESKTOP,
  play: async (context) => {
    const { dialog, panel } = await open(context, 'Event Waiver')
    await expect(dialog).toHaveAccessibleName('Event Waiver')
    const title = panel.getByRole('heading', { level: 2, name: 'Event Waiver' })
    const terms = panel.getByText(/^Events run in all weathers/)
    await expect([near(box(title).top - box(dialog).top), near(box(terms).top - box(title).bottom)]).toEqual([80, 32])
  },
}

/**
 * A popup by the build standards: the page behind is inert; Esc, Close and the shade each close it; focus goes back to
 * the link that opened it. WQ165: it rises into place as the booking panel does, straight up from just below the
 * window over the long duration with the smooth curve, no fade of its own, the shade fading with it; closing is the
 * same backwards.
 */
export const OpensAndCloses: Story = {
  name: 'It rises in as the booking panel does; Esc, Close and the shade close it; focus goes back',
  globals: DESKTOP,
  play: async (context) => {
    const { canvas, canvasElement } = context
    const opener = canvas.getByRole('button', { name: 'Open Health & Safety' })
    const behind = canvasElement.querySelector('[data-behind-popups]') as HTMLElement
    const shade = canvasElement.querySelector('[data-overlay="shade"]') as HTMLElement
    const dialog = dialogIn(canvasElement)
    const long = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--duration-long'))
    const seconds = (value: string) => Number.parseFloat(value) * 1000
    // Shut, it waits just below the window, in the middle from left to right.
    await expect(near(box(dialog).top)).toBe(near(window.innerHeight))
    await expect(near(box(dialog).left)).toBe(near(window.innerWidth - box(dialog).right))
    const { panel } = await open(context, 'Health & Safety')
    await expect(behind.inert).toBe(true)
    // Open: only its place moves (no fade of its own), over the long duration with the smooth curve; the shade fades in
    // over the same time.
    await expect([getComputedStyle(dialog).transitionProperty, getComputedStyle(dialog).transitionTimingFunction, getComputedStyle(dialog).opacity]).toEqual(['translate', EASE_SMOOTH_CSS, '1'])
    await expect([seconds(getComputedStyle(dialog).transitionDuration), seconds(getComputedStyle(shade).transitionDuration)]).toEqual([long, long])
    // Esc: the same backwards, down out of the window, then hidden.
    await userEvent.keyboard('{Escape}')
    await expect(seconds(getComputedStyle(dialog).transitionDuration)).toBe(long)
    await expect(getComputedStyle(dialog).transitionProperty).toBe('translate, visibility')
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
    await expect(near(box(dialog).top)).toBe(near(window.innerHeight))
    await expect(behind.inert).toBe(false)
    await expect(opener).toHaveFocus()
    // Close.
    await userEvent.click(opener)
    await waitFor(() => expect(dialog).toBeVisible())
    await userEvent.click(panel.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
    await expect(opener).toHaveFocus()
    // The shade.
    await userEvent.click(opener)
    await waitFor(() => expect(dialog).toBeVisible())
    await userEvent.click(shade)
    await waitFor(() => expect(dialog).not.toBeVisible(), { timeout: 3000 })
    await expect(behind.inert).toBe(false)
  },
}

/** The sections open and shut by the keyboard inside the popup, each saying which it is; Tab stays inside the popup. */
export const SectionsByKeyboard: Story = {
  name: 'The sections open and shut by the keyboard',
  globals: DESKTOP,
  play: async (context) => {
    const { panel, words } = await open(context, 'Health & Safety')
    const close = panel.getByRole('button', { name: 'Close' })
    const first = panel.getByRole('button', { name: '1. Health & Medical Conditions' })
    const second = panel.getByRole('button', { name: '2. Understanding & Accepting the Risks' })
    await expect(close).toHaveFocus()
    // Tab: the words (they scroll by the keyboard), then the sections' headings in order.
    await userEvent.tab()
    await expect(words).toHaveFocus()
    await userEvent.tab()
    await expect(first).toHaveFocus()
    // Every section starts shut (WQ163): Enter opens the first and shuts it again.
    await expect(first).toHaveAttribute('aria-expanded', 'false')
    await userEvent.keyboard('{Enter}')
    await expect(first).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{Enter}')
    await expect(first).toHaveAttribute('aria-expanded', 'false')
    await userEvent.tab()
    await expect(second).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(second).toHaveAttribute('aria-expanded', 'true')
    const held = document.getElementById(second.getAttribute('aria-controls') as string) as HTMLElement
    await waitFor(() => expect(held).toBeVisible())
    await expect(held).toHaveAccessibleName('2. Understanding & Accepting the Risks')
    await userEvent.keyboard(' ')
    await expect(second).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(held).not.toBeVisible())
  },
}
