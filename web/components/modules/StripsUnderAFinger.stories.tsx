import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect, fn, waitFor } from 'storybook/test'

import { MotionProviders } from '@/components/providers/MotionProviders'
import { ProductGallery } from '@/components/shop/ProductGallery'
import { SAMPLE_ITEMS, SAMPLE_PRODUCT, SAMPLE_SIMILAR } from '@/components/shop/sample-shop'
import { SidewaysScroll } from '@/components/ui/SidewaysScroll'
import { merchRowCards } from '@/lib/shop/row'

import { FeatureGallery } from './content/FeatureGallery'
import { GalleryCarousel } from './content/GalleryCarousel'
import { Memberships } from './content/Memberships'
import { OUR_FACILITIES } from './content/sample-feature-gallery'
import { samplePicture } from './content/sample-media'
import { SAMPLE_MEMBERSHIP_CARDS, SAMPLE_NOTE, SAMPLE_PASS_CARDS, SAMPLE_SAVE_UP_TO } from './content/sample-memberships'
import { SessionPasses } from './content/SessionPasses'
import { MOBILE } from './content/story-parts'
import { UpSellRow } from './shop/UpSellRow'

// W138 (WQ516): every strip of the site that scrolls sideways, on a page that Lenis scrolls as the site's do, under a real
// finger as an Android phone gives it. A finger going up or down the window from a strip scrolls the page; one going
// sideways moves the strip. Until W138 an up-and-down swipe stayed in the strip in Chrome (the rules by
// `data-lenis-prevent-horizontal` in app/globals.css say why), and no other story could show it: they are drawn without
// Lenis. The finger is the browser's own (its DevTools protocol), which only the test run has: in Storybook itself these
// stories are the strips on a page, to swipe by hand. A new strip gets a story here.

const MERCH = merchRowCards({ items: SAMPLE_ITEMS.filter((item) => item.card.id !== 'gift'), picked: [] })
const picture = (key: string) => ({ key, picture: samplePicture(500, 400, `Picture ${key}`), video: null, shape: { phone: 1.25, desktop: 1.25 } })

const Page = ({ children }: { children: ReactNode }) => (
  <MotionProviders>
    <div className="h-screen p-16">Above</div>
    <div data-test="strip">{children}</div>
    <div className="h-[200vh] p-16">Below</div>
  </MotionProviders>
)

const meta = {
  title: 'Modules/Strips under a finger',
  component: Page,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  globals: MOBILE,
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

type Cdp = { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }

/** The thing inside the module that scrolls sideways. */
const stripIn = (canvasElement: HTMLElement): HTMLElement => {
  const found = [...canvasElement.querySelectorAll<HTMLElement>('[data-test="strip"] *')].filter((one) => getComputedStyle(one).overflowX === 'auto' && one.scrollWidth > one.clientWidth + 1)
  if (found.length !== 1) throw new Error(`${found.length} things scroll sideways here, not one`)
  return found[0]!
}

/** Once neither the page nor the strip has moved for four frames: a swipe's momentum and the strip's settling are over. */
async function atRest(strip: HTMLElement): Promise<void> {
  let same = 0
  let before = ''
  while (same < 4) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const now = `${window.scrollY} ${strip.scrollLeft}`
    same = now === before ? same + 1 : 0
    before = now
  }
}

const play: Story['play'] = async ({ canvasElement }) => {
  await waitFor(() => expect(document.documentElement.classList.contains('lenis')).toBe(true))
  const strip = stripIn(canvasElement)
  if (!('__vitest_browser__' in window)) return
  const { cdp } = (await import('vitest/browser')) as unknown as { cdp: () => Cdp }
  const finger = cdp()

  /**
   * One finger, put down in the middle of the strip and moved by `across` and `down` pixels. `went` looks at how far the page
   * and the strip have gone while the finger is still down: what comes after it lifts (momentum, the strip's settling) is
   * the browser's own, and how far that goes hangs on how fast this machine draws.
   */
  const swipe = async (across: number, down: number, went: (page: number, strip: number) => Promise<void>) => {
    // The last swipe's momentum first: it goes on after the strip is put back, and the finger would come down beside it.
    await atRest(strip)
    strip.scrollIntoView({ block: 'center', behavior: 'instant' })
    await atRest(strip)
    const box = strip.getBoundingClientRect()
    const before = { page: window.scrollY, strip: strip.scrollLeft }
    // The story is in a frame of the test's own page, and a touch is put on that page.
    const frame = window.frameElement?.getBoundingClientRect()
    const scale = frame ? frame.width / window.innerWidth : 1
    const at = (part: number) => [
      {
        x: (frame?.left ?? 0) + (window.innerWidth / 2 - across / 2 + across * part) * scale,
        y: (frame?.top ?? 0) + (Math.min(box.top + box.height / 2, window.innerHeight - 40) + down * part) * scale,
      },
    ]
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
    try {
      for (let step = 1; step <= 5; step += 1) await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 5) })
      await waitFor(() => went(window.scrollY - before.page, strip.scrollLeft - before.strip), { timeout: 3000 })
    } finally {
      await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
  }

  await finger.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  try {
    // A thumb never goes straight up: it drifts a little to the side.
    await swipe(20, -200, async (page, along) => {
      await expect(page).toBeGreaterThan(120)
      await expect(Math.abs(along)).toBeLessThan(2)
    })
    await swipe(-20, 200, async (page, along) => {
      await expect(page).toBeLessThan(-120)
      await expect(Math.abs(along)).toBeLessThan(2)
    })
    await swipe(-240, 15, async (page, along) => {
      await expect(along).toBeGreaterThan(120)
      await expect(Math.abs(page)).toBeLessThan(2)
    })
  } finally {
    await finger.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  }
}

const on = (children: ReactNode): Story => ({ args: { children }, play })

export const TheGalleryCarousel: Story = on(<GalleryCarousel items={['one', 'two', 'three', 'four'].map(picture)} theme={null} sectionId={null} />)
export const TheFeatureGallery: Story = on(<FeatureGallery {...OUR_FACILITIES} />)
export const TheMerchRow: Story = on(<UpSellRow type="merch" cards={MERCH} heading="Merch" link={null} section={{ theme: null, sectionId: null }} />)
export const TheSimilarProducts: Story = on(<UpSellRow type="products" cards={SAMPLE_SIMILAR} />)
export const TheMemberships: Story = on(
  <Memberships heading={null} saveUpTo={SAMPLE_SAVE_UP_TO} cards={SAMPLE_MEMBERSHIP_CARDS} note={SAMPLE_NOTE} theme={null} sectionId="memberships" onAdd={fn()} />
)
export const TheSessionPasses: Story = on(<SessionPasses heading={null} cards={SAMPLE_PASS_CARDS} theme={null} sectionId="passes" onAdd={fn()} />)
export const TheProductPictures: Story = on(<ProductGallery items={SAMPLE_PRODUCT.gallery} />)
export const TheSizeGuide: Story = on(
  <SidewaysScroll label="Size guide">
    <div className="h-[320px] w-[900px] bg-surface-card">A table wider than the phone</div>
  </SidewaysScroll>
)
