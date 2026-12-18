import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, type PageModule } from '@/lib/sanity/schemas'

import { articleCopyContent, articleHeaderContent, articleImageContent, articleImagePairContent, articleImageSplitContent } from './article'
import { galleryColumns, galleryScrollContent, pageHeaderContent, textBlockContent, textMediaSmoothieContent } from './content'

// Brief W95 (WQ268-WQ272): the article modules, TextMediaSmoothie, GalleryScroll and PageHeader's large image. The page
// sample is Sanity's own answer, made by its query engine (briefs/W95-logs/tools/gen-page-samples.mjs, in the staff app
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

describe("PageHeader's large image (WQ269)", () => {
  it('a large image under the header, with the small media beside the intro: stacked, whatever Layout says', () => {
    const header = pageHeaderContent(byKey('ph1', 'pageHeader'))!
    expect(byKey('ph1', 'pageHeader').layout).toBe('split')
    expect(header.layout).toBe('stacked')
    // Figma: the large image 1011 by 674 (3 by 2) on a desktop and 390 by 488 (4 by 5) on a phone; the small 4 by 5.
    expect([shapeAsked(header.largeMedia?.picture.desktop.src), shapeAsked(header.largeMedia?.picture.mobile.src)]).toEqual([1.5, 0.8])
    expect([shapeAsked(header.smallMedia?.picture.desktop.src), shapeAsked(header.smallMedia?.picture.mobile.src)]).toEqual([0.8, 0.8])
    expect(header.smallMedia?.video).not.toBeNull()
  })

  it('a small media with no large image is not drawn: the header is as it always was', () => {
    const header = pageHeaderContent(byKey('ph2', 'pageHeader'))!
    expect(Object.keys(header)).not.toContain('largeMedia')
    expect(Object.keys(header)).not.toContain('smallMedia')
    expect(header.layout).toBe('split')
  })

  it('a large image alone, with no small media', () => {
    const header = pageHeaderContent(byKey('ph3', 'pageHeader'))!
    expect([header.largeMedia === null, header.smallMedia]).toEqual([false, null])
  })
})

describe('ArticleHeader', () => {
  const POST = { title: 'The post', category: 'Sauna', date: { day: '2026-10-25', line: '25 October 2026' } }

  it("on a content page: only what the editor gave it; its Date is the one way the site writes a day with its year", () => {
    expect(articleHeaderContent(byKey('ah1', 'articleHeader'), null)).toMatchObject({ title: 'More Than Hot & Cold', category: 'Wellness', date: { day: '2026-10-25', line: '25 October 2026' } })
    expect(articleHeaderContent(byKey('ah2', 'articleHeader'), null)).toBeNull()
  })

  it('on a blog post: what it was not given is the post\'s own', () => {
    expect(articleHeaderContent(byKey('ah2', 'articleHeader'), POST)).toMatchObject(POST)
    expect(articleHeaderContent(byKey('ah1', 'articleHeader'), POST)).toMatchObject({ title: 'More Than Hot & Cold', category: 'Wellness' })
  })
})

describe('ArticleCopy', () => {
  it('its texts in order, each with or without a heading, at the left or the centre; one with nothing in it is left out', () => {
    const copy = articleCopyContent(byKey('ac1', 'articleCopy'))!
    expect(copy.texts.map((text) => [text.heading, text.align, text.text.length])).toEqual([
      ['Stepping into the Woods', 'left', 1],
      [null, 'center', 1],
    ])
    expect(articleCopyContent(byKey('ac2', 'articleCopy'))).toBeNull()
  })
})

