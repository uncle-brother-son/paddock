import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState } from 'react'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'

import { BagPanel } from '@/components/frame/BagPanel'
import { Button } from '@/components/ui/buttons/Button'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { DURATION_LONG } from '@/lib/motion/tokens'
import { bagStore, type BagItem } from '@/lib/shop/bag'
import type { BagQuote } from '@/lib/shop/bag-quote'

import { BAG_EMPTY, BAG_NOT_QUOTED, BagDrawer, type BagQuoteState } from './BagDrawer'
import {
  ATTENTION_BAG,
  ATTENTION_QUOTE,
  MEMBER_BAG,
  MEMBER_QUOTE,
  MEMBERSHIPS_PAGE,
  NON_MEMBER_BAG,
  NON_MEMBER_QUOTE,
  ONE_TEE_LEFT_QUOTE,
  ONE_TEE_QUOTE,
  PASS_BAG,
  PASS_QUOTE,
  TWO_TEES,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
  teeLine,
} from './sample-bag'

type OpenedProps = {
  items: BagItem[]
  quote: BagQuoteState
  onCount?: (lineId: string, count: number) => void
  onRemove?: (lineId: string) => void
  onEditAddOns?: (lineId: string) => void
  onAnotherTime?: (lineId: string) => void
  onCheckout?: () => void
  shownLine?: string | null
  shadeAtOnce?: boolean
  onClose?: () => void
}

/** The drawer over a page, opened as the header's Bag opens it and closed by its own Close. */
function Opened({ items, quote, onCount = fn(), onRemove = fn(), onEditAddOns = fn(), onAnotherTime = fn(), onCheckout = fn(), shownLine = null, shadeAtOnce = false, onClose }: OpenedProps) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <OverlayTexture />
      <div className="flex min-h-dvh items-start justify-end p-16">
        <Button onClick={() => setOpen(true)}>Bag</Button>
      </div>
      <BagDrawer
        open={open}
        onClose={() => {
          onClose?.()
          setOpen(false)
        }}
        items={items}
        quote={quote}
        onCount={onCount}
        onRemove={onRemove}
        onEditAddOns={onEditAddOns}
        onAnotherTime={onAnotherTime}
        onCheckout={onCheckout}
        shownLine={shownLine}
        shadeAtOnce={shadeAtOnce}
      />
    </>
  )
}

const ready = (quote: BagQuote): BagQuoteState => ({ status: 'ready', quote })

const meta = {
  title: 'Modules/Bag/BagDrawer',
  component: Opened,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  args: { items: MEMBER_BAG, quote: ready(MEMBER_QUOTE) },
} satisfies Meta<typeof Opened>

export default meta
type Story = StoryObj<typeof meta>
type Play = NonNullable<Story['play']>

const box = (element: Element) => element.getBoundingClientRect()
const round = (...numbers: number[]) => numbers.map((number) => Math.round(number))
const linesIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-bag-line]')]
/** An element's words as read, each piece of text apart ("1 Guest £15"): its spans have no spaces between them. */
const textOf = (element: Element | null | undefined) => {
  if (!element) return ''
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  while (walker.nextNode()) {
    const words = (walker.currentNode.textContent ?? '').trim()
    if (words) parts.push(words)
  }
  return parts.join(' ')
}
const totalsOf = (root: HTMLElement) => [...root.querySelectorAll('[data-bag="totals"] > p')].map(textOf)

/** The drawer once it has slid into its place. */
const opened = async ({ canvasElement }: Parameters<Play>[0]) => {
  const dialog = canvasElement.querySelector('[data-bag="drawer"]') as HTMLElement
  await waitFor(() => expect(Math.round(window.innerWidth - box(dialog).right)).toBe(12), { timeout: 3000 })
  await document.fonts.ready
  return { dialog, drawer: within(dialog) }
}

/**
 * Figma "BagDrawer", State=member, Device=desktop ("Bag — Old member, full bag", 1175:15830; over a page 1399:32506):
 * Dark, 519px wide, 12px in from the window's top, right and foot, 20px above, 16px each side; "Bag (7)", the lines
 * 24px apart, then the Worker's totals and Checkout. A credit for the account holder, the member's price for the
 * event with the public one struck through, free postage.
 */
