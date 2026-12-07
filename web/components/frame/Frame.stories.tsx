import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { ToastHost, useToast } from '@/components/components/feedback/Toast'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { addToBag, BAG_STORAGE_KEY, bagStore } from '@/lib/shop/bag'

import { FrameShell } from './FrameShell'
import { EMPTY_FRAME, SAMPLE_FRAME, SamplePage } from './sample-content'

const meta = {
  title: 'Frame/Whole page',
  component: FrameShell,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { variant: 'global', content: SAMPLE_FRAME, children: <SamplePage /> },
  // As the root layout does: the Overlay's texture filter, once for the page.
  decorators: [
    (Story) => (
      <>
        <OverlayTexture />
        <Story />
      </>
    ),
  ],
} satisfies Meta<typeof FrameShell>

export default meta
type Story = StoryObj<typeof meta>

/** The frame round a stand-in page, as the root layout puts it round every page: the header over the top, <main>, the footer. */
export const Global: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const main = canvasElement.querySelector('#main') as HTMLElement
    await expect(canvas.getByRole('main')).toBe(main)
    await expect(canvas.getByRole('banner')).toBeVisible()
    await expect(canvas.getByRole('contentinfo')).toBeInTheDocument()
    // One id, however many logos: none is used twice on the page.
    const ids = [...canvasElement.querySelectorAll('[id]')].map((element) => element.id)
    await expect(new Set(ids).size).toBe(ids.length)
  },
}

