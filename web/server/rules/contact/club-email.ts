// Brief W102: the club's email address for the Contact page's messages: Site Settings > Contact > Email in Sanity, the same
// address the page shows. Read from Sanity's own published content as a message is sent, never taken from the page's word.
// Unreadable or empty, the answer is null: the message is saved all the same and its email goes to the club's reply-to
// address (EMAIL_REPLY_TO, email/compose.ts).
import 'server-only'
import { createClient } from '@sanity/client'
import { CONTACT_EMAIL } from '@/contracts'

export const CLUB_EMAIL_QUERY = `*[_type == "siteSettings"][0].email`

/** `fetchEmail` is the read itself: the real one by default; tests give their own. */
export async function readClubEmail(fetchEmail: (query: string) => Promise<unknown> = sanityFetch): Promise<string | null> {
  let answer: unknown
  try {
    answer = await fetchEmail(CLUB_EMAIL_QUERY)
  } catch {
    return null
  }
  const email = typeof answer === 'string' ? answer.trim() : ''
  return CONTACT_EMAIL.test(email) ? email : null
}

/** Sanity's published content, as lib/sanity/read.ts reads it, with a time limit of its own (someone is waiting on Send). */
async function sanityFetch(query: string): Promise<unknown> {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID
  const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET
  if (!projectId || !dataset) throw new Error('Sanity is not configured.')
  const client = createClient({ projectId, dataset, apiVersion: '2025-02-19', useCdn: true, perspective: 'published', timeout: 3_000, maxRetries: 0 })
  return client.fetch(query)
}
