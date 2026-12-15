import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { Footer } from '@/components/frame/Footer'
import { Header } from '@/components/frame/Header'
import { HeaderLogo } from '@/components/frame/HeaderLogo'
import { SAMPLE_FRAME } from '@/components/frame/sample-content'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { PAGE_THEME } from '@/lib/modules/section'

import { HeroMedia } from './content/HeroMedia'
import { PageHeader } from './content/PageHeader'
import { paragraphs, sampleMedia } from './content/sample-article'
import { SAMPLE_PICTURE } from './content/sample-media'
import { DESKTOP, MOBILE } from './content/story-parts'
import { TextBlock } from './content/TextBlock'
import { TextMediaSmoothie } from './content/TextMediaSmoothie'
import { PageColour } from './PageColour'

// W95b (WQ273; Wayne, 15 Dec): the Smoothies page is Mud throughout, its header and its footer included, as Figma draws
// it (1340:36858, and its phone, 1340:36861), where a module's own theme only colours the page while it is at the
// middle of the window (Frame/Page theme). The modules are as components/modules/PageModules.tsx draws them on a page
// whose Page Colour is Mud: none with a theme of its own, the hero in Mud.

const PLAIN = { theme: null, sectionId: null } as const

function SmoothiesPage() {
  return (
    <>
      <OverlayTexture />
      <Header variant="global" logo={<HeaderLogo animated />} menuLinks={SAMPLE_FRAME.menuLinks} />
      {/* As on the site: the page's own element, which holds main and the footer and has the page's background. */}
      <div data-page-transition="" className="bg-surface-primary">
        <main id="main" data-behind-popups="">
          <PageHeader title="Our Bespoke Smoothies" intro={paragraphs('Each of our smoothies are focused on Paddock’s mission for wellness.')} layout="split" buttons={[]} {...PLAIN} />
          <HeroMedia picture={SAMPLE_PICTURE} video={null} button={null} theme="mud" reducedMotion />
          <TextMediaSmoothie name="High Brown Knoll." text={paragraphs('Named after one of the highest moorland summits overlooking Hebden Bridge.')} ingredients="Chocolate, Banana" media={sampleMedia(400, 500)} flip={false} {...PLAIN} reducedMotion />
          <TextBlock heading="Simply add them on" text={paragraphs('Add them to your order and we can have them prepped for your arrival.')} button={{ text: 'Book Your Experience', href: '/book' }} buttonStyle="primary" align="center" {...PLAIN} />
          <PageColour colour="mud" />
        </main>
        <Footer content={SAMPLE_FRAME.footer} />
      </div>
    </>
  )
}

const meta = {
  title: 'Frame/Page colour',
  parameters: {
    padded: false,
    layout: 'fullscreen',
    nextjs: { appDirectory: true },
    // WQ91 (Wayne, 27 Nov): the muted words on Mud (here the footer's copyright line and the newsletter's field) are
    // 3.55:1, where small text needs 4.5:1, and Wayne accepts them as drawn. The rest of the check still runs.
    a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }] } },
  },
  render: () => <SmoothiesPage />,
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const MUD = { surface: 'rgb(110, 98, 88)', words: 'rgb(255, 255, 255)' } as const

const parts = (canvasElement: HTMLElement) => ({
  page: canvasElement.querySelector('[data-page-transition]') as HTMLElement,
  header: canvasElement.querySelector('header') as HTMLElement,
  footer: canvasElement.querySelector('footer') as HTMLElement,
  modules: [...canvasElement.querySelectorAll<HTMLElement>('main > [data-module]')],
})

/** From the top of the page to its foot, with each module and then the footer brought to the top of the window: all of it is Mud, at once and with no fade. */
const mudThroughout: NonNullable<Story['play']> = async ({ canvasElement }) => {
  const { page, header, footer, modules } = parts(canvasElement)
  await expect(modules.map((section) => section.dataset.module)).toEqual(['page-header', 'hero', 'text-media-smoothie', 'text-block'])
  await expect(page.dataset.theme).toBe('mud')
  // Nothing watches the page and nothing fades.
  await expect([page.hasAttribute(PAGE_THEME), canvasElement.querySelector('[data-page-themed]')]).toEqual([false, null])
  try {
    for (const section of [...modules, footer]) {
      const end = document.documentElement.scrollHeight - window.innerHeight
      const top = Math.min(Math.round(window.scrollY + section.getBoundingClientRect().top), end)
      window.scrollTo(0, top)
      await waitFor(() => expect(Math.round(window.scrollY)).toBe(top))
      await waitFor(() => expect(header.dataset.theme).toBe('mud'))
      await expect([getComputedStyle(page).backgroundColor, getComputedStyle(page).color]).toEqual([MUD.surface, MUD.words])
      await waitFor(() => expect(getComputedStyle(header).color).toBe(MUD.words))
      await expect(getComputedStyle(section.querySelector('h1, h2, p') ?? section).color).toBe(MUD.words)
    }
    await expect(getComputedStyle(footer).backgroundColor).toBe(MUD.surface)
  } finally {
    window.scrollTo(0, 0)
  }
}

export const Mud: Story = { name: 'Mud, from the header to the footer', globals: DESKTOP, play: mudThroughout }
export const MudOnAPhone: Story = { name: 'Mud (mobile)', globals: MOBILE, play: mudThroughout }

/**
 * Before the page's script has run, the stylesheet alone has the page, its words, its footer and the header in Mud, so
 * the page never shows Light first. Here what the script wrote is taken off again and the same is looked for.
 */
export const BeforeTheScript: Story = {
  name: 'Mud before the script has run',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const { page, header, footer } = parts(canvasElement)
    await waitFor(() => expect(header.dataset.theme).toBe('mud'))
    delete page.dataset.theme
    delete header.dataset.theme
    header.setAttribute('data-header-theme', 'page')
    try {
      await expect([getComputedStyle(page).backgroundColor, getComputedStyle(page).color]).toEqual([MUD.surface, MUD.words])
      await expect(getComputedStyle(footer).backgroundColor).toBe(MUD.surface)
      await expect(getComputedStyle(header).color).toBe(MUD.words)
    } finally {
      page.dataset.theme = 'mud'
      header.dataset.theme = 'mud'
      header.removeAttribute('data-header-theme')
    }
  },
}
