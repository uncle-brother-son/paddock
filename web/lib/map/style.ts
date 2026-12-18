import type { FilterSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl'

import { MAP_AREA, TILE_ZOOMS, TILES_PATH } from './place'

// W116 (WQ393): how the Address module's map is drawn: Figma's beige map (2296:40667), as a MapLibre style. Its
// colours are the site's own palette, read from the page where the map stands (components/modules/content/
// address-map-start.ts) and handed in here, so no colour is written twice. Its labels are in the site's own font, by
// the file the page already has (the style's `font-faces`): the browser draws them, and no glyph files are served.
//
// The tiles are Protomaps' basemap (version 4) of OpenStreetMap; scripts/map/extract-tiles.mjs keeps only the four
// layers drawn here: `landuse`, `water`, `roads` and `places`.

/** The palette's tokens the map is drawn in (app/globals.css), by what each is for. */
export const MAP_TOKENS = {
  /** Open ground: Figma's map is white where nothing is built. */
  ground: '--color-white',
  /** Where there are houses: Surface/Primary's sand. */
  built: '--color-sand-light',
  /** Roads, and the thin lines of streams. */
  road: '--color-sand',
  /** The names of roads and places. */
  label: '--color-black',
  /** The edge round a name, so it reads over a road. */
  halo: '--color-white',
} as const

export type MapColours = Record<keyof typeof MAP_TOKENS, string>

/** The one name the labels' font goes by inside the style. */
export const MAP_FONT = 'Paddock'

/** What OpenStreetMap calls the built-up ground Figma draws in sand. */
const BUILT = ['residential', 'commercial', 'industrial', 'retail', 'school', 'university', 'college', 'hospital', 'farmyard']

/** A line's width at the zooms the tiles have, growing as the map zooms in (and on past the last tile). */
const widthBy = (at11: number, at13: number, at15: number, at17: number) => ['interpolate', ['exponential', 1.6], ['zoom'], 11, at11, 13, at13, 15, at15, 17, at17] as ['interpolate', ['exponential', number], ['zoom'], ...number[]]

type Facts = {
  /** The site's own address (the page's `location.origin`): the tiles are asked for by their whole address. */
  origin: string
  colours: MapColours
  /** The site's font file for the labels; null draws them in the browser's own sans-serif. */
  fontUrl: string | null
}

export function mapStyle({ origin, colours, fontUrl }: Facts): StyleSpecification {
  const font = [fontUrl ? MAP_FONT : 'sans-serif']
  const name = { 'text-font': font, 'text-letter-spacing': 0.02 } as const
  const ink = { 'text-color': colours.label, 'text-halo-color': colours.halo, 'text-halo-width': 1.5 } as const
  const road = (id: string, filter: FilterSpecification, width: ReturnType<typeof widthBy>, minzoom: number = TILE_ZOOMS[0]): LayerSpecification => ({
    id,
    type: 'line',
    source: 'paddock',
    'source-layer': 'roads',
    minzoom,
    filter,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colours.road, 'line-width': width },
  })
  return {
    version: 8,
    ...(fontUrl ? { 'font-faces': { [MAP_FONT]: fontUrl } } : {}),
    sources: {
      paddock: {
        type: 'vector',
        tiles: [`${origin}${TILES_PATH}`],
        minzoom: TILE_ZOOMS[0],
        maxzoom: TILE_ZOOMS[1],
        bounds: [...MAP_AREA],
      },
    },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': colours.ground } },
      { id: 'built', type: 'fill', source: 'paddock', 'source-layer': 'landuse', filter: ['in', ['get', 'kind'], ['literal', BUILT]], paint: { 'fill-color': colours.built } },
      { id: 'water', type: 'fill', source: 'paddock', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': colours.road, 'fill-opacity': 0.4 } },
      { id: 'streams', type: 'line', source: 'paddock', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'LineString'], minzoom: 13, paint: { 'line-color': colours.road, 'line-opacity': 0.6, 'line-width': 1 } },
      // The small roads first, so a main road is drawn over the ends of the lanes that meet it.
      road('lanes', ['==', ['get', 'kind'], 'minor_road'], widthBy(0.5, 0.75, 2, 6), 12),
      road('roads', ['all', ['==', ['get', 'kind'], 'major_road'], ['!', ['in', ['get', 'kind_detail'], ['literal', ['primary', 'trunk']]]]], widthBy(0.75, 1.5, 3.5, 9)),
      road('main-roads', ['any', ['==', ['get', 'kind'], 'highway'], ['in', ['get', 'kind_detail'], ['literal', ['primary', 'trunk']]]], widthBy(1.5, 4, 9, 20)),
      {
        id: 'stream-names',
        type: 'symbol',
        source: 'paddock',
        'source-layer': 'water',
        minzoom: 14,
        filter: ['all', ['==', ['geometry-type'], 'LineString'], ['has', 'name']],
        layout: { ...name, 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-size': 12 },
        paint: ink,
      },
      {
        id: 'road-names',
        type: 'symbol',
        source: 'paddock',
        'source-layer': 'roads',
        minzoom: 14,
        filter: ['all', ['in', ['get', 'kind'], ['literal', ['minor_road', 'major_road', 'highway']]], ['has', 'name']],
        layout: { ...name, 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-size': 11, 'symbol-spacing': 320 },
        paint: ink,
      },
      {
        id: 'road-numbers',
        type: 'symbol',
        source: 'paddock',
        'source-layer': 'roads',
        minzoom: 12,
        filter: ['all', ['has', 'ref'], ['in', ['get', 'kind_detail'], ['literal', ['primary', 'trunk', 'motorway']]]],
        layout: { ...name, 'symbol-placement': 'line', 'text-field': ['get', 'ref'], 'text-size': 11, 'symbol-spacing': 480 },
        paint: ink,
      },
      {
        id: 'place-names',
        type: 'symbol',
        source: 'paddock',
        'source-layer': 'places',
        filter: ['in', ['get', 'kind'], ['literal', ['locality', 'neighbourhood']]],
        layout: { ...name, 'text-field': ['get', 'name'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 15, 14], 'text-max-width': 8 },
        paint: ink,
      },
    ],
  }
}
