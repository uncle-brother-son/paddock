// Brief W89c (W89a plan L14; WQ94, Wayne 27 Nov: "Version accepted = the info page last-published date (replaces the
// fixed v1)"): the version of the Health & Safety waiver a customer accepts at checkout. It is the Health & Safety info
// page itself (the checkout's safety tick opens it in a popup), so its version is when that page was last published:
// the published document's `_updatedAt`, read by the Worker from Sanity's own published content, never the page's
// word. Read before T1 (T1 calls nothing outside the database), only when someone attends, and kept for a minute, as the
// site keeps its own reads. Unreadable, the order is refused with nothing written: a waiver is never recorded without
// the version accepted.
//
// The event's own waiver needs no read here: its version is the database's (events.extra_waiver_version, the Sanity
// text's fingerprint the webhook mirrors), which is what staff check it against.
import 'server-only'
import { createClient } from '@sanity/client'

/** The Health & Safety info page's address, after /info/ (sample answers, lib/sanity/sample-answers.json). */
export const HEALTH_AND_SAFETY_SLUG = 'health-and-safety'

/** The page by its slug, or by one it had before (a renamed page keeps its old slugs, W72a). Published only. */
export const HEALTH_AND_SAFETY_VERSION_QUERY = `*[_type == "infoPage" && (slug.current == $slug || $slug in previousSlugs)] | order(_updatedAt desc)[0]._updatedAt`

/** How long a version read is kept (the site's own reads are kept for 60 seconds). */
export const WAIVER_VERSION_KEEP_MS = 60_000

/** The version now, or null when it can't be read (no page, no settings, Sanity not answering). */
export type WaiverVersionReader = () => Promise<string | null>

let kept: { at: number; version: string } | null = null

/** Forgets the version kept (tests). */
export function forgetWaiverVersion(): void {
  kept = null
}

/** A published `_updatedAt` as Sanity gives it ("2026-11-27T10:15:02Z"). */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/

/**
 * The Health & Safety page's last published time, from Sanity's published content (through its CDN, as the site reads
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
  if (typeof answer !== 'string' || !ISO_TIME.test(answer)) return null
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
