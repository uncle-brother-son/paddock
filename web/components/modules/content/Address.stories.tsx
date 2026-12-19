import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect, waitFor } from 'storybook/test'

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
    // The wheel is the page's: the map takes no part in it.
    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    map.querySelector('canvas')!.dispatchEvent(wheel)
    await expect(wheel.defaultPrevented).toBe(false)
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