export const Member: Story = {
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect([dialog.getAttribute('aria-modal'), dialog.dataset.theme, dialog.getAttribute('role')]).toEqual(['true', 'dark', 'dialog'])
    await expect(round(box(dialog).width, box(dialog).top, window.innerHeight - box(dialog).bottom)).toEqual([519, 12, 12])
    await expect(getComputedStyle(dialog).borderRadius).toBe('4px')
    const close = drawer.getByRole('button', { name: 'Close' })
    await expect(close).toHaveFocus()
    await expect(round(box(dialog).right - box(close).right, box(close).top - box(dialog).top)).toEqual([12, 12])
    await expect(drawer.getByRole('heading', { name: 'Bag (7)' })).toBeVisible()

    const lines = linesIn(dialog)
    await expect(lines.map((line) => line.dataset.bagLine)).toEqual(['booking', 'event', 'product', 'gift_card'])
    // The picture: 96 by 120, 16px in; the words 12px beside it; 24px between the lines.
    const picture = lines[0]!.firstElementChild as HTMLElement
    await expect(round(box(picture).width, box(picture).height, box(picture).left - box(dialog).left)).toEqual([96, 120, 16])
    await expect(Math.round(box(lines[1]!).top - box(lines[0]!).bottom)).toBe(24)

    const session = within(lines[0]!)
    await expect(session.getByRole('heading', { name: 'Contrast Therapy' })).toBeVisible()
    await expect(session.getByText('08:00 - Thursday 12 November')).toBeVisible()
    await expect(session.getByText('60 min - Public - Off-Peak')).toBeVisible()
    await expect([...lines[0]!.querySelectorAll('ul li')].map(textOf)).toEqual(['You 1 Credit', '1 Guest £15', 'One Towel Hire × 1 £3'])
    await expect(session.getByRole('button', { name: 'Edit add-ons for Contrast Therapy' })).toBeVisible()
    await expect(session.getByRole('group', { name: 'Contrast Therapy: number of people' })).toHaveTextContent('2')

    const event = lines[1]!
    await expect([...event.querySelectorAll('ul li')].map(textOf)).toEqual(['You - Member Price Was £25 £20', '1 Guest Price £25'])
    await expect(getComputedStyle(event.querySelector('s')!).textDecorationLine).toBe('line-through')
    await expect(within(lines[2]!).getByText('Brown - Medium')).toBeVisible()
    await expect(within(lines[2]!).getByText('£90')).toBeVisible()
    await expect(within(lines[3]!).getByText('Physical')).toBeVisible()

    await expect(totalsOf(dialog)).toEqual(['Session Credit 1', 'Subtotal £213', 'Standard UK Delivery Free', 'Free to pick up and on Standard UK Delivery over £100', 'Total £213'])
    const checkout = drawer.getByRole('button', { name: 'Checkout' })
    await expect(checkout).toBeEnabled()
    await expect(round(box(checkout).width, box(dialog).bottom - box(checkout).bottom)).toEqual([487, 24])
  },
}

/** "Bag — Non member" (1175:16044): a visitor's figures, one of each; a digital gift card's recipient and "See message". */
export const NonMember: Story = {
  args: { items: NON_MEMBER_BAG, quote: ready(NON_MEMBER_QUOTE) },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(drawer.getByRole('heading', { name: 'Bag (4)' })).toBeVisible()
    const lines = linesIn(dialog)
    await expect([...lines[0]!.querySelectorAll('ul li')].map(textOf)).toEqual(['1 Person £15', 'One Towel Hire × 1 £3'])
    await expect([...lines[1]!.querySelectorAll('ul li')].map(textOf)).toEqual(['1 Person £25'])
    // A stepper at its least: its minus faded and doing nothing (shown only when reached).
    await expect(within(lines[2]!).getByRole('button', { name: 'One fewer' })).toHaveAttribute('aria-disabled', 'true')
    const gift = within(lines[3]!)
    await expect(gift.getByText('To: Sam (sam@gmail.com)')).toBeVisible()
    const see = gift.getByRole('button', { name: 'See message' })
    await expect(see).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(see)
    await expect(gift.getByText('Happy birthday, Sam. Enjoy the sauna!')).toBeVisible()
    await expect(totalsOf(dialog)).toEqual(['Subtotal £148', 'Standard UK Delivery £5', 'Free to pick up and on Standard UK Delivery over £100', 'Total £153'])
  },
}

