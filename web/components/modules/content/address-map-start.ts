import 'maplibre-gl/dist/maplibre-gl.css'

import { Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl'

import { fontFacesOf, fontSourceFor } from '@/lib/checkout/field-look'
import { CLOSEST_ZOOM, FIRST_ZOOM, MAP_BOUNDS, PADDOCK, TILE_ZOOMS, WORKER_PATH } from '@/lib/map/place'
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

export const startMap: MapStart = ({ frame, pin, onReady, onFail }) => {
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
    // WQ393: it is dragged and zoomed as any map is (a pinch, a double press, the keyboard), but the wheel scrolls the page.
    scrollZoom: false,
    // North stays up and the map stays flat: nothing here turns or tilts it.
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    // The credit is the module's own, in the site's type (AddressMap.tsx).
    attributionControl: false,
  })
  map.touchZoomRotate.disableRotation()
  map.keyboard.disableRotation()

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
  return () => map.remove()
}
