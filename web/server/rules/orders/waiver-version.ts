// Brief W89c (W89a plan L14; WQ94): the version of the Health & Safety waiver a customer accepts at checkout, and (W89e)
// a guest signs by their link. The waiver is the Health & Safety info page itself (the checkout's safety tick opens it
// in a popup; a guest's waiver page draws it).
//
// W90c2 (WQ157, Wayne 1 Dec; replaces WQ94's "last-published date"): the version is the page's **Last updated date**,
// the date staff set on the page in the Studio (`lastUpdated`, a day: "2026-12-01"), read by the Worker from Sanity's
// own published content, never the page's word. It is not when the document was last saved (`_updatedAt`): a save that
// leaves the date alone is the same version, so nobody is asked to sign again for a corrected spelling; moving the date
// is a new version. A page with no date has no version: nothing can be signed or accepted against it.
//
// Read before T1 (T1 calls nothing outside the database), only when someone attends, and kept for a minute, as the site
// keeps its own reads. Unreadable, the order is refused with nothing written: a waiver is never recorded without the
// version accepted.
//
// The event's own waiver needs no read here: its version is the database's (events.extra_waiver_version, the Sanity
// text's fingerprint the webhook mirrors), which is what staff check it against.
import 'server-only'
import { createClient } from '@sanity/client'

/** The Health & Safety info page's address, after /info/ (sample answers, lib/sanity/sample-answers.json). */
export const HEALTH_AND_SAFETY_SLUG = 'health-and-safety'

/**
 * The page by its slug, or by one it had before (a renamed page keeps its old slugs, W72a). Published only. Its Last
 * updated date (W90c2): the field the site's own reads of the page give as the version it drew (lib/sanity/queries.ts).
 */
export const HEALTH_AND_SAFETY_VERSION_QUERY = `*[_type == "infoPage" && (slug.current == $slug || $slug in previousSlugs)] | order(_updatedAt desc)[0].lastUpdated`

/** How long a version read is kept (the site's own reads are kept for 60 seconds). */
export const WAIVER_VERSION_KEEP_MS = 60_000

/** The version now, or null when it can't be read (no page, no date on it, no settings, Sanity not answering). */
export type WaiverVersionReader = () => Promise<string | null>

let kept: { at: number; version: string } | null = null

/** Forgets the version kept (tests). */
export function forgetWaiverVersion(): void {
  kept = null
}

/** A Studio date field's value: a day, "2026-12-01". */
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Whether the words are a real day of the calendar as a date field saves one (never a time, never the 31st of June). */
function isDay(words: string): boolean {
  if (!DAY.test(words)) return false
  const date = new Date(`${words}T00:00:00Z`)
  // A day that isn't one is either no date at all (month 13) or rolls into the next month (31 June).
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === words
}

/**
 * The Health & Safety page's Last updated date, from Sanity's published content (through its CDN, as the site reads
 * it). `fetchVersion` is the read itself: the real one by default; tests give their own.
 */
export async function readHealthAndSafetyVersion(
  fetchVersion: (query: string, params: Record<string, string>) => Promise<unknown> = sanityFetch,
  now: number = Date.now()
): Promise<string | null> {
  if (kept && now - kept.at < WAIVER_VERSION_KEEP_MS) return kept.version
  let answer: unknown
  try {
    answer = await fetchVersion(HEALTH_AND_SAFETY_VERSION_QUERY, { slug: HEALTH_AND_SAFETY_SLUG })
  } catch {
    return null
  }
  if (typeof answer !== 'string' || !isDay(answer)) return null
  kept = { at: now, version: answer }
  return answer
}

/** Sanity's published content, as lib/sanity/read.ts reads it, with a time limit of its own. */
async function sanityFetch(query: string, params: Record<string, string>): Promise<unknown> {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID
  const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET
  if (!projectId || !dataset) throw new Error('Sanity is not configured.')
  const client = createClient({ projectId, dataset, apiVersion: '2025-02-19', useCdn: true, perspective: 'published', timeout: 5_000 })
  return client.fetch(query, params)
}
