import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

import { MotionProviders } from '@/components/providers/MotionProviders'
import { painted } from '@/components/ui/story-kit'
import { MAP_CREDIT } from '@/lib/map/place'

import { Address } from './Address'
import type { MapLoader } from './AddressMap'
import { SAMPLE_ADDRESS } from './sample-address'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, tenth } from './story-parts'

// Figma "Address" (2296:40715): its two variants in Light and Dark with the site's own map drawn, then the hours and
// address staying in the window, reduced motion, a map that cannot be drawn, and Site settings with nothing in them
// (W116, WQ391, WQ393).

const meta = {
  title: 'Modules/Content/Address',
  component: Address,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { ...SAMPLE_ADDRESS },
} satisfies Meta<typeof Address>

export default meta
type Story = StoryObj<typeof meta>

const DIRECTIONS = 'https://www.google.com/maps/dir/?api=1&destination=The%20Paddock%20Wellness%20Club%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew'

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="address"]') as HTMLElement
  const part = (name: string) => section.querySelector(`[data-address="${name}"]`) as HTMLElement
  return { section, info: part('info'), details: part('details'), hours: part('hours'), address: part('address'), map: part('map'), mapCard: part('map-card'), credit: part('map-credit') }
}

/** The map has drawn: the library came, the style and the first tiles were read, and the credit is beside it. */
const mapDrawn = async (canvasElement: HTMLElement) => {
  await waitFor(() => expect(parts(canvasElement).map.dataset.map).toBe('ready'), { timeout: 20000 })
}

/** What the hours say, a line for each day. */
const hoursSaid = (canvasElement: HTMLElement) => {
  const { hours } = parts(canvasElement)
  const days = [...hours.querySelectorAll('dt')].map((day) => day.textContent)
  const times = [...hours.querySelectorAll('dd')].map((time) => time.textContent)
  return days.map((day, index) => `${day} ${times[index]}`)
}

const FIGMA_HOURS = ['Monday 7:00 - 20:15', 'Tuesday 11:30 - 17:30', 'Wednesday Closed', 'Thursday 7:00 - 20:15', 'Friday 7:00 - 20:15', 'Saturday 7:00 - 20:15', 'Sunday 7:00 - 19:15']

/**
 * Device=desktop (2296:40667): 900px tall with 80px above and below. The hours and the address on six columns (16, 346 by
 * 740) with no ground, no corners and no space round them (W118); the map on the other eighteen (370, 1054 by 740). "Opening
 * Hours:" and "Find us at:" in Label 12; the days and their hours in Copy 14, two columns 32px apart; the address in
 * Link 14 on its two lines with the arrow after it, 64px under the hours.
 */
