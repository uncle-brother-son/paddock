import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkLastUpdated } from '../../../studio/lib/checks'
import { isInfoPagePath } from '../routes/info'
import { INFO_MENU_QUERY } from '../sanity/queries'
import type { SectionText } from '../sanity/schemas'
import { HEALTH_AND_SAFETY_SLUG } from './health-and-safety'
import { hasWords, infoMenuEntries, isDay, lastUpdatedLine, numberedBlocks, numberedSections, waiverVersion } from './view'

// Brief W90c2 (WQ156 to WQ158): what an info page draws from Sanity's read of it, the waiver's version (the Health &
// Safety page's Last updated date), the side menu, and how the Studio, the site and the Worker hold together.

const web = path.resolve(__dirname, '../..')
const source = (file: string): string => readFileSync(path.join(web, file), 'utf8')

const block = (key: string, text: string, style: SectionText[number]['style'] = 'normal'): SectionText[number] => ({ _type: 'block', _key: key, style, listItem: null, level: null, children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }], markDefs: [] })

describe('"Last updated" and the waiver\'s version (WQ157)', () => {
  it('the line is Figma\'s: "Last updated: 20 October 2026", the day with no leading zero, whatever the clock\'s zone', () => {
    expect(lastUpdatedLine('2026-10-20')).toBe('Last updated: 20 October 2026')
    expect(lastUpdatedLine('2026-12-01')).toBe('Last updated: 1 December 2026')
    expect(lastUpdatedLine('2027-01-31')).toBe('Last updated: 31 January 2027')
  })

  it('no date, or words that are no day: no line, and no version, so nothing can be signed', () => {
    for (const words of [null, '', '2026-11-27T10:15:02Z', '20 October 2026', '2026-13-01', '2026-06-31', '2026-2-3', ' 2026-12-01']) {
      expect(lastUpdatedLine(words), String(words)).toBeNull()
      expect(waiverVersion({ lastUpdated: words }), String(words)).toBeNull()
      expect(isDay(words), String(words)).toBe(false)
    }
    expect(isDay(undefined)).toBe(false)
  })

  it("the version is the date itself, as Sanity gives it: what the Worker reads and compares", () => {
    expect(waiverVersion({ lastUpdated: '2026-10-20' })).toBe('2026-10-20')
    expect(waiverVersion({ lastUpdated: '2028-02-29' })).toBe('2028-02-29')
  })

  it("the site's test of a day is the Worker's own, and both read the page by the same slug and the same field", () => {
    const worker = readFileSync(path.join(web, 'server/rules/orders/waiver-version.ts'), 'utf8')
    expect(worker).toContain(`export const HEALTH_AND_SAFETY_SLUG = '${HEALTH_AND_SAFETY_SLUG}'`)
    expect(worker).toContain('[0].lastUpdated`')
    // The same two lines decide what a day is, on both sides.
    for (const line of ['const DAY = /^\\d{4}-\\d{2}-\\d{2}$/', "return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === words"]) {
      expect(worker, line).toContain(line)
      expect(source('lib/info/view.ts'), line).toContain(line)
    }
  })

  it("the waiver page and the checkout read the info page's own read, and the version is its date: never when it was saved", () => {
    const waiver = source('app/waiver/page.tsx')
    expect(waiver).toContain("readSanity('infoPage', HEALTH_AND_SAFETY_SLUG)")
    expect(waiver).toContain('const version = page ? waiverVersion(page) : null')
    // No date: no words handed to the page, so nothing to sign (components/waiver/WaiverPage.tsx shows its fault words).
    expect(waiver).toContain('return page && version ? {')
    expect(source('app/checkout/page.tsx')).toContain('findInfoPage(HEALTH_AND_SAFETY_SLUG)')
    for (const file of ['app/waiver/page.tsx', 'app/checkout/page.tsx', 'app/info/[slug]/page.tsx', 'components/waiver/WaiverPage.tsx', 'components/info/InfoParts.tsx', 'lib/info/view.ts', 'lib/sanity/read.ts']) {
      expect(source(file), file).not.toMatch(/_updatedAt|updatedAt/)
    }
    // The page's fault block is what a waiver with no words shows, with nothing to tick or sign. W90d4 (WQ178): the
    // Health & Safety words are needed only when the read asks for that waiver (an event can ask only its own).
    expect(source('components/waiver/WaiverPage.tsx')).toContain("if (!view || (view.state === 'sign' && (asked.healthAndSafety ? !safety : !asked.event))) {")
  })
})

