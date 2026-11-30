import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetWaiverVersion, HEALTH_AND_SAFETY_SLUG, HEALTH_AND_SAFETY_VERSION_QUERY, readHealthAndSafetyVersion, WAIVER_VERSION_KEEP_MS } from './waiver-version'

// Brief W89c (WQ94; W89a plan L14): the Health & Safety waiver's version is the info page's last published time, read
// from Sanity's published content by the Worker and kept for a minute. Unreadable, there is none, and the order that
// needs it is refused with nothing written (website-order.test.ts holds that).

afterEach(() => {
  forgetWaiverVersion()
})

describe("the Health & Safety waiver's version (W89c)", () => {
  it("is the page's last published time, asked by its slug, and kept for a minute", async () => {
    const asked: Array<[string, Record<string, string>]> = []
    let answer: unknown = '2026-11-27T10:15:02Z'
    const fetchVersion = async (query: string, params: Record<string, string>) => (asked.push([query, params]), answer)
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000)).toBe('2026-11-27T10:15:02Z')
    expect(asked).toEqual([[HEALTH_AND_SAFETY_VERSION_QUERY, { slug: HEALTH_AND_SAFETY_SLUG }]])
    answer = '2026-11-28T09:00:00Z'
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000 + WAIVER_VERSION_KEEP_MS - 1)).toBe('2026-11-27T10:15:02Z')
    expect(await readHealthAndSafetyVersion(fetchVersion, 1_000 + WAIVER_VERSION_KEEP_MS)).toBe('2026-11-28T09:00:00Z')
    expect(asked).toHaveLength(2)
  })

  it('no page, an answer that is not a published time, or Sanity not answering: none, and nothing kept', async () => {
    for (const answer of [null, undefined, '', 'v1', 42, '2026-11-27']) {
      expect(await readHealthAndSafetyVersion(async () => answer, 5_000), String(answer)).toBeNull()
    }
    const failing = async (): Promise<unknown> => {
      throw new Error('Sanity is not answering')
    }
    expect(await readHealthAndSafetyVersion(failing, 5_000)).toBeNull()
    expect(await readHealthAndSafetyVersion(async () => '2026-11-29T08:00:00.123Z', 5_000)).toBe('2026-11-29T08:00:00.123Z')
  })

  it("finds a renamed page by an old slug, and reads Sanity's published content only", () => {
    expect(HEALTH_AND_SAFETY_VERSION_QUERY).toContain('_type == "infoPage"')
    expect(HEALTH_AND_SAFETY_VERSION_QUERY).toContain('$slug in previousSlugs')
    const source = readFileSync(path.join(__dirname, 'waiver-version.ts'), 'utf8')
    expect(source).toContain("perspective: 'published'")
  })
})