export const Desktop: Story = {
  name: 'Device=desktop',
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    const { section, info, details, hours, address, map } = parts(canvasElement)
    const hoursHeading = canvas.getByRole('heading', { level: 3, name: 'Opening Hours:' })
    const addressHeading = canvas.getByRole('heading', { level: 3, name: 'Find us at:' })
    await fontsIn(hoursHeading, hours.querySelector('dt')!)
    await expect(canvas.getByRole('heading', { level: 2, name: 'Opening hours and how to find us' })).toBeInTheDocument()
    await expect(near(box(section).height)).toBe(900)
    await expect([near(box(info).left), near(box(info).top - box(section).top), near(box(info).width), near(box(info).height)]).toEqual([16, 80, 346, 740])
    await expect([getComputedStyle(info).backgroundColor, getComputedStyle(info).borderRadius, getComputedStyle(info).padding]).toEqual(['rgba(0, 0, 0, 0)', '0px', '0px'])
    await expect([near(box(map).left), near(box(map).top - box(section).top), near(box(map).width), near(box(map).height), getComputedStyle(map).borderRadius]).toEqual([370, 80, 1054, 740, '4px'])
    await expect([near(box(details).left), near(box(hoursHeading).left)]).toEqual([16, 16])
    await expect([getComputedStyle(hoursHeading).fontSize, getComputedStyle(addressHeading).fontSize, getComputedStyle(hours.querySelector('dt')!).fontSize]).toEqual(['12px', '12px', '14px'])
    await expect(hoursSaid(canvasElement)).toEqual(FIGMA_HOURS)
    const [monday, tuesday] = [...hours.querySelectorAll('dt')] as [HTMLElement, HTMLElement]
    const firstTime = hours.querySelector('dd') as HTMLElement
    await expect([near(box(monday).top - box(hoursHeading).bottom), near(box(firstTime).left - Math.max(...[...hours.querySelectorAll('dt')].map((day) => box(day).right))), near(box(addressHeading).top - box(hours).bottom)]).toEqual([16, 32, 64])
    // A line of Copy 14 is 19.6px (1.4) with Figma's 4px between two lines.
    await expect(tenth(box(tuesday).top - box(monday).top)).toBe(23.6)
    const link = canvas.getByRole('link', { name: /The Paddock, Old Town, Hebden Bridge, HX7 8SW/ })
    await expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')?.split(' ').includes('noopener')]).toEqual([DIRECTIONS, '_blank', true])
    await expect([...link.querySelectorAll('span.block')].map((line) => line.textContent?.trim())).toEqual(['The Paddock, Old Town,', 'Hebden Bridge, HX7 8SW'])
    await expect([getComputedStyle(link).fontSize, getComputedStyle(link).textDecorationLine, getComputedStyle(link).color]).toEqual(['14px', 'underline', painted(section, 'text-text-muted-primary', 'color')])
    await expect(near(box(link).top - box(addressHeading).bottom)).toBe(16)
    await expect(address.querySelector('svg')).not.toBeNull()
    await mapDrawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const DesktopDark: Story = { ...inDark(Desktop), name: 'Device=desktop (Dark)' }

/** Device=mobile (2296:40714): 40px above and below; the hours and the address the grid's whole width (358), with no ground and no space round them (W118); the map 64px under them, 500px tall. */
export const Mobile: Story = {
  name: 'Device=mobile',
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    const { section, info, details, hours, map } = parts(canvasElement)
    await fontsIn(canvas.getByRole('heading', { level: 3, name: 'Opening Hours:' }), hours.querySelector('dt')!)
    await expect([near(box(info).left), near(box(info).top - box(section).top), near(box(info).width), getComputedStyle(info).backgroundColor]).toEqual([16, 40, 358, 'rgba(0, 0, 0, 0)'])
    await expect([near(box(details).top - box(info).top), near(box(info).bottom - box(details).bottom), getComputedStyle(details).position]).toEqual([0, 0, 'static'])
    // Figma's 64px, from the foot of the words themselves.
    await expect([near(box(map).left), near(box(map).top - box(details.lastElementChild!).bottom), near(box(map).width), near(box(map).height), near(box(section).bottom - box(map).bottom)]).toEqual([16, 64, 358, 500, 40])
    await expect(hoursSaid(canvasElement)).toEqual(FIGMA_HOURS)
    await mapDrawn(canvasElement)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}
export const MobileDark: Story = { ...inDark(Mobile), name: 'Device=mobile (Dark)' }

/**
 * The map (WQ393): the site's own, drawn by MapLibre from files of this site, with a pin on The Paddock and
 * OpenStreetMap's credit, small, at its foot. It asks nothing of any other site, sets no cookie and stores nothing, and
 * the mouse's wheel is left to scroll the page.
 */
export const TheMap: Story = {
  name: 'The map is drawn from the site’s own files',
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const before = { cookies: document.cookie, local: localStorage.length, session: sessionStorage.length }
    await mapDrawn(canvasElement)
    const { map, credit } = parts(canvasElement)
    await expect(map.querySelector('canvas')).not.toBeNull()
    const pin = map.querySelector('[role="img"]') as HTMLElement
    await expect(pin.getAttribute('aria-label')).toBe('The Paddock Wellness Club')
    // The pin is on the club, which the map opens on: the middle of the map.
    const middle = (element: Element) => [box(element).left + box(element).width / 2, box(element).top + box(element).height / 2] as const
    await waitFor(() => expect([Math.round(middle(pin)[0] - middle(map)[0]), Math.round(middle(pin)[1] - middle(map)[1])]).toEqual([0, 0]))
    await expect([credit.firstChild?.textContent, credit.getAttribute('href'), credit.getAttribute('target'), getComputedStyle(credit).fontSize]).toEqual([MAP_CREDIT.words, MAP_CREDIT.href, '_blank', '12px'])
    await expect([near(box(map).right - box(credit).right), near(box(map).bottom - box(credit).bottom)]).toEqual([8, 8])
    // Everything the map read is a file of this site.
    const read = performance.getEntriesByType('resource').map((entry) => new URL(entry.name))
    await expect([...new Set(read.filter((address) => address.pathname.startsWith('/map/')).map((address) => address.pathname))]).toEqual(['/map/maplibre-gl-worker.js'])
    // Its tiles are read by its worker, out of the page's sight: one of them is there to be had, as a file of this site.
    const tile = await fetch('/map/tiles/15/16201/10559.pbf')
    await expect([tile.ok, (await tile.arrayBuffer()).byteLength > 1000]).toEqual([true, true])
    await expect(read.filter((address) => address.origin !== window.location.origin)).toEqual([])
    await expect({ cookies: document.cookie, local: localStorage.length, session: sessionStorage.length }).toEqual(before)
    // The wheel alone is the page's: the map takes no part in it (W140: ctrl or cmd with it zooms the map).
    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    map.querySelector('canvas')!.dispatchEvent(wheel)
    await expect(wheel.defaultPrevented).toBe(false)
  },
}

