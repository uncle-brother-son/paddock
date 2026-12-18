import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { checkHeaderSmallMedia, checkSectionLink, checkSlug } from '../../../studio/lib/checks'
import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'

// Brief W95 in the Studio: the new modules, the blog built from modules, Events Settings and Blog Settings, the two new
// places a link can go, and the menu (WQ267-WQ272; Wayne, 15 Dec: blog categories are documents).

const STUDIO = path.resolve(__dirname, '../../../studio')
const studioFile = (file: string) => readFileSync(path.join(STUDIO, file), 'utf8')

const NEW_MODULES = ['articleHeader', 'articleCopy', 'articleImage', 'articleImagePair', 'articleImageSplit', 'textMediaSmoothie', 'galleryScroll']

describe('the new modules', () => {
  it('each is registered, offered on a page, and has the section settings, a name and a preview as every module has', () => {
    const index = studioFile('schemaTypes/index.ts')
    const offered = studioFile('schemaTypes/fields/pageModules.ts')
    for (const name of NEW_MODULES) {
      const source = studioFile(`schemaTypes/objects/${name}.ts`)
      expect(index, name).toMatch(new RegExp(`\\n  ${name},\\n`))
      expect(offered, name).toContain(`defineArrayMember({ type: '${name}' })`)
      expect(source, name).toContain('fieldsets: [sectionFieldset],')
      expect(source, name).toMatch(/\.\.\.sectionFields\(/)
      expect(source, name).toMatch(/title: '[A-Z][^']+',\s+type: 'object',\s+icon: [A-Za-z]+Icon,/)
      expect(source, name).toMatch(/preview: \{\s+select: \{/)
      // WQ43: a picture or a video is always the one media block, whose picture needs its alt text (or Decorative).
      expect(source, name).not.toMatch(/type: '(image|file|picture)'/)
    }
  })

  it("a page and a blog post offer the same modules, from the one list", () => {
    for (const file of ['contentPage.ts', 'blogPost.ts']) expect(studioFile(`schemaTypes/${file}`), file).toContain('of: PAGE_MODULES,')
  })

  it("PageHeader's large image and small media are in the one module; the small one only with the large one, and neither is there on a new header", () => {
    const header = studioFile('schemaTypes/objects/pageHeader.ts')
    expect(header).toMatch(/name: 'largeMedia',[\s\S]*?type: 'media',/)
    expect(header).toMatch(/name: 'smallMedia',[\s\S]*?type: 'media',/)
    expect(header).toContain('initialValue: { largeMedia: undefined, smallMedia: undefined },')
    const picture = { kind: 'image', image: { asset: { _ref: 'image-a' } } }
    expect(checkHeaderSmallMedia(picture, picture)).toBe(true)
    expect(checkHeaderSmallMedia(undefined, undefined)).toBe(true)
    expect(checkHeaderSmallMedia(undefined, picture)).toBe(true)
    expect(checkHeaderSmallMedia(picture, undefined)).toContain('Large Image')
  })

  it("webhook safety: the Worker's Sanity webhook reads none of them, nor the blog, nor the two settings", () => {
    const readByWebhook = Object.keys(WEBHOOK_FIELDS)
    for (const name of [...NEW_MODULES, 'blogPost', 'blogCategory', 'blogSettings', 'eventsSettings']) expect(readByWebhook, name).not.toContain(name)
  })
})

describe('W95b (WQ273): a page has a colour', () => {
  const page = studioFile('schemaTypes/contentPage.ts')

  it('Page Colour is Light or Mud, Light at first, said in one line; a blog post has none', () => {
    const field = /defineField\(\{\s+name: 'pageColour',[\s\S]*?\n {4}\}\),/.exec(page)?.[0] ?? ''
    expect(field).toMatch(/title: 'Page Colour',\s+type: 'string',/)
    expect([...field.matchAll(/\{ title: '(\w+)', value: '(\w+)' \}/g)].map((match) => [match[1], match[2]])).toEqual([
      ['Light', 'light'],
      ['Mud', 'mud'],
    ])
    expect(field).toContain("initialValue: 'light',")
    const description = /description: (?:'([^']+)'|"([^"]+)"),/.exec(field)
    expect((description?.[1] ?? description?.[2] ?? '').length).toBeGreaterThan(0)
    expect((description?.[1] ?? description?.[2] ?? '').length).toBeLessThanOrEqual(90)
    expect(studioFile('schemaTypes/blogPost.ts')).not.toContain('pageColour')
  })
})

describe('the blog', () => {
  const post = studioFile('schemaTypes/blogPost.ts')

  it('a post keeps its title, date, excerpt, featured picture or video and SEO; its content is modules, starting with an Article Header', () => {
    const names = [...post.matchAll(/defineField\(\{ ?\s*name: '(\w+)'/g)].map((match) => match[1])
    expect(names).toEqual(['title', 'slug', 'category', 'publishedAt', 'excerpt', 'featuredImage', 'modules', 'seo'])
    expect(post).toContain("modules: [{ _type: 'articleHeader' }]")
    expect(post).not.toContain("name: 'content'")
    expect(post).toContain("defineField({ name: 'seo', title: 'SEO', type: 'seo' })")
  })

  it('its slug: unique, a shape the site can serve, and its old ones kept (a changed slug redirects)', () => {
    expect(post).toContain('isUnique: isSlugFree')
    expect(post).toMatch(/\n {4}previousSlugs,\n/)
    expect(post).toContain("rule.required().custom((slug) => checkSlug(slug?.current, 'post'))")
    expect(studioFile('actions/keepPreviousSlugs.ts')).toContain("const KEEPS_PREVIOUS_SLUGS = ['contentPage', 'infoPage', 'product', 'event', 'blogPost']")
    expect(checkSlug('More Than Hot', 'post')).toContain('Use lowercase letters and numbers')
    // A post has its own folder, so the site's words are free there.
    expect(checkSlug('shop', 'post')).toBe(true)
  })

  it('its category is a document of its own, as the shop\'s (a strong reference: one in use can\'t be deleted)', () => {
    expect(post).toMatch(/name: 'category',\s+title: 'Category',\s+type: 'reference',\s+to: \[\{ type: 'blogCategory' \}\],/)
    const category = studioFile('schemaTypes/blogCategory.ts')
    for (const field of ['title', 'slug', 'order']) expect(category, field).toContain(`name: '${field}'`)
    expect(category).toContain("rule.required().custom((slug) => checkSlug(slug?.current, 'category'))")
    expect(studioFile('schemaTypes/index.ts')).toMatch(/\n {2}blogCategory,\n/)
  })

  it("a button in a post can go to one of the post's own sections, as a page's can", () => {
    const modules = [{ _key: 'a', _type: 'textBlock', sectionId: 'more' }]
    expect(checkSectionLink({ destination: 'section', sectionId: 'more' }, 'blogPost', modules)).toBe(true)
    expect(checkSectionLink({ destination: 'section', sectionId: 'gone' }, 'blogPost', modules)).toContain('No section on this page')
  })
})

describe('the two lists', () => {
  it('Events Settings and Blog Settings each have a title, an intro and SEO (Events Settings keeps its terms summary)', () => {
    for (const file of ['eventsSettings.ts', 'blogSettings.ts']) {
      const source = studioFile(`schemaTypes/${file}`)
      expect(source, file).toMatch(/name: 'title',\s+title: 'Title',\s+type: 'string',/)
      expect(source, file).toContain("name: 'intro', title: 'Intro', type: 'text'")
      expect(source, file).toContain("defineField({ name: 'seo', title: 'SEO', type: 'seo' })")
    }
    expect(studioFile('schemaTypes/eventsSettings.ts')).toContain("name: 'termsSummary'")
    expect(studioFile('schemaTypes/index.ts')).toMatch(/\n {2}blogSettings,\n/)
  })

  it('a link can go to the events list or the blog', () => {
    const link = studioFile('schemaTypes/objects/linkTo.ts')
    expect(link).toContain("{ title: 'The events list', value: 'events' },")
    expect(link).toContain("{ title: 'The blog', value: 'blog' },")
  })

  it("the Studio's menu: Events holds the events and Events Settings, Blog the posts, the categories and Blog Settings; one of each settings", () => {
    const structure = studioFile('structure.ts')
    expect(structure).toContain("const SINGLETONS = ['siteSettings', 'navigation', 'shopSettings', 'eventsSettings', 'blogSettings']")
    const group = (title: string) => structure.split(`.title('${title}')`).slice(1).join('')
    expect(group('Events').indexOf("single(S, 'eventsSettings'")).toBeGreaterThan(0)
    expect(structure.split("single(S, 'eventsSettings'")).toHaveLength(2)
    expect(group('Blog').indexOf("S.documentTypeList('blogCategory')")).toBeGreaterThan(0)
    expect(group('Blog').indexOf("single(S, 'blogSettings'")).toBeGreaterThan(0)
  })
})

describe('W117 (WQ404): a half of an Article Image Split can be a blog post', () => {
  const split = studioFile('schemaTypes/objects/articleImageSplit.ts')

  it("Blog Post is a weak reference to a post, first in the half; the half's own four fields are hidden while one is chosen", () => {
    expect(split).toMatch(/name: 'post',\s+title: 'Blog Post',\s+type: 'reference',\s+to: \[\{ type: 'blogPost' \}\],\s+weak: true,/)
    const fields = [...split.matchAll(/defineField\(\{\s*name: '(\w+)'[^\n]*/g)].map((match) => [match[1], match[0].includes('hidden: postChosen')])
    expect(fields.slice(0, 5)).toEqual([['post', false], ['media', true], ['heading', true], ['text', true], ['button', true]])
  })
})
