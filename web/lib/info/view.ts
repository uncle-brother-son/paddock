import { yearDayLine } from '@/lib/dates'
import { infoAddress } from '@/lib/routes/info'
import type { InfoMenu, InfoPage, RichText, SectionText } from '@/lib/sanity/schemas'

// W90c2 (WQ156 to WQ158): what an info page draws, from Sanity's read of it alone (lib/sanity/queries.ts:
// INFO_PAGE_QUERY): the "Last updated" line, the sections with the numbers their order gives them, and the side menu.
// The same parts are a guest's waiver page's and the checkout popup's (the Health & Safety page is the waiver).

/** A Studio date field's value: a day, "2026-10-20". */
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Whether the words are a real day of the calendar (the Worker's own test: server/rules/orders/waiver-version.ts). */
export function isDay(words: string | null | undefined): words is string {
  if (!words || !DAY.test(words)) return false
  const date = new Date(`${words}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === words
}

/**
 * "Last updated: 20 October 2026" (Figma's words; the date as the site writes one that keeps its year, lib/dates.ts),
 * or none for a page with no date (or one that is no day).
 */
export function lastUpdatedLine(lastUpdated: string | null): string | null {
  return isDay(lastUpdated) ? `Last updated: ${yearDayLine(lastUpdated)}` : null
}

/**
 * The version of the waiver the Health & Safety page is (WQ157): its Last updated date, as the Worker reads it. None:
 * the page has no date, so there is nothing a signature could be recorded against, and nothing can be signed.
 */
export function waiverVersion(page: Pick<InfoPage, 'lastUpdated'>): string | null {
  return isDay(page.lastUpdated) ? page.lastUpdated : null
}

/** A block of a section's text; a sub-heading carries its number ("1.2"), or none outside a numbered section. */
export type SectionBlock = SectionText[number] & { number: string | null }

/** A section as the page draws it: "1. Health & Medical Conditions" and its text. */
export type NumberedSection = { key: string; number: number; label: string; blocks: SectionBlock[] }

/**
 * A section's text with each sub-heading numbered from its order in the section (`within` 1: "1.1", "1.2"); null: no
 * numbers. W90c10 (WQ173): a sub-heading with no number (`h4`) has none and is not counted (1.1, none, 1.2).
 */
export function numberedBlocks(blocks: SectionText, within: number | null): SectionBlock[] {
  let count = 0
  return blocks.map((block) => {
    if (block.style !== 'h3') return { ...block, number: null }
    count += 1
    return { ...block, number: within === null ? null : `${within}.${count}` }
  })
}

/** The sections in order, numbered from 1 by their place (WQ157: nobody types a number). */
export function numberedSections(sections: InfoPage['sections']): NumberedSection[] {
  return sections.map((section, index) => ({
    key: section.key,
    number: index + 1,
    label: `${index + 1}. ${section.heading}`,
    blocks: numberedBlocks(section.body, index + 1),
  }))
}

/** Whether rich text has any words at all (an empty paragraph the editor left behind is none). */
export function hasWords(blocks: RichText | SectionText): boolean {
  return blocks.some((block) => block.children.some((span) => span.text.trim().length > 0))
}

/**
 * W90c6 (WQ168): whether an info page has any words under its title: a sub-heading, an intro, its plain text, a
 * section (its heading or its text) or closing text. A Last updated date alone is none.
 */
export function infoPageHasWords(page: Pick<InfoPage, 'subHeading' | 'intro' | 'body' | 'sections' | 'closing'>): boolean {
  if (page.subHeading?.trim() || hasWords(page.intro) || hasWords(page.body) || hasWords(page.closing)) return true
  return page.sections.some((section) => section.heading.trim().length > 0 || hasWords(section.body))
}

/** One entry of the side menu. */
export type InfoMenuEntry = { title: string; slug: string; href: string; current: boolean }

/**
 * The side menu (WQ158): every info page, in the Studio's order (each page's "Order in the Left Menu", then its
 * title), the page being read marked as the current one.
 */
export function infoMenuEntries(menu: InfoMenu, currentSlug: string): InfoMenuEntry[] {
  return menu.map((page) => ({ title: page.title, slug: page.slug, href: infoAddress(page.slug), current: page.slug === currentSlug }))
}