/** Where the pin is from the middle of the map, which it opens on: [0, 0] until the map is moved or zoomed round another place. */
const pinFromMiddle = (map: HTMLElement): [number, number] => {
  const pin = box(map.querySelector('[role="img"]')!)
  const whole = box(map)
  return [Math.round(pin.left + pin.width / 2 - (whole.left + whole.width / 2)), Math.round(pin.top + pin.height / 2 - (whole.top + whole.height / 2))]
}

/** The message over the map (W140), once it is there. */
const messageOn = async (map: HTMLElement): Promise<HTMLElement> => {
  await waitFor(() => expect(map.querySelector('[data-address="map-message"]')).not.toBeNull())
  return map.querySelector('[data-address="map-message"]') as HTMLElement
}

/** The module on a page that Lenis scrolls, as the site's are, with room above and below (W140). */
const onALenisPage: Story['render'] = (args) => (
  <MotionProviders>
    <div className="h-[1200px]" />
    <Address {...args} />
    <div className="h-[1200px]" />
  </MotionProviders>
)

/** Until neither the page nor the pin has moved for four frames: a scroll's or a swipe's momentum is over. */
const atRest = async (map: HTMLElement) => {
  let same = 0
  let before = ''
  while (same < 4) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const now = `${window.scrollY} ${pinFromMiddle(map).join(' ')}`
    same = now === before ? same + 1 : 0
    before = now
  }
}

/** The map drawn, in the window, with Lenis running and everything still. */
const mapInView = async (canvasElement: HTMLElement): Promise<HTMLElement> => {
  const { section, map } = parts(canvasElement)
  window.scrollTo(0, window.scrollY + box(section).top)
  await mapDrawn(canvasElement)
  await waitFor(() => expect(document.documentElement.classList.contains('lenis')).toBe(true))
  map.scrollIntoView({ block: 'start', behavior: 'instant' })
  await atRest(map)
  await waitFor(() => expect(pinFromMiddle(map)).toEqual([0, 0]))
  return map
}

/**
 * W140: the wheel alone scrolls the page past the map and the map says how to zoom it, in the site's words and type:
 * MapLibre's own grey message is not on the page. With ctrl (cmd on a Mac, where MapLibre waits for that key) the wheel
 * zooms the map, round the place under the mouse, and the page is not scrolled as well: the wheel goes no further than the
 * map, where Lenis would take a cmd wheel.
 */