/** "Bag - With Membership" (1175:15591): the membership first, with its renewal and "Your credits can be used on this order." */
export const WithMembership: Story = {
  args: { items: WITH_MEMBERSHIP_BAG, quote: ready(WITH_MEMBERSHIP_QUOTE) },
  play: async (context) => {
    const { dialog } = await opened(context)
    const [membership] = linesIn(dialog)
    await expect(membership!.dataset.bagLine).toBe('membership')
    const words = within(membership!)
    await expect(words.getByRole('heading', { name: 'Core - 4 Session Membership' })).toBeVisible()
    await expect(words.getByText('4 sessions a month')).toBeVisible()
    await expect(words.getByText('£45')).toBeVisible()
    await expect(words.getByText('Monthly - Renews 12 December 2026')).toBeVisible()
    await expect(words.getByText('Your credits can be used on this order.')).toBeVisible()
    await expect(words.queryByRole('group')).toBeNull()
    await expect(totalsOf(dialog).at(-1)).toBe('Total £218')
  },
}

/** BagItem Type=Membership, State=pass (960:19692): the pass with its figure and "Valid for 3 months"; nothing posted. */
export const SessionPass: Story = {
  args: { items: PASS_BAG, quote: ready(PASS_QUOTE) },
  play: async (context) => {
    const { dialog } = await opened(context)
    const [pass] = linesIn(dialog)
    await expect(within(pass!).getByText('Valid for 3 months')).toBeVisible()
    await expect(within(pass!).getByText('£80')).toBeVisible()
    await expect(totalsOf(dialog)).toEqual(['Subtotal £80', 'Total £80'])
  },
}

/**
 * "Bag — Items need attention" (1175:16237): the session is now full (no rows, the Worker's words with "Choose
 * another time", Remove at the right) and the T-shirt is lowered to what is left. Checkout stays: the T-shirt is kept.
 */
export const ItemsNeedAttention: Story = {
  args: { items: ATTENTION_BAG, quote: ready(ATTENTION_QUOTE), onAnotherTime: fn() },
  play: async ({ args, ...context }) => {
    const { dialog, drawer } = await opened({ args, ...context })
    const [session, tee] = linesIn(dialog)
    await expect(session!.hasAttribute('data-left-out')).toBe(true)
    const full = within(session!)
    await expect(full.getByText('This session is now full.')).toBeVisible()
    await expect(session!.querySelector('ul')).toBeNull()
    await expect(full.queryByRole('group')).toBeNull()
    const remove = full.getByRole('button', { name: 'Remove Contrast Therapy' })
    await expect(Math.round(box(session!).right - box(remove).right)).toBe(0)
    await expect(Math.round(box(session!).height)).toBe(120)
    await userEvent.click(full.getByRole('button', { name: 'Choose another time' }))
    await expect(args.onAnotherTime).toHaveBeenCalledWith('line-session')
    await expect(within(tee!).getByText('Only 1 left. Quantity reduced to 1.')).toBeVisible()
    await expect(totalsOf(dialog).at(-1)).toBe('Total £50')
    await expect(drawer.getByRole('button', { name: 'Checkout' })).toBeEnabled()
  },
}

/** "Bag — Empty" (1175:16312): "Bag (0)", "Your bag is empty", and no footer: there is nothing to check out. */
export const Empty: Story = {
  args: { items: [], quote: { status: 'ready', quote: null } },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(drawer.getByRole('heading', { name: 'Bag (0)' })).toBeVisible()
    await expect(drawer.getByText(BAG_EMPTY)).toBeVisible()
    await expect(drawer.queryByRole('button', { name: 'Checkout' })).toBeNull()
    await expect(dialog.querySelector('[data-bag="footer"]')).toBeNull()
  },
}

