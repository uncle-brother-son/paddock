import 'maplibre-gl/dist/maplibre-gl.css'

import { Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl'

import { fontFacesOf, fontSourceFor } from '@/lib/checkout/field-look'
import { CLOSEST_ZOOM, FIRST_ZOOM, gestureWords, MAP_BOUNDS, PADDOCK, TILE_ZOOMS, WORKER_PATH } from '@/lib/map/place'
import { MAP_TOKENS, mapStyle, type MapColours } from '@/lib/map/style'

// W116 (WQ393): the part of the Address module's map that needs the map library. AddressMap.tsx asks for this file
// only once the module is near the window, so no page pays for MapLibre until its map is about to be seen.

export type MapStartFacts = {
  /** The empty box the map is drawn in. It carries the labels' text style, so the font is read from it. */
  frame: HTMLElement
  /** The pin's name for a screen reader, and its classes (the map library places the pin itself, so it is made here). */
  pin: { name: string; className: string }
  /** The map has drawn for the first time. */
  onReady: () => void
  /** Something it needs could not be had before it first drew: the style, a tile, the worker. */
  onFail: () => void
  /** One finger or the wheel alone was used on the map, which leaves them to the page: what to tell the visitor. */
  onPageGesture: (words: string) => void
}

/** Draws the map; what it answers takes it away again. Throws where the browser cannot draw one (no WebGL). */
export type MapStart = (facts: MapStartFacts) => () => void

/** The palette's colours where the map stands, each as a colour MapLibre reads ("#d6d2c2"), whatever way the stylesheet writes it. */
function coloursOf(frame: HTMLElement): MapColours {
  const tokens = getComputedStyle(frame)
  const ink = frame.ownerDocument.createElement('canvas').getContext('2d')
  const colour = (token: string): string => {
    const written = tokens.getPropertyValue(token).trim()
    if (!ink) return written
    ink.fillStyle = written
    return ink.fillStyle
  }
  return Object.fromEntries(Object.entries(MAP_TOKENS).map(([part, token]) => [part, colour(token)])) as MapColours
}

export const startMap: MapStart = ({ frame, pin, onReady, onFail, onPageGesture }) => {
  const origin = window.location.origin
  const type = getComputedStyle(frame)
  // The site's own font file, by the address the page already has it at (as the checkout hands it to Stripe's fields).
  const font = fontSourceFor(type.fontFamily, type.fontWeight, fontFacesOf(frame.ownerDocument))
  setWorkerUrl(`${origin}${WORKER_PATH}`)
  const map = new MapLibreMap({
    container: frame,
    style: mapStyle({ origin, colours: coloursOf(frame), fontUrl: font?.src ?? null }),
    center: [PADDOCK.lng, PADDOCK.lat],
    zoom: FIRST_ZOOM,
    minZoom: TILE_ZOOMS[0],
    maxZoom: CLOSEST_ZOOM,
    maxBounds: [[...MAP_BOUNDS[0]], [...MAP_BOUNDS[1]]],
    // WQ393, W140: one finger and the wheel scroll the page, past the map as anywhere else. Two fingers drag and pinch
    // it, ctrl (cmd on a Mac) and the wheel zoom it; a double press and the keyboard work as on any map.
    cooperativeGestures: true,
    // North stays up and the map stays flat: nothing here turns or tilts it.
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    // The credit is the module's own, in the site's type (AddressMap.tsx).
    attributionControl: false,
  })
  map.touchZoomRotate.disableRotation()
  map.keyboard.disableRotation()

  // MapLibre's own message (grey, in its type, over everything on the page) is taken away: AddressMap draws the site's.
  // MapLibre still names it as it shows and hides it, which does nothing once it is out of the page.
  frame.querySelector('.maplibregl-cooperative-gesture-screen')?.remove()
  // The bypass key is MapLibre's own choice (cmd where the browser says Mac), so the words name the key it waits for.
  const onAMac = navigator.userAgent.includes('Mac')
  map.on('cooperativegestureprevented', ({ gestureType }) => onPageGesture(gestureWords(gestureType === 'touch_pan' ? 'touch' : 'wheel', onAMac)))
  // A wheel the map has taken (it zooms, and says so by preventDefault) goes no further: Lenis, which listens on the
  // window, lets a ctrl wheel by but not a cmd one, and would scroll the page under the map as it zooms.
  const keepTaken = (event: WheelEvent) => {
    if (event.defaultPrevented) event.stopPropagation()
  }
  frame.addEventListener('wheel', keepTaken, { passive: true })

  const dot = frame.ownerDocument.createElement('div')
  dot.className = pin.className
  dot.setAttribute('role', 'img')
  dot.setAttribute('aria-label', pin.name)
  new Marker({ element: dot, anchor: 'center' }).setLngLat([PADDOCK.lng, PADDOCK.lat]).addTo(map)

  let drawn = false
  map.once('load', () => {
    drawn = true
    onReady()
  })
  // Once it has drawn, a tile that fails later leaves the map as it is.
  map.on('error', () => {
    if (!drawn) onFail()
  })
  return () => {
    frame.removeEventListener('wheel', keepTaken)
    map.remove()
  }
}
