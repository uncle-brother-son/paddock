import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readGlobalsCss, ruleNamed } from '@/lib/design/read-stylesheet'
import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, type PageModule } from '@/lib/sanity/schemas'

import { addOnFeatureContent, backgroundScrollContent, facilitiesContent, textBlockContent } from './content'

// Brief W98, The Experience page (WQ291-WQ294): Facilities, AddOnFeature, BackgroundScroll and TextBlock's list. The page
// sample is Sanity's own answer, made by its query engine (briefs/W98-logs/tools/gen-page-samples.mjs, in the staff app
// repo).

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const modules = contentPageSchema.parse(answers.contentPage).modules
const byKey = <Type extends PageModule['type']>(key: string, type: Type) => {
  const found = modules.find((module) => module.key === key)
  if (!found || found.type !== type) throw new Error(`The sample has no ${type} with the key ${key}.`)
  return found as Extract<PageModule, { type: Type }>
}
/** The shape an address of Sanity's CDN asks for, width over height, to two places. */
const shapeAsked = (src: string | undefined) => {
  const query = new URL(src!).searchParams
  return Math.round((Number(query.get('w')) / Number(query.get('h'))) * 100) / 100
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => vi.unstubAllEnvs())

describe('Facilities (WQ291)', () => {
  const content = () => facilitiesContent(byKey('fa1', 'facilities'))!

  it('any number of rows in order, each with its own words and its own picture or video; a row with nothing in it is left out', () => {
    expect(byKey('fa1', 'facilities').rows).toHaveLength(4)
    expect(content().rows.map((row) => [row.title, row.text.map((paragraph) => paragraph.text), row.media?.picture.alt ?? null, row.media?.video !== null && row.media !== null])).toEqual([
      ['The Hot & Cold Ritual', ['Rooted in centuries of tradition.', "It's your ritual, at your pace."], 'Picture hero', false],
      ['Our Finnish Sauna', ['Step inside.'], 'Steam', true],
      ['Space to Slow Down', [], null, false],
    ])
    expect(content()).toMatchObject({ theme: 'dark', sectionId: 'facilities' })
  })

  it('one row is enough; with none there is no module', () => {
    const four = byKey('fa1', 'facilities')
    expect(facilitiesContent({ ...four, rows: four.rows.slice(3) })?.rows).toHaveLength(1)
    expect(facilitiesContent(byKey('fa2', 'facilities'))).toBeNull()
    expect(facilitiesContent({ ...four, rows: four.rows.slice(2, 3) })).toBeNull()
  })

  it("the picture is 3 by 2 on every screen (WQ335): Figma's box is 700 by 466.67 on a desktop and 390 by 260 on a phone", () => {
    const { picture } = content().rows[0]!.media!
    expect([shapeAsked(picture.desktop.src), shapeAsked(picture.mobile.src)]).toEqual([1.5, 1.5])
  })
})

describe('AddOnFeature (WQ292)', () => {
  const content = () => addOnFeatureContent(byKey('af1', 'addOnFeature'))!

  it("each Add-on's name with the word after it, once, and its own first picture; one that is not published is left out", () => {
    expect(content().items.map((item) => [item.name, item.picture?.alt ?? null])).toEqual([
      ['High Brown Knoll Smoothie', 'Picture tall'],
      // Its own name ends with the word already.
      ['Tom Tittiman Smoothie', null],
      ['Lumb Falls Smoothie', null],
    ])
    expect(content().heading).toBe('Our Smoothies')
    expect([shapeAsked(content().items[0]!.picture?.desktop.src), shapeAsked(content().items[0]!.picture?.mobile.src)]).toEqual([0.8, 0.8])
  })

  it('with no word after them the names are the Add-ons\' own', () => {
    for (const suffix of [null, '', '  ']) expect(addOnFeatureContent({ ...byKey('af1', 'addOnFeature'), suffix })?.items.map((item) => item.name), String(suffix)).toEqual(['High Brown Knoll', 'Tom Tittiman Smoothie', 'Lumb Falls'])
  })

  it('with no Add-on there is no module, whatever its label', () => {
    expect(addOnFeatureContent(byKey('af2', 'addOnFeature'))).toBeNull()
  })
})