describe('the article pictures', () => {
  it('ArticleImage: 3 by 2 on every screen, flipped or not; nothing without a file', () => {
    const image = articleImageContent(byKey('ai1', 'articleImage'))!
    expect([shapeAsked(image.media.picture.desktop.src), shapeAsked(image.media.picture.mobile.src), image.flip]).toEqual([1.5, 1.5, true])
    expect(articleImageContent(byKey('ai2', 'articleImage'))).toBeNull()
  })

  it('ArticleImagePair: both 4 by 5; the small one can be left out, the large one can\'t', () => {
    const pair = articleImagePairContent(byKey('ap1', 'articleImagePair'))!
    expect([shapeAsked(pair.large.picture.desktop.src), shapeAsked(pair.small?.picture.desktop.src), pair.flip]).toEqual([0.8, 0.8, false])
    expect(articleImagePairContent(byKey('ap2', 'articleImagePair'))).toMatchObject({ small: null, flip: true })
    expect(articleImagePairContent(byKey('ap3', 'articleImagePair'))).toBeNull()
  })

  it('ArticleImageSplit: two sides, each with its message when it has words; a button to a page that is not published is hidden', () => {
    const split = articleImageSplitContent(byKey('as1', 'articleImageSplit'))!
    expect(split.padding).toBe(false)
    expect(split.sides.map((side) => side.message)).toEqual([
      { heading: 'Muck In', text: 'Get the behind the scenes of a modern working farm', button: { text: 'Read more', href: '/shop' } },
      { heading: 'Seasons Change', text: null, button: null },
    ])
    expect(articleImageSplitContent(byKey('as2', 'articleImageSplit'))).toMatchObject({ padding: true, sides: [{ message: null }, { message: null }] })
    // One side with no file yet: half a pair is not drawn.
    expect(articleImageSplitContent(byKey('as3', 'articleImageSplit'))).toBeNull()
  })
})

describe('ArticleImageSplit with blog posts chosen by hand (W117, WQ404)', () => {
  const split = (key: string) => articleImageSplitContent(byKey(key, 'articleImageSplit'))
  const WHISKING = { heading: 'More Than Hot & Cold', text: null, button: { text: 'Read more', href: '/blog/more-than-hot-and-cold' } }

  it('the old manual halves read as they did: no post in them (as3 has no right half at all)', () => {
    const posts = (key: string) => [byKey(key, 'articleImageSplit').left, byKey(key, 'articleImageSplit').right].map((side) => side && side.post)
    expect([posts('as1'), posts('as2'), posts('as3')]).toEqual([[null, null], [null, null], [null, null]])
    expect(byKey('as3', 'articleImageSplit').right).toBeNull()
  })

  it("a post on the left: its featured picture, 4 by 5, with its alt text, under its title and Read more; its half's own fields are not used; the right is manual", () => {
    const { sides, padding } = split('as4')!
    expect(padding).toBe(false)
    expect(sides.map((side) => side.message)).toEqual([WHISKING, { heading: 'Seasons Change', text: null, button: null }])
    const [left] = sides
    expect([left.media.picture.alt, left.media.video, shapeAsked(left.media.picture.desktop.src), shapeAsked(left.media.picture.mobile.src)]).toEqual(['Picture tall', null, 0.8, 0.8])
    expect(left.media.picture.desktop.src).toContain('/tall-900x1600.jpg')
  })

  it("a post on the right whose featured media is a video: its poster, which never plays, with the video's description for its alt text", () => {
    const { sides, padding } = split('as5')!
    expect(padding).toBe(true)
    expect(sides[0].message).toBeNull()
    const right = sides[1]!
    expect(right.message).toEqual({ heading: 'Muck In', text: null, button: { text: 'Read more', href: '/blog/muck-in' } })
    expect([right.media.video, right.media.picture.alt]).toEqual([null, 'Steam'])
    expect(right.media.picture.desktop.src).toContain('/hero-1600x900.jpg')
  })

  it('a post on each side', () => {
    expect(split('as6')?.sides.map((side) => side.message)).toEqual([
      { heading: 'No category', text: null, button: { text: 'Read more', href: '/blog/no-category' } },
      WHISKING,
    ])
  })

  it("a post that is only a draft, and one that was deleted: each half falls back to its own fields", () => {
    expect([byKey('as7', 'articleImageSplit').left?.post, byKey('as7', 'articleImageSplit').right?.post]).toEqual([null, null])
    expect(split('as7')?.sides.map((side) => [side.media.picture.alt, side.message])).toEqual([
      ['Picture tall', { heading: 'Own words', text: null, button: null }],
      ['Picture tall', null],
    ])
  })

  it('a missing post with nothing of its own leaves half a pair, which is not drawn (as an empty half is): never a broken card', () => {
    // A deleted post beside a post.
    expect(split('as8')).toBeNull()
    // A post with no address beside a manual half.
    expect(byKey('as9', 'articleImageSplit').right?.post).toBeNull()
    expect(split('as9')).toBeNull()
  })
})

