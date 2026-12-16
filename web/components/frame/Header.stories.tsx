import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'

import { LOGO_LABEL } from '@/components/brand/Logo'
import { OverlayTexture } from '@/components/ui/media/Overlay'

import { Header } from './Header'
import { HeaderLogo } from './HeaderLogo'
import { FramePanelsContext, type FramePanels } from './useFramePanels'
import { SAMPLE_FRAME, SamplePage } from './sample-content'

const meta = {
  title: 'Frame/Header',
  component: Header,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { variant: 'global', logo: <HeaderLogo animated />, menuLinks: SAMPLE_FRAME.menuLinks },
  render: (args) => (
    <>
      <OverlayTexture />
      <Header {...args} />
      <main id="main" data-behind-popups="">
        <SamplePage />
      </main>
    </>
  ),
} satisfies Meta<typeof Header>

export default meta
type Story = StoryObj<typeof meta>

const headerIn = (canvasElement: HTMLElement) => canvasElement.querySelector('header') as HTMLElement

const scrollTo = async (top: number) => {
  window.scrollTo(0, top)
  await waitFor(() => expect(Math.round(window.scrollY)).toBe(top), { timeout: 3000 })
}

/**
 * Figma Header, Device=desktop, Type=global: the logo, then Menu at column 18 and Book, Account and Bag at the right.
 * Book and Account are links (to /book and /account) with the buttons' look; every one of them shows the hand.
 * Hover the logo and it opens out to the full name. The header is see-through; over the dark first section its
 * words are the Dark mode's.
 */
export const Global: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByRole('link', { name: LOGO_LABEL })).toBeVisible()
    for (const name of ['Menu', 'Bag']) await expect(canvas.getByRole('button', { name })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Book' }).getAttribute('href')).toBe('/book')
    await expect(canvas.getByRole('link', { name: 'Account' }).getAttribute('href')).toBe('/account')
    // The same look, link or button: 8px all round, and the hand.
    const looks = ['Menu', 'Bag'].map((name) => canvas.getByRole('button', { name })).concat(['Book', 'Account'].map((name) => canvas.getByRole('link', { name })))
    for (const control of looks) await expect([getComputedStyle(control).padding, getComputedStyle(control).cursor]).toEqual(['8px', 'pointer'])
    // A link with words only is exactly as tall as a button with words only.
    const height = (control: HTMLElement) => control.getBoundingClientRect().height
    await expect([height(canvas.getByRole('link', { name: 'Book' })), height(canvas.getByRole('link', { name: 'Account' }))]).toEqual([height(canvas.getByRole('button', { name: 'Bag' })), height(canvas.getByRole('button', { name: 'Bag' }))])
    const header = headerIn(canvasElement)
    await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
    // Figma: 24px above and below a 25px row of buttons, and Menu starting at column 18 (1019px of 1440).
    await expect(Math.round(canvas.getByRole('button', { name: 'Menu' }).getBoundingClientRect().left)).toBe(1019)
    await expect(Math.round(canvas.getByRole('button', { name: 'Bag' }).getBoundingClientRect().right)).toBe(1424)
    await expect(getComputedStyle(header).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  },
}

/** Figma Header, Device=mobile, Type=global: the wordmark, then Menu, Book and Bag. Account is in the menu. */
export const GlobalOnAPhone: Story = {
  name: 'Global, on a phone',
  globals: { viewport: { value: 'mobile', isRotated: false } },
  play: async ({ canvas }) => {
    for (const name of ['Menu', 'Bag']) await expect(canvas.getByRole('button', { name })).toBeVisible()
    await expect(canvas.getByRole('link', { name: 'Book' })).toBeVisible()
    await expect(canvas.queryByRole('link', { name: 'Account' })).toBeNull()
    await expect(Math.round(canvas.getByRole('button', { name: 'Bag' }).getBoundingClientRect().right)).toBe(374)
  },
}

/** Figma Header, Type=checkout: the wordmark and Bag only, on grid columns 3 to 22. */
export const Checkout: Story = {
  args: { variant: 'checkout', logo: <HeaderLogo animated={false} /> },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Bag' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Menu' })).toBeNull()
    await expect(canvas.queryByRole('dialog')).toBeNull()
  },
}

/** Three in the bag (the frame's count), as the stories below give it. */
const THREE_IN_THE_BAG: FramePanels = { bagCount: 3, open: () => true }

/**
 * W90a2 (W90a noticed 1): with something in the bag the header's Bag reads "BAG 3", and its name begins with the words
 * seen ("Bag 3 items"), so a voice user saying what they see reaches it (axe's label-content-name-mismatch passes).
 */
export const BagWithACount: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <FramePanelsContext value={THREE_IN_THE_BAG}>{Story()}</FramePanelsContext>],
  play: async ({ canvas }) => {
    const bag = canvas.getByRole('button', { name: 'Bag 3 items' })
    await expect(bag.textContent).toBe('Bag 3')
  },
}

