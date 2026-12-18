#!/usr/bin/env node
// W116 (WQ393): makes the Address module's map tiles. The map is our own: MapLibre GL JS draws vector tiles that are
// plain files of this site (public/map/tiles/{z}/{x}/{y}.pbf), so no map company is asked for anything when a visitor
// looks at it. This script cuts those files out of a Protomaps daily build of OpenStreetMap, once, on a developer's
// machine; nothing runs it at build time. Run it again to refresh the map, or after changing the area or the zooms:
//
//   node scripts/map/extract-tiles.mjs [--build 20261217] [--out public/map/tiles] [--layers all]
//
// - Source: https://build.protomaps.com/<build>.pmtiles (the Protomaps basemap, whole planet, one PMTiles file). Only
//   the few hundred tiles of our area are fetched, by HTTP range requests.
// - Data and licence: © OpenStreetMap contributors, Open Database Licence (ODbL), https://www.openstreetmap.org/copyright.
//   The map must say "© OpenStreetMap" (components/modules/content/AddressMap.tsx does).
// - Area and zooms: AREA and ZOOMS below. The map itself cannot be dragged or zoomed outside them (lib/map/place.ts
//   holds the same numbers, and lib/map/map.test.ts holds the two together).
// - Each tile is written un-gzipped (MapLibre reads it as it is; Cloudflare compresses it on the way out) and with only
//   the layers the style draws (LAYERS), which is what keeps the folder small.
// - extract.json, beside the tiles, records what was cut and when.
//
// No package is needed: the PMTiles file is read here by its published format (version 3).

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

/** The Protomaps build cut when no other is asked for. */
const BUILD = '20261217'

/** West, south, east, north: Hebden Bridge, Old Town and the valleys round them, about 10 km by 9 km. */
export const AREA = [-2.08, 53.71, -1.93, 53.79]

/** The Protomaps basemap stops at 15; MapLibre draws closer zooms from those tiles. */
export const ZOOMS = [11, 15]

/** The layers of a Protomaps tile the map's style draws (lib/map/style.ts). */
export const LAYERS = ['water', 'landuse', 'roads', 'places']

const args = process.argv.slice(2)
const arg = (name, otherwise) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 && args[at + 1] ? args[at + 1] : otherwise
}

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

// --- PMTiles, version 3 (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md) ---

const range = async (url, offset, length) => {
  const answer = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } })
  if (answer.status !== 206) throw new Error(`${url} answered ${answer.status} to a range request`)
  return Buffer.from(await answer.arrayBuffer())
}

const u64 = (buffer, at) => Number(buffer.readBigUInt64LE(at))

function header(buffer) {
  if (buffer.subarray(0, 7).toString('latin1') !== 'PMTiles' || buffer[7] !== 3) throw new Error('Not a PMTiles version 3 file')
  return {
    rootOffset: u64(buffer, 8),
    rootLength: u64(buffer, 16),
    leafOffset: u64(buffer, 40),
    tileOffset: u64(buffer, 56),
    internalCompression: buffer[97],
    tileCompression: buffer[98],
    minZoom: buffer[100],
    maxZoom: buffer[101],
  }
}

/** 1 is none and 2 gzip; a build packed any other way is not one this script reads. */
const unpacked = (buffer, compression) => {
  if (compression === 1) return buffer
  if (compression === 2) return gunzipSync(buffer)
  throw new Error(`Compression ${compression} is not read here`)
}

/** A reader of protobuf's variable-length numbers. Offsets pass 32 bits, so nothing here uses bit shifts. */
function reader(buffer) {
  let at = 0
  return {
    done: () => at >= buffer.length,
    at: () => at,
    skip: (bytes) => {
      at += bytes
    },
    varint: () => {
      let value = 0
      let scale = 1
      for (;;) {
        if (at >= buffer.length) throw new Error('A number runs past the end of what was read')
        const byte = buffer[at++]
        value += (byte & 0x7f) * scale
        if (byte < 0x80) return value
        scale *= 128
      }
    },
  }
}

function directory(buffer) {
  const read = reader(buffer)
  const count = read.varint()
  const entries = []
  let id = 0
  for (let i = 0; i < count; i++) {
    id += read.varint()
    entries.push({ id, run: 0, length: 0, offset: 0 })
  }
  for (const entry of entries) entry.run = read.varint()
  for (const entry of entries) entry.length = read.varint()
  entries.forEach((entry, i) => {
    const value = read.varint()
    entry.offset = value === 0 && i > 0 ? entries[i - 1].offset + entries[i - 1].length : value - 1
  })
  return entries
}

/** A tile's number in the file: every tile of the zooms before it, then its place along the Hilbert curve of its own. */
export function tileId(z, x, y) {
  let before = 0
  for (let i = 0; i < z; i++) before += 4 ** i
  const at = [x, y]
  let along = 0
  for (let s = 2 ** z / 2; s >= 1; s /= 2) {
    const rx = (at[0] & s) > 0 ? 1 : 0
    const ry = (at[1] & s) > 0 ? 1 : 0
    along += s * s * ((3 * rx) ^ ry)
    if (ry === 0) {
      if (rx === 1) {
        at[0] = s - 1 - at[0]
        at[1] = s - 1 - at[1]
      }
      at.reverse()
    }
  }
  return before + along
}