export const WheelOnTheMap: Story = {
  name: 'The wheel scrolls the page; ctrl or cmd and the wheel zoom the map',
  globals: DESKTOP,
  render: onALenisPage,
  play: async ({ canvasElement }) => {
    const map = await mapInView(canvasElement)
    const canvas = map.querySelector('canvas') as HTMLCanvasElement
    await expect(map.querySelector('.maplibregl-cooperative-gesture-screen')).toBeNull()
    const reachedThePage: Event[] = []
    const count = (event: Event) => reachedThePage.push(event)
    window.addEventListener('wheel', count)
    try {
      const turn = (keys: { ctrlKey?: boolean; metaKey?: boolean }) => {
        // A quarter of the way in from the map's top left corner: a zoom round there moves the pin from the middle.
        const at = { clientX: box(map).left + box(map).width / 4, clientY: box(map).top + box(map).height / 4 }
        const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true, ...at, ...keys })
        canvas.dispatchEvent(wheel)
        return wheel
      }
      const pageWas = window.scrollY
      const alone = turn({})
      // It reaches the page, and Lenis scrolls the page for it, past the map (Lenis takes it with preventDefault, on the
      // window: "The map is drawn from the site's own files" shows that the map itself leaves the wheel alone).
      await expect(reachedThePage.includes(alone)).toBe(true)
      await waitFor(() => expect(window.scrollY - pageWas).toBeGreaterThan(60))
      const message = await messageOn(map)
      const onAMac = navigator.userAgent.includes('Mac')
      await expect([message.textContent, message.dataset.shown, message.getAttribute('aria-hidden')]).toEqual([`Use ${onAMac ? 'cmd' : 'ctrl'} + scroll to zoom the map`, 'true', 'true'])
      // Over the whole map, in the popups' shade, the words on a white card in Copy 14, in the middle.
      const card = message.firstElementChild as HTMLElement
      await expect([near(box(message).width), near(box(message).height)]).toEqual([near(box(map).width), near(box(map).height)])
      await expect([getComputedStyle(message).backgroundColor, getComputedStyle(card).backgroundColor, getComputedStyle(card).fontSize]).toEqual([painted(card, 'bg-object-dark-shade'), 'rgb(255, 255, 255)', '14px'])
      await expect([near(box(card).left + box(card).width / 2 - box(map).left), near(box(card).top + box(card).height / 2 - box(map).top)]).toEqual([near(box(map).width / 2), near(box(map).height / 2)])
      // It goes again a second after the last turn of the wheel.
      await waitFor(() => expect(message.dataset.shown).toBe('false'), { timeout: 3000 })
      // The map did not move for the wheel alone.
      await expect(pinFromMiddle(map)).toEqual([0, 0])
      for (const keys of [{ ctrlKey: true }, ...(onAMac ? [{ metaKey: true }] : [])]) {
        await atRest(map)
        const was = { pin: pinFromMiddle(map), page: window.scrollY }
        const zoom = turn(keys)
        await expect([zoom.defaultPrevented, reachedThePage.includes(zoom)]).toEqual([true, false])
        // Zoomed out round the place under the mouse: the pin moves towards it, and the page stays where it was.
        await waitFor(() => expect(pinFromMiddle(map)).not.toEqual(was.pin), { timeout: 3000 })
        await atRest(map)
        await expect([window.scrollY, message.dataset.shown]).toEqual([was.page, 'false'])
      }
    } finally {
      window.removeEventListener('wheel', count)
      window.scrollTo(0, 0)
    }
  },
}

type Cdp = { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }

/**
 * W140 (W138's report): on a phone one finger on the map scrolls the page, as anywhere else, and the map says "Use two
 * fingers to move the map"; two fingers move it and the page stays. The page is scrolled by Lenis as the site's are. The
 * fingers are the browser's own (its DevTools protocol, as in StripsUnderAFinger.stories.tsx), which only the test run
 * has: in Storybook itself this is the map on a page, to try by hand.
 */
export const FingersOnTheMap: Story = {
  name: 'One finger scrolls the page; two fingers move the map',
  globals: MOBILE,
  render: onALenisPage,
  play: async ({ canvasElement }) => {
    const map = await mapInView(canvasElement)
    if (!('__vitest_browser__' in window)) return
    const { cdp } = (await import('vitest/browser')) as unknown as { cdp: () => Cdp }
    const fingers = cdp()
    /** Fingers put down a little apart across the map, a third of the way down the window, and moved `down` pixels together. */
    const swipe = async (count: 1 | 2, down: number, went: (page: number, pin: number) => Promise<void>) => {
      await atRest(map)
      map.scrollIntoView({ block: 'start', behavior: 'instant' })
      await atRest(map)
      const before = { page: window.scrollY, pin: pinFromMiddle(map)[1] }
      const frame = window.frameElement?.getBoundingClientRect()
      const scale = frame ? frame.width / window.innerWidth : 1
      const at = (part: number) =>
        [box(map).left + box(map).width / 3, box(map).left + (box(map).width * 2) / 3].slice(0, count).map((x) => ({
          x: (frame?.left ?? 0) + x * scale,
          y: (frame?.top ?? 0) + (window.innerHeight / 3 + down * part) * scale,
        }))
      const start = at(0)
      await fingers.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: start })
      try {
        for (let step = 1; step <= 5; step += 1) await fingers.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step / 5) })
        await waitFor(() => went(window.scrollY - before.page, pinFromMiddle(map)[1] - before.pin), { timeout: 3000 })
      } finally {
        await fingers.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
    }
    await fingers.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
    try {
      await swipe(1, -200, async (page, pin) => {
        await expect(page).toBeGreaterThan(120)
        await expect(pin).toBe(0)
      })
      const message = await messageOn(map)
      await expect([message.textContent, message.dataset.shown]).toEqual(['Use two fingers to move the map', 'true'])
      await waitFor(() => expect(message.dataset.shown).toBe('false'), { timeout: 3000 })
      await swipe(2, 150, async (page, pin) => {
        await expect(pin).toBeGreaterThan(100)
        await expect(page).toBe(0)
      })
      await expect(message.dataset.shown).toBe('false')
    } finally {
      await fingers.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      window.scrollTo(0, 0)
    }
  },
}

