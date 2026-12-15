import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// W101 (WQ307, Wayne, 15 Dec): every hover's fade takes the long duration. This reads each component that answers to a
// mouse (a `hover:` or `group-hover:` class) and lists what in it still takes the short one, which must be one of the
// movements below and nothing else. The two hovers written in the stylesheet (`hero-button`, `feature-shade`) are held by
// lib/modules/hero-media.test.ts and lib/modules/feature-gallery.test.ts.

const WEB = path.resolve(__dirname, '../..')

/** `hover:bg-x`, `group-hover:opacity-100`, `group-hover/share:opacity-0`: never the words "State=hover: the tick". */
const ANSWERS_TO_A_MOUSE = /\bhover(\/[a-z]+)?:[a-z[-]/

/** What takes the short duration in those files, by how many lines say so. None is a hover that fades. */
const NOT_A_FADE: Readonly<Record<string, number>> = {
  // The logo opens to its full width under a mouse: it slides, it doesn't fade.
  'components/brand/Logo.tsx': 2,
  // The info panel's own slide.
  'components/modules/shop/ProductInfoPanel.tsx': 1,
  // The box or the circle as it is chosen.
  'components/ui/form-controls/Checkbox.tsx': 1,
  'components/ui/form-controls/Radio.tsx': 1,
  // The selected area's slide, and its words' colour with it.
  'components/ui/form-controls/Toggle.tsx': 2,
  // The square's slide across.
  'components/ui/form-controls/ToggleSimple.tsx': 1,
}

const sources = ['app', 'components', 'features'].flatMap((folder) =>
  readdirSync(path.join(WEB, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.tsx') && !/\.(stories|test)\.tsx$/.test(name))
    .map((name) => `${folder}/${name.split(path.sep).join('/')}`),
)
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')
const shortLines = (text: string) => text.split('\n').filter((line) => line.includes('duration-short')).length

describe('W101 (WQ307): every hover fades over the long duration', () => {
  const answering = sources.filter((file) => ANSWERS_TO_A_MOUSE.test(read(file)))

  it('nothing that answers to a mouse fades over the short duration', () => {
    expect(answering).toContain('components/ui/buttons/Button.tsx')
    expect(answering.length).toBeGreaterThan(25)
    const short = Object.fromEntries(answering.map((file) => [file, shortLines(read(file))] as const).filter(([, lines]) => lines > 0))
    expect(short).toEqual(NOT_A_FADE)
  })

  it('nor does what script shows for a mouse: a GalleryScroll note, the menu’s other links', () => {
    expect(shortLines(read('components/modules/content/GalleryScroll.tsx'))).toBe(0)
    expect(shortLines(read('components/frame/Menu.tsx'))).toBe(0)
  })
})
