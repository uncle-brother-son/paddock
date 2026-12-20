// W116 (WQ393): where the Address module's map is, and what it may show. The map is the site's own: MapLibre GL JS
// draws vector tiles that are files of this site (public/map/tiles, cut by scripts/map/extract-tiles.mjs), so nothing
// is asked of a map company, and nothing is stored on the visitor's device. Plain numbers and addresses: nothing is
// imported here, and nothing here loads the map library.

/** The pin: The Paddock, where the club's Google listing has it (WQ436): Google's listing, not the postcode centre. */
export const PADDOCK = { lng: -2.0023936, lat: 53.7524552 } as const

/** The club's own listing on Google Maps, by Google's id for it. */
export const PADDOCK_LISTING = 'ChIJH9aN9bvre0gR3kba6QGx0ew'

/** West, south, east, north: the area the tiles were cut for (the script's AREA; lib/map/map.test.ts holds the two together). */
export const MAP_AREA = [-2.08, 53.71, -1.93, 53.79] as const

/** The zooms the tiles were cut at (the script's ZOOMS). */
export const TILE_ZOOMS = [11, 15] as const

/**
 * How far the map may be dragged: a little inside the tiles' area, so no part of the window is ever past the last
 * tile. MapLibre holds the whole window inside these, which also stops it zooming out past them.
 */
export const MAP_BOUNDS = [
  [MAP_AREA[0] + 0.005, MAP_AREA[1] + 0.003],
  [MAP_AREA[2] - 0.005, MAP_AREA[3] - 0.003],
] as const

/** The zoom the map opens at (Figma's map, 2296:40667, is drawn at about this), and the closest it goes: two past the tiles' last. */
export const FIRST_ZOOM = 15
export const CLOSEST_ZOOM = 17

/** The tiles, as files of this site. MapLibre is given the whole address: its worker has no page to read one against. */
export const TILES_PATH = '/map/tiles/{z}/{x}/{y}.pbf'

/**
 * MapLibre's worker, as a file of this site (a copy of the package's own, held to it by lib/map/map.test.ts): the site's
 * content security policy lets a worker start from the site's own files only (`worker-src 'self'`), and MapLibre would
 * otherwise look for it beside its own code, which a bundler has moved.
 */
export const WORKER_PATH = '/map/maplibre-gl-worker.js'

/**
 * W140 (Wayne): one finger and the wheel are the page's, so the map never holds a page being scrolled past it. Two
 * fingers move the map; ctrl and the wheel zoom it (cmd on a Mac, as MapLibre takes it there; a trackpad's pinch too).
 * What the map says when it is given one of the page's: `touch` for one finger, `wheel` for the wheel alone.
 */
export type MapGesture = 'touch' | 'wheel'
export const gestureWords = (gesture: MapGesture, onAMac: boolean): string => (gesture === 'touch' ? 'Use two fingers to move the map' : `Use ${onAMac ? 'cmd' : 'ctrl'} + scroll to zoom the map`)

/** What the map's data asks to be said beside it, and where its licence is. */
export const MAP_CREDIT = { words: '© OpenStreetMap', href: 'https://www.openstreetmap.org/copyright' } as const

/**
 * Directions to the club on Google Maps, which opens with the visitor's own start left for them to fill. Google goes to
 * the club's listing, and to the destination's words only if it can't find that.
 */
export const directionsLink = (destination: string): string => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&destination_place_id=${PADDOCK_LISTING}`