/** A page round the module, so there is something to scroll from and to. */
const onAPage: Story['render'] = (args) => (
  <>
    <div className="h-[1200px]" />
    <Address {...args} />
    <div className="h-[1200px]" />
  </>
)

/** A map that is never drawn: for the stories that are not about it. */
const noMapYet: MapLoader = () => new Promise(() => {})

/**
 * Figma's StikyGroup: the hours and the address start level with the map's top and, once the page has brought them to their
 * place in the window (275px down a window of 900px or more; on a shorter one a little above its middle), stay there
 * while the map passes, until they are 24px above its foot.
 */
export const DetailsStay: Story = {
  name: 'The hours and the address stay in the window',
  globals: DESKTOP,
  args: { loader: noMapYet },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, info, details } = parts(canvasElement)
    const held = Math.min(275, window.innerHeight / 2 - 150)
    const sectionAt = async (top: number) => {
      window.scrollTo(0, window.scrollY + box(section).top - top)
      await waitFor(() => expect(Math.abs(box(section).top - top)).toBeLessThan(1))
    }
    try {
      await expect(getComputedStyle(details).position).toBe('sticky')
      // On its way in, they are level with the map's top.
      await sectionAt(400)
      await expect(near(box(details).top - box(info).top)).toBe(0)
      // With the module at the window's top, as Figma draws it, they are at their place.
      await sectionAt(0)
      await expect(near(box(details).top)).toBe(held)
      await sectionAt(-200)
      await expect(near(box(details).top)).toBe(held)
      // They go out with the map, the words 24px above its foot.
      await sectionAt(-700)
      await expect(near(box(info).bottom - box(details.lastElementChild!).bottom)).toBe(24)
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Reduced motion: nothing stays in the window. The hours and the address are level with the map's top. */
export const ReducedMotion: Story = {
  name: 'With reduced motion',
  globals: DESKTOP,
  args: { loader: noMapYet, reducedMotion: true },
  render: onAPage,
  play: async ({ canvasElement }) => {
    const { section, info, details, map } = parts(canvasElement)
    try {
      await expect(getComputedStyle(details).position).toBe('static')
      window.scrollTo(0, window.scrollY + box(section).top + 200)
      await waitFor(() => expect(Math.abs(box(section).top + 200)).toBeLessThan(1))
      await expect(near(box(details).top - box(info).top)).toBe(0)
      await expect([near(box(info).height), near(box(map).height)]).toEqual([740, 740])
    } finally {
      window.scrollTo(0, 0)
    }
  },
}

/** Counts each time the map library is asked for, where the story can read it, and never brings it. */
const counting: MapLoader = () => {
  document.body.dataset.mapAsked = String(Number(document.body.dataset.mapAsked ?? 0) + 1)
  return new Promise(() => {})
}

/** The map library is asked for only when the module is within about a window of being seen, and then once. */
export const AskedForWhenNear: Story = {
  name: 'The map is asked for only when it is near',
  globals: DESKTOP,
  args: { loader: counting },
  render: (args) => (
    <>
      <div className="h-[3000px]" />
      <Address {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { section, map } = parts(canvasElement)
    try {
      delete document.body.dataset.mapAsked
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await expect([document.body.dataset.mapAsked, map.dataset.map]).toEqual([undefined, 'waiting'])
      // Its ground is there at its full size from the start, so nothing moves when the map comes.
      await expect([near(box(map).width), near(box(map).height), getComputedStyle(map).backgroundColor]).toEqual([1054, 740, 'rgb(255, 255, 255)'])
      window.scrollTo(0, window.scrollY + box(section).top - window.innerHeight - 400)
      await waitFor(() => expect(document.body.dataset.mapAsked).toBe('1'))
      await expect(map.dataset.map).toBe('drawing')
      window.scrollTo(0, window.scrollY + box(section).top)
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await expect(document.body.dataset.mapAsked).toBe('1')
    } finally {
      delete document.body.dataset.mapAsked
      window.scrollTo(0, 0)
    }
  },
}

/** A card in the map's place, the same size, which goes to the same directions as the address, in a new tab. */
const cardInstead: Story['play'] = async ({ canvas, canvasElement }) => {
  const link = await canvas.findByRole('link', { name: 'Get directions on Google Maps (opens in a new tab)' })
  const { section, mapCard, map } = parts(canvasElement)
  await expect([map, mapCard]).toEqual([null, link])
  await expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')?.split(' ').includes('noopener')]).toEqual([DIRECTIONS, '_blank', true])
  await expect([near(box(link).left), near(box(link).width), near(box(link).height), getComputedStyle(link).borderRadius]).toEqual([370, 1054, 740, '4px'])
  await expect([getComputedStyle(link).backgroundColor, getComputedStyle(link).color]).toEqual([painted(section, 'bg-surface-card'), painted(section, 'text-text-primary', 'color')])
  await expect(canvas.getByRole('link', { name: /The Paddock, Old Town/ }).getAttribute('href')).toBe(DIRECTIONS)
}

/** The map library could not be had (the visitor's connection dropped, or a blocker took it). */
export const MapFails: Story = {
  name: 'The map fails: its files do not come',
  globals: DESKTOP,
  args: { loader: () => Promise.reject(new Error('The map library did not load')) },
  play: cardInstead,
}

/** The browser cannot draw one (no WebGL): the map library says so as it starts. */
export const MapCannotBeDrawn: Story = {
  name: 'The map fails: the browser cannot draw it',
  globals: DESKTOP,
  args: {
    loader: () =>
      Promise.resolve({
        startMap: () => {
          throw new Error('Failed to initialize WebGL')
        },
      }),
  },
  play: cardInstead,
}

/** Its style or its first tiles could not be read: the map says so before it has drawn anything. */
export const MapFailsAsItDraws: Story = {
  name: 'The map fails: its tiles cannot be read',
  globals: DESKTOP,
  args: {
    loader: () =>
      Promise.resolve({
        startMap: ({ onFail }) => {
          const later = window.setTimeout(onFail, 0)
          return () => window.clearTimeout(later)
        },
      }),
  },
  play: cardInstead,
}
export const MapFailsMobile: Story = {
  name: 'The map fails (mobile)',
  globals: MOBILE,
  args: { loader: () => Promise.reject(new Error('The map library did not load')) },
  play: async ({ canvas, canvasElement }) => {
    const link = await canvas.findByRole('link', { name: 'Get directions on Google Maps (opens in a new tab)' })
    await expect([near(box(link).left), near(box(link).width), near(box(link).height), near(box(link).top - box(parts(canvasElement).info).bottom)]).toEqual([16, 358, 500, 64])
  },
}

/** Site settings with no opening hours: the address alone. */
export const NoHours: Story = {
  name: 'No opening hours in Site settings',
  globals: DESKTOP,
  args: { hours: [], loader: noMapYet },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.queryByRole('heading', { level: 3, name: 'Opening Hours:' })).toBeNull()
    const { details, address } = parts(canvasElement)
    await expect([details.children.length, details.firstElementChild, near(box(address).top - box(details).top)]).toEqual([1, address, 0])
  },
}

/** Site settings with neither: the map alone, which has the module's whole width. */
export const MapAlone: Story = {
  name: 'No hours and no address: the map alone',
  globals: DESKTOP,
  args: { hours: [], address: null, loader: noMapYet, theme: 'dark', sectionId: 'find-us' },
  play: async ({ canvasElement }) => {
    const { section, info, map } = parts(canvasElement)
    await expect([section.id, section.dataset.theme, info]).toEqual(['find-us', 'dark', null])
    await expect([near(box(map).left), near(box(map).width), near(box(map).height)]).toEqual([16, 1408, 740])
  },
}