describe('the sections and their numbers (WQ157)', () => {
  const sections = [
    { key: 'a', heading: 'Bookings & Payments', body: [block('a1', 'Making a Booking', 'h3'), block('a2', 'All standard sessions must be booked in advance.'), block('a3', 'Session Pricing', 'h3'), block('a4', 'Prices vary.')] },
    { key: 'b', heading: 'Age Restrictions', body: [block('b1', 'Over 18s only.')] },
    { key: 'c', heading: 'Liability', body: [block('c1', 'Before any sub-heading.'), block('c2', 'Our liability', 'h3')] },
  ]

  it('sections are numbered from 1 by their order, as Figma writes them: "1. Bookings & Payments"', () => {
    expect(numberedSections(sections).map((section) => [section.key, section.number, section.label])).toEqual([
      ['a', 1, '1. Bookings & Payments'],
      ['b', 2, '2. Age Restrictions'],
      ['c', 3, '3. Liability'],
    ])
    // Nine and ten: no leading zero.
    const many = Array.from({ length: 10 }, (_, index) => ({ key: `k${index}`, heading: 'Heading', body: [] }))
    expect(numberedSections(many).map((section) => section.label).slice(8)).toEqual(['9. Heading', '10. Heading'])
    expect(numberedSections([])).toEqual([])
  })

  it('a sub-heading is numbered from its order inside its section: "1.1", "1.2", then "3.1"; a paragraph has no number', () => {
    const numbered = numberedSections(sections)
    expect(numbered[0]?.blocks.map((one) => one.number)).toEqual(['1.1', null, '1.2', null])
    expect(numbered[1]?.blocks.map((one) => one.number)).toEqual([null])
    expect(numbered[2]?.blocks.map((one) => one.number)).toEqual([null, '3.1'])
    // The words themselves are as typed: the number is beside them, never in them.
    expect(numbered[0]?.blocks[0]?.children[0]?.text).toBe('Making a Booking')
  })

  it('W90c10 (WQ173): a sub-heading with no number has none and is not counted: 5.1, none, 5.2', () => {
    const mixed = [
      block('m1', 'Sauna Sessions', 'h3'),
      block('m2', 'Allow time to cool down.'),
      block('m3', 'Swimwear', 'h4'),
      block('m4', 'Swimwear must be worn.'),
      block('m5', 'Towels', 'h4'),
      block('m6', 'Bring your own.'),
      block('m7', 'Leaving the Sauna', 'h3'),
    ]
    expect(numberedBlocks(mixed, 5).map((one) => [one.style, one.number])).toEqual([
      ['h3', '5.1'],
      ['normal', null],
      ['h4', null],
      ['normal', null],
      ['h4', null],
      ['normal', null],
      ['h3', '5.2'],
    ])
    // One before any numbered sub-heading changes nothing either; with no section, nothing is numbered.
    expect(numberedBlocks([block('n1', 'Swimwear', 'h4'), block('n2', 'Making a Booking', 'h3')], 1).map((one) => one.number)).toEqual([null, '1.1'])
    expect(numberedBlocks(mixed, null).map((one) => one.number)).toEqual(Array(7).fill(null))
    // Its words are as typed.
    expect(numberedBlocks(mixed, 5)[2]?.children[0]?.text).toBe('Swimwear')
  })

  it('text that is in no section has headings with no number (Lost & Found)', () => {
    expect(numberedBlocks(sections[0]!.body, null).map((one) => [one.style, one.number])).toEqual([
      ['h3', null],
      ['normal', null],
      ['h3', null],
      ['normal', null],
    ])
  })

  it('nobody types a number: the Studio says so, and the site adds its own in one place', () => {
    const studio = readFileSync(path.join(web, '../studio/schemaTypes/objects/infoSection.ts'), 'utf8')
    expect(studio).toContain('Without its number: the site numbers the sections in their order')
    expect(studio).toContain('A Sub-heading is numbered by the site too (1.1, 1.2): leave its number out')
    // The card's words are the label made here; a sub-heading's number is written before its words.
    expect(source('components/info/InfoParts.tsx')).toContain('label={section.label}')
    expect(source('components/info/SectionText.tsx')).toContain('{group.heading.number ? `${group.heading.number} ` : null}')
  })

  it('an editor\'s empty paragraph is no words', () => {
    expect(hasWords([])).toBe(false)
    expect(hasWords([block('e', '   ')])).toBe(false)
    expect(hasWords([block('e', ''), block('f', 'Words')])).toBe(true)
  })
})

