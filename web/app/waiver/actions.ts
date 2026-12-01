'use server'

import { readSanity } from '@/lib/sanity/read'

// W90c: an event's extra waiver, for a guest's waiver page (components/waiver/WaiverPage.tsx). The page learns which
// event it is only in the browser, from the Worker's read of the guest's link, so it asks here once it knows: by the
// event's Sanity id and nothing else. The link itself never comes here (it goes only to the Worker's two waiver
// routes, in a request's body). What is answered is what the Event page already shows anyone: the event's own waiver
// text, published in Sanity. Found with the site's existing reads (the events with an address, then the event at its
// slug): no query of its own.

/** A Sanity document id: letters, digits, dots, dashes and underscores, never longer than Sanity allows. */
const LOOKS_LIKE_AN_ID = /^[A-Za-z0-9._-]{1,100}$/

/** The event's extra waiver as its editor typed it; null when the event has none, isn't published, or can't be read. Never throws. */
export async function readEventWaiver(sanityEventId: string): Promise<{ extraWaiver: string | null }> {
  if (typeof sanityEventId !== 'string' || !LOOKS_LIKE_AN_ID.test(sanityEventId)) return { extraWaiver: null }
  try {
    const slug = (await readSanity('eventCards')).find((event) => event.id === sanityEventId)?.slug
    if (!slug) return { extraWaiver: null }
    const event = await readSanity('event', slug)
    return { extraWaiver: event?.id === sanityEventId ? event.extraWaiver?.trim() || null : null }
  } catch {
    return { extraWaiver: null }
  }
}
