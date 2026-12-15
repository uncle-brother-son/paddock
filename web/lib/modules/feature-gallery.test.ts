import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { childNamed, readGlobalsCss, ruleNamed } from '@/lib/design/read-stylesheet'
import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, type FeatureGalleryModule } from '@/lib/sanity/schemas'

import { featureGalleryContent } from './content'

// Brief W100 (WQ302): what a FeatureGallery shows, from Sanity's own answer (briefs/W100-logs/tools/gen-page-samples.mjs,
// in the staff app repo), and its sizes in the stylesheet. Its endless row is ./loop.test.ts; how it looks and moves is
// its stories.

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const modules = contentPageSchema.parse(answers.contentPage).modules
const byKey = (key: string): FeatureGalleryModule => {
  const found = modules.find((module) => module.key === key)
  if (found?.type !== 'featureGallery') throw new Error(`The sample has no featureGallery with the key ${key}.`)
  return found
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

describe('what it shows', () => {
  const content = () => featureGalleryContent(byKey('fg1'))!

  it('its heading, its button and its section settings', () => {
    expect(content()).toMatchObject({ heading: 'Our Facilities', button: { text: 'Find out more', href: '#facilities' }, theme: 'dark', sectionId: 'our-facilities' })
  })

  it('its cards in order, each with its own picture or video and its name; one whose picture has no file is left out', () => {
    expect(content().cards.map((card) => [card.key, card.name, card.picture.alt, card.video !== null])).toEqual([
      ['c1', 'Finnish Sauna', 'Picture hero', false],
      ['c2', 'The Cold Plunges', 'Steam', true],
      ['c3', 'The Cafe', 'Picture tall', false],
      ['c4', null, 'Picture tall', false],
    ])
  })

  it('a card goes where its link does; with no link, a page not published, or no name for the link to be read by, nowhere', () => {
    expect(content().cards.map((card) => card.href)).toEqual(['/the-experience', null, null, null])
  })

  it("the picture is 3 by 2 from 768px and 2 by 3 below it (Wayne, 15 Dec: Figma's phone card); a film has its phone poster there", () => {
    for (const { picture } of content().cards) expect([shapeAsked(picture.desktop.src), shapeAsked(picture.mobile.src)]).toEqual([1.5, 0.67])
    const film = content().cards[1]!
    expect([film.picture.desktop.src.includes('hero-1600x900'), film.picture.mobile.src.includes('tall-900x1600'), film.video?.phoneUrl]).toEqual([true, true, 'https://cdn.sanity.io/files/p/d/tall.mp4'])
  })

  it('with no card there is no module, whatever its heading and its button', () => {
    expect(byKey('fg2').heading).toBe('No card yet')
    expect(featureGalleryContent(byKey('fg2'))).toBeNull()
  })
})

describe('its sizes and its movement', () => {
  const css = readGlobalsCss()
  const base = childNamed(css, '@layer base')

  it("a card is Figma's columns of the grid: 4 of 6 with the gutter between two, and from 768px 13 of 24 with an empty column", () => {
    const root = childNamed(base, ':root').declarations
    const desktop = childNamed(childNamed(base, '@media (width >= 48rem)'), ':root').declarations
    expect([root, desktop].map((declared) => [declared['--feature-card-columns'], declared['--feature-gap-columns']])).toEqual([['4', '0'], ['13', '1']])
  })

  it('it rests with a card in the middle, by the browser, and never while script moves it; a card changes sides with no transition', () => {
    const strip = ruleNamed(css, '@utility feature-strip')
    expect([strip.declarations['scroll-snap-type'], strip.declarations['overflow-x'], strip.declarations['overscroll-behavior-x']]).toEqual(['x mandatory', 'auto', 'contain'])
    expect(childNamed(strip, '&[data-script-moves]').declarations).toEqual({ 'scroll-snap-type': 'none' })
    expect(ruleNamed(css, '@utility feature-slot').declarations['scroll-snap-align']).toBe('center')
    expect(Object.keys(ruleNamed(css, '@utility feature-card').declarations).filter((name) => name.startsWith('transition'))).toEqual([])
  })

  it('the shade is hidden only where the main pointer is a mouse, and shows there for a pointer or the keyboard', () => {
    const shade = ruleNamed(css, '@utility feature-shade')
    expect(shade.declarations).toEqual({ 'transition-property': 'opacity', 'transition-duration': 'var(--duration-short)', 'transition-timing-function': 'var(--ease-smooth)' })
    const mouse = childNamed(shade, '@media (hover: hover) and (pointer: fine)')
    expect(childNamed(mouse, '&:not([data-shown])').declarations).toEqual({ opacity: '0' })
  })

  it("it is moved by GalleryCarousel's own code, and round for ever", () => {
    const source = read('components/modules/content/FeatureGallery.tsx')
    expect(source).toContain('useDraggedStrip({ several: count > 1, reducedMotion, endless, pressEndsOutside: true })')
    expect(source).not.toMatch(/setPointerCapture|requestAnimationFrame/)
  })
})