/** W90a2 (the lead's call): the checkout's header draws "BAG" with no count, as Figma does, whatever the bag holds. */
export const CheckoutWithABag: Story = {
  args: { variant: 'checkout', logo: <HeaderLogo animated={false} /> },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  decorators: [(Story) => <FramePanelsContext value={THREE_IN_THE_BAG}>{Story()}</FramePanelsContext>],
  play: async ({ canvas }) => {
    const bag = canvas.getByRole('button', { name: 'Bag' })
    await expect([bag.textContent, bag.hasAttribute('aria-label')]).toEqual(['Bag', false])
  },
}

/**
 * Scrolling down takes the header away; any scroll up brings it back, wherever the page is (Wayne, 24 Nov). Its
 * words follow the section beneath: Dark over the first section, Light further down.
 */
export const AwayOnTheWayDown: Story = {
  name: 'Away on the way down, back on the way up',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    const header = headerIn(canvasElement)
    await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
    await scrollTo(900)
    await waitFor(() => expect(header.getBoundingClientRect().bottom).toBeLessThanOrEqual(0), { timeout: 3000 })
    await scrollTo(800)
    await waitFor(() => expect(header.getBoundingClientRect().top).toBe(0), { timeout: 3000 })
    await waitFor(() => expect(header.dataset.theme).toBe('light'), { timeout: 3000 })
    await scrollTo(0)
    await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
  },
}

/** The room what sticks leaves for the header (lib/frame/header-room.ts), as a stylesheet reads it. */
const roomForIt = () => getComputedStyle(document.documentElement).getPropertyValue('--header-room')

/**
 * W107 (WQ328), Site Settings' "Keep the header on screen": it never slides away, up or down the page. It stays see-through
 * and takes the colour of what is beneath it, as the other does, and says how tall it is, for what sticks under it.
 */
const staying = (value: 'desktop' | 'mobile', height: number): Story => ({
  args: { stays: true },
  globals: { viewport: { value, isRotated: false } },
  play: async ({ canvasElement }) => {
    const header = headerIn(canvasElement)
    const there = () => [header.getBoundingClientRect().top, getComputedStyle(header).translate, getComputedStyle(header).backgroundColor]
    const here = [0, 'none', 'rgba(0, 0, 0, 0)']
    await document.fonts.ready
    await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
    await waitFor(() => expect(roomForIt()).toBe(`${header.offsetHeight}px`))
    await expect(Math.abs(header.offsetHeight - height)).toBeLessThanOrEqual(1)
    try {
      for (const top of [400, 900]) {
        await scrollTo(top)
        // The header has looked at the page (its colour says so) and is where it was, with nothing on its way.
        if (top > 800) await waitFor(() => expect(header.dataset.theme).toBe('light'), { timeout: 3000 })
        for (let drawn = 0; drawn < 5; drawn += 1) {
          await expect(there()).toEqual(here)
          await new Promise((done) => requestAnimationFrame(done))
        }
      }
      await scrollTo(0)
      await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
      await expect(there()).toEqual(here)
    } finally {
      window.scrollTo(0, 0)
    }
  },
})
export const Stays: Story = { ...staying('desktop', 73), name: 'Kept on screen' }
export const StaysOnAPhone: Story = { ...staying('mobile', 57), name: 'Kept on screen, on a phone' }

/** The checkout's header stays too. */
export const CheckoutStays: Story = {
  name: 'Checkout, kept on screen',
  args: { variant: 'checkout', stays: true, logo: <HeaderLogo animated={false} /> },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    const header = headerIn(canvasElement)
    try {
      await scrollTo(900)
      await waitFor(() => expect(header.dataset.theme).toBe('light'), { timeout: 3000 })
      await expect([header.getBoundingClientRect().top, getComputedStyle(header).translate]).toEqual([0, 'none'])
      await scrollTo(0)
      await waitFor(() => expect(header.dataset.theme).toBe('dark'), { timeout: 3000 })
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Off (an editor has not turned it on): nothing leaves room for a header that slides away, whatever it was before. */
export const NoRoomWhenItSlidesAway: Story = {
  name: 'No room kept for one that slides away',
  tags: ['!dev'],
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    const header = headerIn(canvasElement)
    await expect(roomForIt()).toBe('0px')
    try {
      await scrollTo(900)
      await waitFor(() => expect(header.getBoundingClientRect().bottom).toBeLessThanOrEqual(0), { timeout: 3000 })
      await expect(roomForIt()).toBe('0px')
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Keyboard focus landing on the header while it is away brings it back: what has focus is never out of sight. */
export const BackForTheKeyboard: Story = {
  name: 'Back for the keyboard',
  tags: ['!dev'],
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvas, canvasElement }) => {
    const header = headerIn(canvasElement)
    await scrollTo(900)
    await waitFor(() => expect(header.getBoundingClientRect().bottom).toBeLessThanOrEqual(0), { timeout: 3000 })
    await userEvent.tab()
    await expect(canvas.getByRole('link', { name: LOGO_LABEL })).toHaveFocus()
    await waitFor(() => expect(header.getBoundingClientRect().top).toBe(0), { timeout: 3000 })
  },
}
