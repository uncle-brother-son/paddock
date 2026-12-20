import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { AREA, LAYERS, tileAt, tilesOf, ZOOMS } from '../../scripts/map/extract-tiles.mjs'

import { CLOSEST_ZOOM, directionsLink, FIRST_ZOOM, gestureWords, MAP_AREA, MAP_BOUNDS, MAP_CREDIT, PADDOCK, TILE_ZOOMS, TILES_PATH, WORKER_PATH } from './place'
import { MAP_FONT, MAP_TOKENS, mapStyle, type MapColours } from './style'

// W116 (WQ393): the Address module's map is the site's own. These hold the pieces to each other: the tiles in
// public/map to the script that cut them and to what the page asks for, the worker's copy to the package's, the style to
// the layers that were kept, and the whole to the site's own address (nothing is asked of anyone else).

const WEB = path.resolve(__dirname, '../..')
const TILES = path.join(WEB, 'public/map/tiles')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const COLOURS: MapColours = { ground: '#010101', built: '#020202', road: '#030303', label: '#040404', halo: '#050505' }
const style = mapStyle({ origin: 'https://site.test', colours: COLOURS, fontUrl: 'https://site.test/fonts/medium.woff2' })

/** Every tile file there is, as "z/x/y". */
const tileFiles = (): string[] =>
  readdirSync(TILES, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.pbf'))
    .map((file) => file.replace(/\.pbf$/, '').split(path.sep).join('/'))
    .sort()

describe('the map tiles are the ones the script cuts, and the ones the page asks for', () => {
  const extract = JSON.parse(read('public/map/tiles/extract.json')) as { source: string; data: string; area: number[]; zooms: number[]; layers: string[]; tiles: number; bytes: number }

  it('the page and the script name the same area and the same zooms', () => {
    expect([...MAP_AREA]).toEqual(AREA)
    expect([...TILE_ZOOMS]).toEqual(ZOOMS)
    expect([extract.area, extract.zooms, extract.layers]).toEqual([AREA, ZOOMS, LAYERS])
  })

  it('every tile of that area at those zooms is a file, and there is no other', () => {
    const wanted = (tilesOf(AREA, ZOOMS) as Array<{ z: number; x: number; y: number }>).map(({ z, x, y }) => `${z}/${x}/${y}`).sort()
    expect(tileFiles()).toEqual(wanted)
    expect(extract.tiles).toBe(wanted.length)
  })

  it('they are small: under 2 MB in all, and no one tile over 150 kB', () => {
    const sizes = tileFiles().map((tile) => statSync(path.join(TILES, `${tile}.pbf`)).size)
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(extract.bytes)
    expect(extract.bytes).toBeLessThan(2_000_000)
    expect(Math.max(...sizes)).toBeLessThan(150_000)
  })

  it('the record beside them says where they came from and whose data it is', () => {
    expect(extract.source).toMatch(/^https:\/\/build\.protomaps\.com\/\d{8}\.pmtiles$/)
    expect(extract.data).toContain('OpenStreetMap')
    expect(extract.data).toContain('ODbL')
  })

  it('the pin is inside the area, with room round it at the zoom the map opens at', () => {
    const [west, south, east, north] = MAP_AREA
    // Where the club's Google listing has it (WQ436).
    expect(PADDOCK).toEqual({ lat: 53.7524552, lng: -2.0023936 })
    expect(PADDOCK.lng).toBeGreaterThan(west + 0.03)
    expect(PADDOCK.lng).toBeLessThan(east - 0.03)
    expect(PADDOCK.lat).toBeGreaterThan(south + 0.02)
    expect(PADDOCK.lat).toBeLessThan(north - 0.02)
    // What may be dragged to is inside what was cut.
    expect(MAP_BOUNDS[0][0]).toBeGreaterThan(west)
    expect(MAP_BOUNDS[0][1]).toBeGreaterThan(south)
    expect(MAP_BOUNDS[1][0]).toBeLessThan(east)
    expect(MAP_BOUNDS[1][1]).toBeLessThan(north)
    expect(FIRST_ZOOM).toBeLessThanOrEqual(TILE_ZOOMS[1])
    expect(CLOSEST_ZOOM).toBeGreaterThanOrEqual(FIRST_ZOOM)
  })
})

describe("MapLibre's worker is a file of this site", () => {
  it("is the installed package's own, byte for byte", () => {
    const ours = readFileSync(path.join(WEB, 'public', WORKER_PATH))
    const theirs = readFileSync(path.join(WEB, 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs'))
    expect(ours.equals(theirs)).toBe(true)
  })

  it('the package is pinned to one exact version, so the copy cannot fall behind unseen', () => {
    const wanted = (JSON.parse(read('package.json')) as { dependencies: Record<string, string> }).dependencies['maplibre-gl']
    expect(wanted).toMatch(/^\d+\.\d+\.\d+$/)
    expect((JSON.parse(read('node_modules/maplibre-gl/package.json')) as { version: string }).version).toBe(wanted)
  })
})

describe('the map style', () => {
  it('asks only this site for its tiles, by the address the files have', () => {
    expect(Object.keys(style.sources)).toEqual(['paddock'])
    expect(style.sources.paddock).toEqual({ type: 'vector', tiles: ['https://site.test/map/tiles/{z}/{x}/{y}.pbf'], minzoom: 11, maxzoom: 15, bounds: [...MAP_AREA] })
    // The tile the pin is on, at the zoom the map opens at, is a file at the address the style asks for.
    const [x, y] = tileAt(FIRST_ZOOM, PADDOCK.lng, PADDOCK.lat) as [number, number]
    expect(existsSync(path.join(WEB, 'public', TILES_PATH.replace('{z}/{x}/{y}', `${FIRST_ZOOM}/${x}/${y}`)))).toBe(true)
    // No glyph or sprite files are served, by this site or anyone: the labels are drawn from the site's font file.
    expect(style.glyphs).toBeUndefined()
    expect(style.sprite).toBeUndefined()
    expect(JSON.stringify(style).match(/https?:\/\/[^"/]+/g)?.every((host) => host === 'https://site.test')).toBe(true)
  })

  it('draws only the layers the script kept', () => {
    const drawn = new Set(style.layers.flatMap((layer) => ('source-layer' in layer && layer['source-layer'] ? [layer['source-layer']] : [])))
    expect([...drawn].sort()).toEqual([...LAYERS].sort())
  })

  it("is drawn in the colours it is given, the site's own, and in no other", () => {
    const written = JSON.stringify(style)
    for (const colour of Object.values(COLOURS)) expect(written).toContain(colour)
    expect(written.replaceAll(/#0[1-5]0[1-5]0[1-5]/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    // Each is a token of the site's palette.
    const tokens = read('app/globals.css')
    for (const token of Object.values(MAP_TOKENS)) expect(tokens, token).toContain(`${token}:`)
  })

  it("writes every label in the site's font, from the file the page has; with none, in the browser's own", () => {
    const fonts = (from: typeof style) => [...new Set(from.layers.flatMap((layer) => (layer.type === 'symbol' ? [JSON.stringify(layer.layout?.['text-font'])] : [])))]
    expect(style['font-faces']).toEqual({ [MAP_FONT]: 'https://site.test/fonts/medium.woff2' })
    expect(fonts(style)).toEqual([JSON.stringify([MAP_FONT])])
    const plain = mapStyle({ origin: 'https://site.test', colours: COLOURS, fontUrl: null })
    expect(plain['font-faces']).toBeUndefined()
    expect(fonts(plain)).toEqual([JSON.stringify(['sans-serif'])])
  })
})

describe('what the map sends a visitor to', () => {
  it("directions are a Google Maps link to the club's own listing, with the start left to the visitor", () => {
    expect(directionsLink('The Paddock Wellness Club, Old Town, Hebden Bridge, HX7 8SW')).toBe('https://www.google.com/maps/dir/?api=1&destination=The%20Paddock%20Wellness%20Club%2C%20Old%20Town%2C%20Hebden%20Bridge%2C%20HX7%208SW&destination_place_id=ChIJH9aN9bvre0gR3kba6QGx0ew')
  })

  it("the credit names the data's owner and goes to its licence", () => {
    expect(MAP_CREDIT).toEqual({ words: '© OpenStreetMap', href: 'https://www.openstreetmap.org/copyright' })
  })

  it('the message on the map names two fingers on a touch screen, and the key the map waits for with the wheel (W140)', () => {
    expect([gestureWords('touch', false), gestureWords('touch', true)]).toEqual(['Use two fingers to move the map', 'Use two fingers to move the map'])
    expect([gestureWords('wheel', false), gestureWords('wheel', true)]).toEqual(['Use ctrl + scroll to zoom the map', 'Use cmd + scroll to zoom the map'])
  })
})

describe('the map is asked for only where it is drawn', () => {
  it('only the map starter imports the map library, and only AddressMap asks for the starter, when it is wanted', () => {
    const starter = read('components/modules/content/address-map-start.ts')
    expect(starter).toMatch(/from 'maplibre-gl'/)
    const map = read('components/modules/content/AddressMap.tsx')
    expect(map).not.toMatch(/from 'maplibre-gl/)
    expect(map).toMatch(/\(\) => import\('\.\/address-map-start'\)/)
    for (const file of ['components/modules/content/Address.tsx', 'components/modules/AddressModule.tsx', 'lib/map/place.ts', 'lib/contact/address.ts']) expect(read(file), file).not.toMatch(/from 'maplibre-gl|import\('maplibre-gl|address-map-start/)
  })

  it('one finger and the wheel are the page’s (W140), it never turns or tilts, and it stores nothing', () => {
    const starter = read('components/modules/content/address-map-start.ts')
    for (const off of ['cooperativeGestures: true', 'dragRotate: false', 'pitchWithRotate: false', 'touchPitch: false', 'attributionControl: false']) expect(starter, off).toContain(off)
    // ctrl or cmd and the wheel zoom it: the wheel's zoom is MapLibre's default, so nothing may switch it off.
    expect(starter).not.toMatch(/scrollZoom/)
    for (const file of ['components/modules/content/address-map-start.ts', 'components/modules/content/AddressMap.tsx']) expect(read(file), file).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/)
  })
})