/** Not drawn: the first answer still on its way. The lines' own words, no figure, the ring on Checkout (WQ109). */
export const Loading: Story = {
  args: { items: NON_MEMBER_BAG, quote: { status: 'loading', quote: null } },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(totalsOf(dialog)).toEqual([])
    await expect(dialog.querySelectorAll('[data-bag-line] ul')).toHaveLength(0)
    await expect(within(linesIn(dialog)[2]!).queryByText('£45')).toBeNull()
    const checkout = drawer.getByRole('button', { name: 'Checkout' })
    await expect(checkout).toHaveAttribute('aria-busy', 'true')
    await expect(checkout.querySelector('[data-spinner]')).not.toBeNull()
  },
}

/** Not drawn: the Worker couldn't be asked after a change. The last figures stay, a line says so, and Checkout waits. */
export const Failed: Story = {
  args: { items: NON_MEMBER_BAG, quote: { status: 'failed', quote: NON_MEMBER_QUOTE } },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(totalsOf(dialog).at(-1)).toBe('Total £153')
    await expect(drawer.getByRole('alert')).toHaveTextContent(BAG_NOT_QUOTED)
    await expect(drawer.getByRole('button', { name: 'Checkout' })).toBeDisabled()
  },
}

/** Each line's controls go to the frame: the stepper, Remove, Edit add-ons, Checkout. */
export const Controls: Story = {
  args: { items: MEMBER_BAG, quote: ready(MEMBER_QUOTE), onCount: fn(), onRemove: fn(), onEditAddOns: fn(), onCheckout: fn() },
  play: async ({ args, ...context }) => {
    const { dialog, drawer } = await opened({ args, ...context })
    const [session, , tee] = linesIn(dialog)
    await userEvent.click(within(session!).getByRole('button', { name: 'One more' }))
    await expect(args.onCount).toHaveBeenLastCalledWith('line-session', 3)
    await userEvent.click(within(tee!).getByRole('button', { name: 'One fewer' }))
    await expect(args.onCount).toHaveBeenLastCalledWith('line-tee', 1)
    await userEvent.click(within(tee!).getByRole('button', { name: 'Remove The Paddock T-Shirt' }))
    await expect(args.onRemove).toHaveBeenCalledWith('line-tee')
    await userEvent.click(within(session!).getByRole('button', { name: 'Edit add-ons for Contrast Therapy' }))
    await expect(args.onEditAddOns).toHaveBeenCalledWith('line-session')
    await userEvent.click(drawer.getByRole('button', { name: 'Checkout' }))
    await expect(args.onCheckout).toHaveBeenCalledTimes(1)
  },
}

/**
 * W88 (WQ125): a line's picture and its title link to its page: the event's, the product's colour's, the Gift Card
 * page's, the Memberships & Passes page's. A session booking doesn't link. Following one closes the bag as the page
 * changes. The title is the link a keyboard and a screen reader meet; the picture's is the same address, left out.
 */