/** The same on a phone. */
export const GlobalOnAPhone: Story = {
  name: 'Global, on a phone',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async () => {
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** W92f (WQ210): a page with a press that puts a toast up, as the account's pages do. */
function PageWithAToast() {
  const { toast, show, close } = useToast()
  return (
    <section className="flex min-h-dvh items-center justify-center">
      <button type="button" onClick={() => show({ tone: 'success', words: 'Preferences saved' })}>
        Show the toast
      </button>
      <ToastHost toast={toast} onClose={close} />
    </section>
  )
}

/**
 * W92f (WQ210, Figma 1062:7950): the toast once it has slid in is over the header, 12 in from the window's top and
 * right; as drawn, it covers the header's links while it is up, and nothing of the header is drawn over it.
 */
const toastOverTheHeader = (viewport: 'desktop' | 'mobile'): Story => ({
  args: { children: <PageWithAToast /> },
  globals: { viewport: { value: viewport, isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Show the toast' }))
    const toast = canvasElement.querySelector('[data-toast="success"]') as HTMLElement
    const header = canvas.getByRole('banner')
    await waitFor(() => expect(Math.round(window.innerWidth - toast.getBoundingClientRect().right)).toBe(12), { timeout: 3000 })
    const [place, bar] = [toast.getBoundingClientRect(), header.getBoundingClientRect()]
    await expect([Math.round(place.top), place.top < bar.bottom]).toEqual([12, true])
    // Each corner of the toast, and its middle, is the toast's own: the header is under it.
    for (const [x, y] of [
      [place.left + 2, place.top + 2],
      [place.right - 2, place.top + 2],
      [place.left + 2, place.bottom - 2],
      [place.right - 2, place.bottom - 2],
      [(place.left + place.right) / 2, (place.top + place.bottom) / 2],
    ] as const) {
      await expect(toast.contains(document.elementFromPoint(x, y)), `${x}, ${y}`).toBe(true)
    }
  },
})

export const ToastOverTheHeader: Story = { name: 'A toast over the header', ...toastOverTheHeader('desktop') }

export const ToastOverTheHeaderOnAPhone: Story = { name: 'A toast over the header, on a phone', ...toastOverTheHeader('mobile') }

/** The checkout's frame: its own header and footer (a prop until the checkout route exists). */
export const Checkout: Story = {
  args: { variant: 'checkout' },
  globals: { viewport: { value: 'desktop', isRotated: false } },
}

/**
 * "Skip to content" (WQ13): press Tab once on any page and it shows top left as the small primary Button, with the
 * focus ring. Enter takes the keyboard to <main>.
 */
export const SkipToContent: Story = {
  name: 'Skip to content',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const skip = canvas.getByRole('link', { name: 'Skip to content' })
    await expect(getComputedStyle(skip).opacity).toBe('0')
    await userEvent.tab()
    await expect(skip).toHaveFocus()
    await waitFor(() => expect(getComputedStyle(skip).opacity).toBe('1'))
    const box = skip.getBoundingClientRect()
    // Figma's small Button is 33px tall: 12px above and below Label 12's capitals.
    await expect([box.left, box.top, Math.round(box.height)]).toEqual([16, 16, 33])
    await expect([getComputedStyle(skip).outlineStyle, getComputedStyle(skip).outlineWidth, getComputedStyle(skip).outlineOffset]).toEqual(['solid', '2px', '2px'])
    await userEvent.keyboard('{Enter}')
    await expect(canvasElement.querySelector('#main')).toHaveFocus()
    // The next Tab goes on into the page, not back to the header.
    await expect(getComputedStyle(skip).opacity).toBe('0')
  },
}

/**
 * W88 (WQ124, replacing WQ111): adding anything to the bag, from any page (here a product's Add to bag, as its page
 * calls it), opens the bag showing what was added; the same again opens it again. No toast is shown. (The bag's
 * figures come from the Worker, which Storybook doesn't have: its "couldn't load" line shows.)
 */
export const AddingOpensTheBag: Story = {
  name: 'Adding opens the bag',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    bagStore.setState({ items: [], added: null })
    const drawer = canvasElement.querySelector('[data-bag="drawer"]') as HTMLElement
    await expect(getComputedStyle(drawer).visibility).toBe('hidden')
    const tee = { name: 'The Paddock T-Shirt', detail: 'Brown - Medium', picture: null, href: '/shop/the-paddock-t-shirt-brown' }
    addToBag({ product: 'product-tee-brown', size: 'Medium' }, tee)
    await waitFor(() => expect(getComputedStyle(drawer).visibility).toBe('visible'))
    const bag = within(drawer)
    await expect(bag.getByRole('heading', { name: 'Bag (1)' })).toBeVisible()
    await expect(bag.getByRole('link', { name: 'The Paddock T-Shirt' })).toHaveAttribute('href', tee.href)
    await expect(canvasElement.querySelector('[data-toast]')).toBeNull()
    await userEvent.click(bag.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(getComputedStyle(drawer).visibility).toBe('hidden'), { timeout: 3000 })
    // The same size again: the same line, one more, and the bag opens again on it.
    addToBag({ product: 'product-tee-brown', size: 'Medium' }, tee)
    await waitFor(() => expect(getComputedStyle(drawer).visibility).toBe('visible'))
    await expect(bag.getByRole('heading', { name: 'Bag (2)' })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    bagStore.setState({ items: [], added: null })
  },
}

/**
 * W90c (W90b2 needs-decision 2): the bag is the browser's, so another tab's change to it is heard (`storage`, for
 * `paddock-bag` only) and the bag read again: the header's count and the drawer follow, without opening anything.
 */
export const TheBagFollowsOtherTabs: Story = {
  name: 'The bag follows other tabs',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    bagStore.setState({ items: [], added: null })
    const drawer = canvasElement.querySelector('[data-bag="drawer"]') as HTMLElement
    const kept = window.localStorage.getItem(BAG_STORAGE_KEY)
    const tee = { lineId: 'line-tee', kind: 'product', product: 'product-tee-brown', size: 'Medium', quantity: 2, show: { name: 'The Paddock T-Shirt', detail: 'Brown - Medium', picture: null, href: '/shop/the-paddock-t-shirt-brown' } }
    try {
      // Another tab adds two T-shirts: the browser's bag changes under this tab.
      window.localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify({ state: { items: [tee] }, version: 1 }))
      // A change to something else the browser keeps is none of the bag's.
      window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }))
      await new Promise((soon) => setTimeout(soon, 200))
      await expect(bagStore.getState().items).toEqual([])
      // The bag's own change: read again, and the header counts it. Nothing opens.
      window.dispatchEvent(new StorageEvent('storage', { key: BAG_STORAGE_KEY }))
      await waitFor(() => expect(canvas.getByRole('button', { name: 'Bag 2 items' })).toBeVisible())
      await expect(getComputedStyle(drawer).visibility).toBe('hidden')
      // The other tab's order is paid: its lines have left the bag, here too.
      window.localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify({ state: { items: [] }, version: 1 }))
      window.dispatchEvent(new StorageEvent('storage', { key: BAG_STORAGE_KEY }))
      await waitFor(() => expect(bagStore.getState().items).toEqual([]))
      await waitFor(() => expect(canvas.queryByRole('button', { name: 'Bag 2 items' })).toBeNull())
    } finally {
      if (kept === null) window.localStorage.removeItem(BAG_STORAGE_KEY)
      else window.localStorage.setItem(BAG_STORAGE_KEY, kept)
      bagStore.setState({ items: [], added: null })
    }
  },
}

/** With nothing in Sanity yet the frame still stands: the logo, the Menu button over an empty menu, a footer with no links. */
export const NothingInSanityYet: Story = {
  name: 'Nothing in Sanity yet',
  args: { content: EMPTY_FRAME },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Menu' })).toBeVisible()
    await expect(canvas.getByRole('contentinfo')).toBeInTheDocument()
    await expect(canvas.getByRole('link', { name: 'The Paddock Wellness Club' })).toBeVisible()
  },
}