describe('TextMediaSmoothie (WQ270)', () => {
  it('the name runs into the text with its full stop, typed or not', () => {
    const [typed, untyped] = [textMediaSmoothieContent(byKey('sm1', 'textMediaSmoothie'))!, textMediaSmoothieContent(byKey('sm2', 'textMediaSmoothie'))!]
    expect([typed.name, untyped.name]).toEqual(['High Brown Knoll.', 'Tom Tittiman.'])
    expect([typed.flip, untyped.flip]).toEqual([false, true])
    expect(typed.ingredients).toBe('Chocolate, Banana, Supernova, Peanut Butter')
    expect(untyped.ingredients).toBeNull()
    expect(textMediaSmoothieContent(byKey('sm3', 'textMediaSmoothie'))).toBeNull()
  })
})

describe('TextBlock', () => {
  it("its button is the secondary one unless Button Style says primary", () => {
    expect(textBlockContent(byKey('tb1', 'textBlock'))?.buttonStyle).toBe('primary')
    expect(textBlockContent(byKey('k1', 'textBlock'))?.buttonStyle).toBe('secondary')
  })
})

describe('GalleryScroll (WQ271)', () => {
  const gallery = () => galleryScrollContent(byKey('gs1', 'galleryScroll'))!

  it('each picture keeps its own note; a picture with no note has none; one with no file is left out with its note', () => {
    expect(gallery().items.map((item) => [item.picture.alt, item.note])).toEqual([
      ['Picture hero', 'Note for the hero'],
      ['Picture tall', 'Note for the tall'],
      ['Picture thumb', null],
      ['Steam', 'Note for the film'],
      ['Picture hero again', 'Note for the last'],
    ])
    expect(galleryScrollContent(byKey('gs2', 'galleryScroll'))).toBeNull()
  })

  it('a landscape picture is drawn 5 by 4 and any other 4 by 5 (a film by its poster)', () => {
    expect(gallery().items.map((item) => item.shape)).toEqual(['landscape', 'portrait', 'landscape', 'landscape', 'landscape'])
    expect(gallery().items.map((item) => shapeAsked(item.picture.desktop.src))).toEqual([1.25, 0.8, 1.25, 1.25, 1.25])
  })

  it('two columns from 768px: the first half, and the odd one, at the left; the rest at the right. Figma\'s seven are 4 and 3', () => {
    const columns = (count: number) => galleryColumns(Array.from({ length: count }, (_, index) => index + 1))
    expect(columns(7)).toEqual([[1, 2, 3, 4], [5, 6, 7]])
    expect(columns(6)).toEqual([[1, 2, 3], [4, 5, 6]])
    expect(columns(1)).toEqual([[1], []])
  })
})

describe('the page draws each of them', () => {
  const pageModules = read('components/modules/PageModules.tsx')

  // W98: and The Experience's three.
  it.each(['ArticleHeader', 'ArticleCopy', 'ArticleImage', 'ArticleImagePair', 'ArticleImageSplit', 'TextMediaSmoothie', 'GalleryScroll', 'Facilities', 'AddOnFeature', 'BackgroundScroll', 'FeatureGallery'])('%s', (name) => {
    expect(pageModules).toContain(`<${name} key={one.key} {...one.content}`)
  })

  it('nothing sticks for a visitor who asked for less motion: every sticky part of a module is `motion-safe`', () => {
    // W95b: and the older TextMediaSticky's words.
    for (const name of ['PageHeader', 'ArticleImagePair', 'TextMediaSmoothie', 'GalleryScroll', 'TextMediaSticky']) {
      const source = read(`components/modules/content/${name}.tsx`).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
      expect(source, name).toMatch(/md:motion-safe:sticky/)
      expect(source.replaceAll('md:motion-safe:sticky', ''), name).not.toMatch(/(?<![\w-])sticky\b/)
    }
  })
})