describe('the side menu (WQ158)', () => {
  const menu = [
    { title: 'Terms & Conditions', slug: 'terms-and-conditions' },
    { title: 'Privacy Policy', slug: 'privacy-policy' },
    { title: 'Health & Safety', slug: 'health-and-safety' },
  ]

  it("lists every info page in the Studio's order, each at /info/<slug>, and marks the one being read", () => {
    expect(infoMenuEntries(menu, 'health-and-safety')).toEqual([
      { title: 'Terms & Conditions', slug: 'terms-and-conditions', href: '/info/terms-and-conditions', current: false },
      { title: 'Privacy Policy', slug: 'privacy-policy', href: '/info/privacy-policy', current: false },
      { title: 'Health & Safety', slug: 'health-and-safety', href: '/info/health-and-safety', current: true },
    ])
    // A page that is in no menu (not published a moment ago): nothing is marked.
    expect(infoMenuEntries(menu, 'manage-cookies').filter((entry) => entry.current)).toEqual([])
  })

  it("the order is the Studio's Order in the Left Menu, lowest first, then the title", () => {
    expect(INFO_MENU_QUERY).toContain('| order(menuOrder asc, title asc){title, "slug": slug.current}')
    expect(source('app/info/[slug]/page.tsx')).toContain('menu={infoMenuEntries(menu, page.slug)}')
  })

  it('the footer under an info page is Fjord, as the frames are; nowhere else', () => {
    expect(['/info/health-and-safety', '/info/terms-and-conditions'].map(isInfoPagePath)).toEqual([true, true])
    expect(['/info', '/info/a/b', '/', '/shop', '/waiver', '/checkout', null, undefined].map(isInfoPagePath)).toEqual([false, false, false, false, false, false, false, false])
    expect(source('components/frame/FooterForPage.tsx')).toContain("isInfoPagePath(pathname) ? 'fjord' : 'global'")
    expect(source('components/info/InfoPageView.tsx')).toContain('data-theme="fjord"')
  })
})

describe('the Studio (WQ157)', () => {
  const studio = (file: string): string => readFileSync(path.join(web, '../studio', file), 'utf8')

  it('the Health & Safety page must have its date; any other page may leave it empty', () => {
    expect(checkLastUpdated('2026-10-20', HEALTH_AND_SAFETY_SLUG)).toBe(true)
    expect(checkLastUpdated(undefined, 'terms-and-conditions')).toBe(true)
    expect(checkLastUpdated(undefined, undefined)).toBe(true)
    expect(checkLastUpdated(undefined, HEALTH_AND_SAFETY_SLUG)).toContain('Set the date')
    expect(checkLastUpdated('', HEALTH_AND_SAFETY_SLUG)).toContain('with no date nobody can sign it or book online')
  })

  it('an info page has each part Figma draws, none of them required, and keeps its older text', () => {
    const page = studio('schemaTypes/infoPage.ts')
    const fields = [...page.matchAll(/^\s{6}name: '([A-Za-z]+)',$/gm)].map((match) => match[1])
    // W116 (WQ373): and one button, under the intro.
    expect(fields).toEqual(['title', 'slug', 'subHeading', 'lastUpdated', 'intro', 'button', 'body', 'sections', 'closing', 'menuOrder'])
    expect(page).toMatch(/name: 'button',\s+title: 'Button',\s+type: 'moduleButton',/)
    // Required: the title, the slug and the menu's order, as before. The old text no longer is.
    expect(page.match(/rule\.required\(\)/g)).toHaveLength(3)
    expect(page).toMatch(/name: 'lastUpdated',\s+title: 'Last Updated',\s+type: 'date',/)
    expect(page).toContain("validation: (rule) => rule.custom((date, context) => checkLastUpdated(date, (context.document?.slug as { current?: string } | undefined)?.current)),")
    expect(page).toContain("of: [defineArrayMember({ type: 'infoSection' })],")
    expect(page).toMatch(/name: 'body',\s+title: 'Text',\s+type: 'infoSectionText',/)
  })

  it("a section's text is the one rich text and a sub-heading, and both types are in the Studio's list", () => {
    const section = studio('schemaTypes/objects/infoSection.ts')
    expect(section).toContain("{ title: 'Paragraph', value: 'normal' },")
    expect(section).toContain("{ title: 'Sub-heading', value: 'h3' },")
    // W90c10 (WQ173): and the one with no number.
    expect(section).toContain("{ title: 'Sub-heading (no number)', value: 'h4' },")
    expect(section).toContain('A Sub-heading (no number) looks the same but has none, and is not counted')
    expect(section).toContain("lists: [{ title: 'Bullets', value: 'bullet' }],")
    expect(studio('schemaTypes/index.ts')).toMatch(/\n {2}infoSectionText,\n {2}infoSection,\n/)
    // The site reads those two styles, and any other as a paragraph; both start a group under a heading.
    expect(source('lib/sanity/queries.ts')).toContain(`richTextBlock('select(style in ["h3", "h4"] => style, "normal")')`)
    expect(source('components/info/SectionText.tsx')).toContain("if (block.style === 'h3' || block.style === 'h4') {")
  })
})