export const Links: Story = {
  args: { items: WITH_MEMBERSHIP_BAG, quote: ready(WITH_MEMBERSHIP_QUOTE), onClose: fn() },
  play: async ({ args, ...context }) => {
    const { dialog, drawer } = await opened({ args, ...context })
    const linked = linesIn(dialog).map((line) => [line.dataset.bagLine, line.querySelector('h3 a')?.getAttribute('href') ?? null, line.querySelector('a[data-bag-picture]')?.getAttribute('href') ?? null])
    await expect(linked).toEqual([
      ['membership', MEMBERSHIPS_PAGE, MEMBERSHIPS_PAGE],
      ['booking', null, null],
      ['event', '/events/aufguss-session-with-henry', '/events/aufguss-session-with-henry'],
      ['product', '/shop/the-paddock-t-shirt-brown', '/shop/the-paddock-t-shirt-brown'],
      ['gift_card', '/shop/gift-card', '/shop/gift-card'],
    ])
    // One link each for a keyboard and a screen reader: the picture's is out of both.
    const picture = dialog.querySelector('[data-bag-line="product"] a[data-bag-picture]') as HTMLElement
    await expect([picture.tabIndex, picture.getAttribute('aria-hidden')]).toEqual([-1, 'true'])
    const title = drawer.getByRole('link', { name: 'The Paddock T-Shirt' })
    // As drawn: the title's own words and colour.
    await expect(getComputedStyle(title).color).toBe(getComputedStyle(title.closest('h3')!).color)
    await expect(getComputedStyle(title).textDecorationLine).toBe('none')
    await userEvent.click(title)
    await expect(args.onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(getComputedStyle(dialog).visibility).toBe('hidden'), { timeout: 3000 })
  },
}

/** W88 (WQ125): the picture's link closes the bag too. */
export const LinkFromThePicture: Story = {
  name: 'Link from the picture',
  args: { items: MEMBER_BAG, quote: ready(MEMBER_QUOTE), onClose: fn() },
  play: async ({ args, ...context }) => {
    const { dialog } = await opened({ args, ...context })
    await userEvent.click(dialog.querySelector('[data-bag-line="event"] a[data-bag-picture]') as HTMLElement)
    await expect(args.onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(getComputedStyle(dialog).visibility).toBe('hidden'), { timeout: 3000 })
  },
}

/** Many T-shirts, each a line of its own, for the bag to scroll. */
const LONG_BAG: BagItem[] = [...MEMBER_BAG, ...Array.from({ length: 6 }, (_, index) => ({ ...teeLine(1), lineId: `line-tee-${index}`, size: `Size ${index}` }))]

/**
 * W88 (WQ124): adding anything opens the bag showing what was added: the newest line is the last, and the lines are
 * scrolled to it (only the lines: the page beneath doesn't move). Focus goes to Close, as on any opening.
 */
export const OpensOnTheLineAdded: Story = {
  name: 'Opens on the line added',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: { items: LONG_BAG, quote: ready(MEMBER_QUOTE), shownLine: 'line-tee-5' },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    const scroller = dialog.querySelector('[data-bag="lines"]') as HTMLElement
    const added = dialog.querySelector('[data-line-id="line-tee-5"]') as HTMLElement
    await expect(scroller.scrollTop).toBeGreaterThan(0)
    await expect(box(added).bottom).toBeLessThanOrEqual(box(scroller).bottom + 1)
    await expect(box(added).top).toBeGreaterThanOrEqual(box(scroller).top - 1)
    await expect(drawer.getByRole('button', { name: 'Close' })).toHaveFocus()
    await expect(document.documentElement.scrollTop).toBe(0)
  },
}

/**
 * W88 (WQ126): it slides in and away over the long duration with its shade (Figma's prototype, Homepage to Bag and
 * back: its Slow spring, 667 ms; 640 the nearer). (WQ124) Taking the page from the booking panel, its shade is there
 * at once, with no fade, so the shade never goes between the two.
 */
export const Timing: Story = {
  play: async (context) => {
    const { dialog } = await opened(context)
    const shade = context.canvasElement.querySelector('[data-overlay="shade"]') as HTMLElement
    await expect([getComputedStyle(dialog).transitionDuration, getComputedStyle(shade).transitionDuration]).toEqual([`${DURATION_LONG}s`, `${DURATION_LONG}s`])
    await userEvent.keyboard('{Escape}')
    await expect([getComputedStyle(dialog).transitionDuration, getComputedStyle(shade).transitionDuration]).toEqual([`${DURATION_LONG}s`, `${DURATION_LONG}s`])
  },
}

export const ShadeAtOnce: Story = {
  name: 'Shade at once (from the booking panel)',
  args: { shadeAtOnce: true },
  play: async ({ canvasElement }) => {
    const shade = canvasElement.querySelector('[data-overlay="shade"]') as HTMLElement
    // There already, with nothing to fade.
    await expect([getComputedStyle(shade).opacity, getComputedStyle(shade).transitionProperty, shade.getAnimations().length]).toEqual(['1', 'none', 0])
  },
}

