'use server'

import { firstParagraph } from '@/lib/account/bookings'
import { readSanity } from '@/lib/sanity/read'

// W92a: an event's own words for its booking's page in the account (Figma "Event booking", 1061:7499: the event's words
// under its time). The page learns which event it is only in the browser, from the Worker's read of the customer's
// booking, so it asks here once it knows: by the event's Sanity id and nothing else (never the booking, never the
// login). What is answered is what the Event page already shows anyone: the first paragraph of the event's published
// description. Found with the site's existing reads (the events with an address, then the event at its slug), as the
// waiver page's `readEventWaiver` (app/waiver/actions.ts): no query of its own.

/** A Sanity document id: letters, digits, dots, dashes and underscores, never longer than Sanity allows. */
const LOOKS_LIKE_AN_ID = /^[A-Za-z0-9._-]{1,100}$/

/** The event's first paragraph; null when it has none, isn't published, or can't be read. Never throws. */
export async function readEventIntro(sanityEventId: string): Promise<{ intro: string | null }> {
  if (typeof sanityEventId !== 'string' || !LOOKS_LIKE_AN_ID.test(sanityEventId)) return { intro: null }
  try {
    const slug = (await readSanity('eventCards')).find((event) => event.id === sanityEventId)?.slug
    if (!slug) return { intro: null }
    const event = await readSanity('event', slug)
    return { intro: event?.id === sanityEventId ? firstParagraph(event.description) : null }
  } catch {
    return { intro: null }
  }
}
