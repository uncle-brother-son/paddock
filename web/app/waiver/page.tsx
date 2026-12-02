import type { Metadata } from 'next'
import { connection } from 'next/server'

import { InfoParts } from '@/components/info/InfoParts'
import { RichText } from '@/components/ui/RichText'
import { WaiverPage, type WaiverText } from '@/components/waiver/WaiverPage'
import { WAIVER_COPY as COPY } from '@/lib/confirmation/words'
import { readEventsSettings } from '@/lib/events/pages'
import { HEALTH_AND_SAFETY_SLUG } from '@/lib/info/health-and-safety'
import { waiverVersion } from '@/lib/info/view'
import { readSanity } from '@/lib/sanity/read'

import { readEventPicture, readEventWaiver, readSessionPicture } from './actions'

// W90c: a guest's waiver page, `/waiver#<link>` (docs/url-map.md; W89a plan 6.3): Sign, Signed and "Link no longer
// valid". The guest's link is what follows `#`, which no browser sends to any server, so nothing here knows whose page
// it is: the page itself is drawn in the browser (components/waiver/WaiverPage.tsx), which reads the link, takes it off
// the address and asks the Worker with it in a request's body. The server reads only what the link can't give: the
// waiver's own words and Events settings' terms (the first part of an event's own waiver).
//
// W90c2 (WQ156, WQ157): the waiver's words are the Health & Safety info page's parts, from the info page's own read
// (one source: the sub-heading, the Last updated date, the intro, the sections and the closing line), and the version
// a guest signs is that page's Last updated date, from the same answer as the words. A page with no date is no waiver:
// nothing can be signed against it (the Worker refuses it too), so the page is told there are no words.
//
// W90d3 (WQ180): the booking card's picture (an event's) is asked of the server the same way the event's own waiver
// is, once the page knows which event it is: by the event's Sanity id alone (app/waiver/actions.ts). W90d4 (WQ183):
// a session's too, by its session type's Sanity id alone.
//
// Kept out of search, and it tells no other site where a visitor came from (`referrer`: no Referer header at all on
// anything this page asks for or links to).

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

/** The waiver's words with their own Last updated date; null when Sanity has no such page, it has no date, or it can't be read just now. */
async function readWaiverText(): Promise<WaiverText | null> {
  try {
    const page = await readSanity('infoPage', HEALTH_AND_SAFETY_SLUG)
    const version = page ? waiverVersion(page) : null
    // Figma's Sign frame draws every section shut (989:5376), as every page does since WQ163.
    return page && version ? { title: page.title, version, text: <InfoParts page={page} outline="part" /> } : null
  } catch {
    return null
  }
}

export default async function GuestWaiverPage() {
  // Read at request time, never at build (outside the reads' own guards: a failed read is "no words", not this).
  await connection()
  const [safety, events] = await Promise.all([readWaiverText(), readEventsSettings().catch(() => null)])
  const eventTerms = events && events.termsSummary.length > 0 ? <RichText blocks={events.termsSummary} spacing="panel" /> : null
  return <WaiverPage safety={safety} eventTerms={eventTerms} readEventWaiver={readEventWaiver} readEventPicture={readEventPicture} readSessionPicture={readSessionPicture} />
}
