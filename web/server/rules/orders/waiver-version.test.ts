import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetWaiverVersion, HEALTH_AND_SAFETY_SLUG, HEALTH_AND_SAFETY_VERSION_QUERY, readHealthAndSafetyVersion, WAIVER_VERSION_KEEP_MS } from './waiver-version'

// Brief W89c (WQ94; W89a plan L14), W90c2 (WQ157): the Health & Safety waiver's version is the info page's Last updated
// date (the date staff set, not when the document was last saved), read from Sanity's published content by the Worker
// and kept for a minute. Unreadable, or with no date, there is none, and the order that needs it is refused with nothing
// written (website-order.test.ts holds that; waivers/waiver-last-updated.test.ts holds it through the routes).

afterEach(() => {
  forgetWaiverVersion()
})

describe("the Health & Safety waiver's version (W89c, W90c2)", () => {
  it("is the page's Last updated date, asked by its slug, and kept for a minute", async () => {
    const asked: Array<[string, Record<string, string>]> = []
    let answer: unknown = '2026-12-01'
    const fetchVersion = async (query: string, params: Record<string, string>) => (asked.push([query, params]), answer)
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000)).toBe('2026-12-01')
    expect(asked).toEqual([[HEALTH_AND_SAFETY_VERSION_QUERY, { slug: HEALTH_AND_SAFETY_SLUG }]])
    answer = '2026-12-05'
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000 + WAIVER_VERSION_KEEP_MS - 1)).toBe('2026-12-01')
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000 + WAIVER_VERSION_KEEP_MS)).toBe('2026-12-05')
    expect(asked).toHaveLength(2)
  })

  it('no page, no date on it, an answer that is not a day, or Sanity not answering: none, and nothing kept', async () => {
    // A time is not a day: the document's own last save ("2026-11-27T10:15:02Z") is never a version (WQ157).
    for (const answer of [null, undefined, '', 'v1', 42, '2026-11-27T10:15:02Z', '2026-11-27T10:15:02.123Z', '1 December 2026', '2026-13-01', '2026-06-31', '2026-2-3', ' 2026-12-01']) {
      expect(await readHealthAndSafetyVersion(async () => answer, 5_000), String(answer)).toBeNull()
    }
    const failing = async (): Promise<unknown> => {
      throw new Error('Sanity is not answering')
    }
    expect(await readHealthAndSafetyVersion(failing, 5_000)).toBeNull()
    expect(await readHealthAndSafetyVersion(async () => '2028-02-29', 5_000)).toBe('2028-02-29')
  })

  it("asks for the page's date and never its last save; finds a renamed page by an old slug; reads Sanity's published content only", () => {
    expect(HEALTH_AND_SAFETY_VERSION_QUERY).toBe('*[_type == "infoPage" && (slug.current == $slug || $slug in previousSlugs)] | order(_updatedAt desc)[0].lastUpdated')
    // `_updatedAt` only picks which document when two hold the slug: what is read from it is the date.
    expect(HEALTH_AND_SAFETY_VERSION_QUERY.match(/_updatedAt/g)).toHaveLength(1)
    const source = readFileSync(path.join(__dirname, 'waiver-version.ts'), 'utf8')
    expect(source).toContain("perspective: 'published'")
    // The field's name is the Studio's (studio/schemaTypes/infoPage.ts) and the site's own read's (lib/sanity/queries.ts).
    const studio = readFileSync(path.join(__dirname, '../../../../studio/schemaTypes/infoPage.ts'), 'utf8')
    expect(studio).toMatch(/name: 'lastUpdated',\s+title: 'Last Updated',\s+type: 'date'/)
    const site = readFileSync(path.join(__dirname, '../../../lib/sanity/queries.ts'), 'utf8')
    expect(site).toContain('\n  subHeading, lastUpdated,\n')
  })
})