/** Esc and the shade close it; opened again from the Bag button, focus goes back to it on closing. */
export const Closing: Story = {
  play: async (context) => {
    const { dialog } = await opened(context)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(getComputedStyle(dialog).visibility).toBe('hidden'), { timeout: 3000 })
    const bag = within(context.canvasElement).getByRole('button', { name: 'Bag' })
    await userEvent.click(bag)
    await opened(context)
    await userEvent.click(context.canvasElement.querySelector('[data-overlay="shade"]') as HTMLElement)
    await waitFor(() => expect(getComputedStyle(dialog).visibility).toBe('hidden'), { timeout: 3000 })
    await expect(bag).toHaveFocus()
  },
}

/** Device=mobile, State=member ("Bag — Member", 1176:19501; over a page 1399:32689): 12px inside every edge of the window. */
export const MobileMember: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(round(box(dialog).left, box(dialog).top, window.innerWidth - box(dialog).right, window.innerHeight - box(dialog).bottom)).toEqual([12, 12, 12, 12])
    await expect(drawer.getByRole('heading', { name: 'Bag (7)' })).toBeVisible()
    const close = drawer.getByRole('button', { name: 'Close' })
    await expect(round(box(dialog).right - box(close).right, box(close).top - box(dialog).top)).toEqual([12, 12])
    // The lines scroll between the title and the footer, which stays at the foot.
    const scroller = dialog.querySelector('[data-bag="lines"]') as HTMLElement
    await expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight)
    const checkout = drawer.getByRole('button', { name: 'Checkout' })
    await expect(Math.round(box(dialog).bottom - box(checkout).bottom)).toBe(24)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Device=mobile, State=empty ("Bag — Empty", 1176:19620). */
export const MobileEmpty: Story = {
  globals: { viewport: { value: 'mobile', isRotated: false } },
  args: { items: [], quote: { status: 'ready', quote: null } },
  play: async (context) => {
    const { dialog, drawer } = await opened(context)
    await expect(round(box(dialog).left, window.innerWidth - box(dialog).right)).toEqual([12, 12])
    await expect(drawer.getByText(BAG_EMPTY)).toBeVisible()
  },
}

/**
 * The frame's bag (components/frame/BagPanel.tsx) with two T-shirts in it and one left: the Worker prices one and says
 * so, the bag's own quantity comes down to 1, and the words and the stepper's limit stay once the next answer no
 * longer flags it.
 */
export const QuantityReduced: Story = {
  args: { items: TWO_TEES, quote: { status: 'loading', quote: null } },
  render: () => {
    bagStore.setState({ items: TWO_TEES })
    let asked = 0
    const ask = async () => {
      asked += 1
      return asked === 1 ? ONE_TEE_LEFT_QUOTE : ONE_TEE_QUOTE
    }
    return (
      <>
        <OverlayTexture />
        <BagPanel open onClose={fn()} onEditBooking={fn()} ask={ask} token={async () => null} />
      </>
    )
  },
  play: async (context) => {
    const { dialog } = await opened(context)
    const [tee] = await waitFor(() => {
      const lines = linesIn(dialog)
      expect(lines).toHaveLength(1)
      return lines
    })
    const line = within(tee!)
    await waitFor(() => expect(line.getByRole('group', { name: 'The Paddock T-Shirt: quantity' })).toHaveTextContent('1'))
    await waitFor(() => expect(bagStore.getState().items[0]).toMatchObject({ kind: 'product', quantity: 1 }))
    await expect(line.getByText('Only 1 left. Quantity reduced to 1.')).toBeVisible()
    await expect(line.getByRole('button', { name: 'One more' })).toHaveAttribute('aria-disabled', 'true')
    await expect(line.getByRole('heading', { name: 'The Paddock T-Shirt' })).toBeVisible()
    bagStore.setState({ items: [] })
  },
}
