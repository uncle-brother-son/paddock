import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// W111, item 8 (Wayne, 17 Dec): the cookie banner is the topmost thing on the page, whatever else is open. What lies over
// what is the z-index scale: 10 the header and what is over a picture, 20 a popup's shade, a toast and a video's controls,
// 30 the popups themselves, 40 the test copies' grid, 50 the cookie banner. Stripe's own windows (3D Secure, the wallets'
// sheets) are Stripe's, drawn at the browser's highest, and stay above it. Watched in a browser by the Frame / Cookie
// banner stories.

const WEB = path.resolve(__dirname, '../..')
const BANNER = 'components/frame/CookieBanner.tsx'

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const shipped = (dir: string): string[] =>
  readdirSync(path.join(WEB, dir)).flatMap((name) => {
    const file = `${dir}/${name}`
    if (statSync(path.join(WEB, file)).isDirectory()) return shipped(file)
    return /\.(ts|tsx|css)$/.test(name) && !/\.(stories|test)\.tsx?$/.test(name) ? [file] : []
  })

/** Every layer a file puts something on: `z-30`, `md:z-10`, `z-[99]`, `z-index: 1`, `zIndex: 5`. */
const layersIn = (source: string): number[] =>
  [...withoutComments(source).matchAll(/(?:^|[\s"'`:])-?z-\[?(\d+)\]?(?=[\s"'`])|z-index:\s*(-?\d+)|zIndex:?\s*['"]?(-?\d+)/gm)].map((found) => Number(found[1] ?? found[2] ?? found[3]))

describe('what lies over what (W111, item 8)', () => {
  const layers = ['app', 'components', 'features', 'lib'].flatMap(shipped).flatMap((file) => layersIn(readFileSync(path.join(WEB, file), 'utf8')).map((layer) => ({ file, layer })))

  it('reads the layers it is about', () => {
    expect(layersIn('className="fixed z-20 md:z-[60]" style={{ zIndex: 5 }} /* z-90 */')).toEqual([20, 60, 5])
    expect(layers).toContainEqual({ file: 'components/modules/booking/BookingPanel.tsx', layer: 30 })
    expect(layers).toContainEqual({ file: 'components/modules/content/HeroMedia.tsx', layer: 20 })
  })

  it('the cookie banner is on the highest, and nothing else is on it or over it', () => {
    expect(layers.filter(({ file }) => file === BANNER)).toEqual([{ file: BANNER, layer: 50 }])
    expect(layers.filter(({ file, layer }) => file !== BANNER && layer >= 50)).toEqual([])
  })

  it("nothing is drawn in the browser's own top layer, which is over every z-index", () => {
    const using = ['app', 'components', 'features', 'lib'].flatMap(shipped).filter((file) => /showModal\(|showPopover\(|\bpopover=|<dialog\b|requestFullscreen/.test(withoutComments(readFileSync(path.join(WEB, file), 'utf8'))))
    expect(using).toEqual([])
  })
})