/** The last entry at or before a tile's number. */
const entryFor = (entries, id) => {
  let low = 0
  let high = entries.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (entries[middle].id > id) high = middle - 1
    else low = middle + 1
  }
  return high >= 0 ? entries[high] : null
}

// --- A vector tile is a list of layers (field 3), each with its name first (field 1). ---

/** The tile with only the layers asked for, byte for byte as they were. */
export function onlyLayers(tile, names) {
  const read = reader(tile)
  const kept = []
  while (!read.done()) {
    const start = read.at()
    const key = read.varint()
    if (key !== ((3 << 3) | 2)) throw new Error('A vector tile holds only layers')
    const length = read.varint()
    const body = read.at()
    const inner = reader(tile.subarray(body, body + length))
    let name = null
    while (!inner.done() && name === null) {
      const field = inner.varint()
      const bytes = (field & 7) === 2 ? inner.varint() : null
      if (field === ((1 << 3) | 2)) name = tile.subarray(body + inner.at(), body + inner.at() + bytes).toString('utf8')
      else if (bytes !== null) inner.skip(bytes)
      else if ((field & 7) === 0) inner.varint()
      else throw new Error('A layer field this script does not read')
    }
    read.skip(length)
    if (name !== null && names.includes(name)) kept.push(tile.subarray(start, body + length))
  }
  return Buffer.concat(kept)
}

/** The tile column and row a place is in. */
export function tileAt(z, lng, lat) {
  const n = 2 ** z
  const x = Math.floor(((lng + 180) / 360) * n)
  const radians = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * n)
  return [Math.min(Math.max(x, 0), n - 1), Math.min(Math.max(y, 0), n - 1)]
}

/** Every tile that touches the area, at every zoom. */
export function tilesOf(area, zooms) {
  const [west, south, east, north] = area
  const tiles = []
  for (let z = zooms[0]; z <= zooms[1]; z++) {
    const [x0, y0] = tileAt(z, west, north)
    const [x1, y1] = tileAt(z, east, south)
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push({ z, x, y })
  }
  return tiles
}

async function main() {
  const build = arg('build', BUILD)
  const out = path.resolve(web, arg('out', 'public/map/tiles'))
  const layers = arg('layers', '') === 'all' ? null : LAYERS
  const url = `https://build.protomaps.com/${build}.pmtiles`

  const head = header(await range(url, 0, 127))
  if (head.maxZoom < ZOOMS[1]) throw new Error(`The build stops at zoom ${head.maxZoom}`)
  const root = directory(unpacked(await range(url, head.rootOffset, head.rootLength), head.internalCompression))
  const leaves = new Map()
  const find = async (id) => {
    let entries = root
    for (let depth = 0; depth < 4; depth++) {
      const entry = entryFor(entries, id)
      if (!entry) return null
      if (entry.run > 0) return id < entry.id + entry.run ? entry : null
      if (!leaves.has(entry.offset)) leaves.set(entry.offset, directory(unpacked(await range(url, head.leafOffset + entry.offset, entry.length), head.internalCompression)))
      entries = leaves.get(entry.offset)
    }
    throw new Error('The directory is deeper than a PMTiles file may be')
  }

  // Nothing is deleted here: a tile already in the folder is written over, and one outside a smaller area stays until
  // it is taken out by hand (extract.json says how many tiles this run wrote; lib/map/map.test.ts counts the folder).
  await mkdir(out, { recursive: true })

  const tiles = tilesOf(AREA, ZOOMS)
  let written = 0
  let bytes = 0
  const perZoom = {}
  for (const { z, x, y } of tiles) {
    const entry = await find(tileId(z, x, y))
    if (!entry) continue
    const whole = unpacked(await range(url, head.tileOffset + entry.offset, entry.length), head.tileCompression)
    const tile = layers ? onlyLayers(whole, layers) : whole
    await mkdir(path.join(out, String(z), String(x)), { recursive: true })
    await writeFile(path.join(out, String(z), String(x), `${y}.pbf`), tile)
    written += 1
    bytes += tile.length
    perZoom[z] = (perZoom[z] ?? 0) + 1
  }

  const record = {
    source: url,
    data: '© OpenStreetMap contributors, Open Database Licence (ODbL)',
    schema: 'Protomaps basemap, version 4',
    area: AREA,
    zooms: ZOOMS,
    layers: layers ?? 'all',
    tiles: written,
    tilesPerZoom: perZoom,
    bytes,
    cut: new Date().toISOString().slice(0, 10),
  }
  await writeFile(path.join(out, 'extract.json'), `${JSON.stringify(record, null, 2)}\n`)
  console.log(`${written} of ${tiles.length} tiles, ${(bytes / 1024 / 1024).toFixed(2)} MB, written to ${path.relative(web, out)}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