describe('BackgroundScroll (WQ293)', () => {
  it("its background is cut as a HeroMedia's for each screen, its line trimmed, and its pictures 4 by 5 in order; one with no file is left out", () => {
    const content = backgroundScrollContent(byKey('bs1', 'backgroundScroll'))!
    expect([shapeAsked(content.background.picture.desktop.src), shapeAsked(content.background.picture.mobile.src)]).toEqual([1.78, 0.56])
    expect([content.line, content.theme]).toEqual(['Rooted in the Yorkshire Countryside', 'mud'])
    expect(content.pictures.map((one) => [one.key, one.picture.alt, one.video !== null])).toEqual([
      ['ba', 'Picture tall', false],
      ['bc', 'Steam', true],
    ])
    expect(shapeAsked(content.pictures[0]!.picture.desktop.src)).toBe(0.8)
  })

  it('with no background there is no module: its line and its pictures have nothing to pass over', () => {
    expect(backgroundScrollContent(byKey('bs2', 'backgroundScroll'))).toBeNull()
  })

  it("W108b (Wayne, 16 Dec): the line's shadow is a soft glow: a dark colour of the palette, no nearer than 12px of blur, with no drop to a side", () => {
    const { 'text-shadow': shadow, ...others } = ruleNamed(readGlobalsCss(), '@utility soft-glow').declarations
    const layers = shadow!.split(/,\s*/)
    expect(layers.length).toBeGreaterThan(1)
    for (const layer of layers) expect(layer).toMatch(/^0 0 var\(--spacing-(12|24|40)\) var\(--color-black-65\)$/)
    // The shadow alone: the line's colour, type and size are as they were.
    expect(others).toEqual({})
  })
})

describe("TextBlock's list (WQ294)", () => {
  it('its lines in order, an empty one left out; without one the block is what it was', () => {
    expect(textBlockContent(byKey('tb2', 'textBlock'))?.list).toEqual(['Changing facilities', 'Showers and toilets'])
    for (const key of ['k1', 'k2', 'k3', 'tb1']) expect(Object.keys(textBlockContent(byKey(key, 'textBlock'))!), key).not.toContain('list')
  })

  it('a list alone is something to show', () => {
    const listed = { ...byKey('tb2', 'textBlock'), text: [] }
    expect(textBlockContent(listed)?.list).toHaveLength(2)
    expect(textBlockContent({ ...listed, list: [' '] })).toBeNull()
  })
})

describe('with reduced motion', () => {
  it('nothing sticks or is pulled up: every such class is `motion-safe`', () => {
    for (const name of ['AddOnFeature', 'BackgroundScroll']) {
      const source = read(`components/modules/content/${name}.tsx`).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
      expect(source, name).toContain('motion-safe:sticky')
      expect(source.replaceAll('motion-safe:sticky', ''), name).not.toMatch(/(?<![\w-])sticky\b/)
    }
  })

  it('W108 (WQ336): the pictures of BackgroundScroll are only ever moved by a transform, and its line stays only for a visitor with motion', () => {
    const source = read('components/modules/content/BackgroundScroll.tsx').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    expect([...new Set([...source.matchAll(/\.style\.(\w+)/g)].map((found) => found[1]))].sort()).toEqual(['color', 'opacity', 'transform', 'visibility'])
    expect(source).not.toContain('will-change')
    expect(source.match(/motion-safe:sticky/g)).toHaveLength(2)
  })

  it('W107 (WQ328): nothing in Facilities sticks for anyone, and a row is only ever moved by a transform', () => {
    const source = read('components/modules/content/Facilities.tsx').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    expect(source).not.toMatch(/\bsticky\b/)
    expect([...source.matchAll(/\.style\.(\w+)/g)].map((found) => found[1])).toEqual(['transform', 'transform'])
    // Every row a layer from the start cost Chromium two to four frames on the page's first scroll (measured, W107). The 3D
    // transform makes a row one while it is held back, and no longer.
    expect(source).not.toContain('will-change')
    expect(source).toContain('`translate3d(0, ${lag}px, 0)`')
  })
})
