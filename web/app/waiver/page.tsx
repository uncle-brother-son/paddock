import type { Metadata } from 'next'
import { connection } from 'next/server'

import { RichText } from '@/components/ui/RichText'
import { WaiverPage, type WaiverText } from '@/components/waiver/WaiverPage'
import { WAIVER_COPY as COPY } from '@/lib/confirmation/words'
import { readEventsSettings } from '@/lib/events/pages'
import { readSanity } from '@/lib/sanity/read'

import { readEventWaiver } from './actions'

// W90c: a guest's waiver page, `/waiver#<link>` (docs/url-map.md; W89a plan 6.3): Sign, Signed and "Link no longer
// valid". The guest's link is what follows `#`, which no browser sends to any server, so nothing here knows whose page
// it is: the page itself is drawn in the browser (components/waiver/WaiverPage.tsx), which reads the link, takes it off
// the address and asks the Worker with it in a request's body. The server reads only what the link can't give: the
// waiver's own words (WQ94: the Health & Safety info page) with the time they were last published, which is the
// version a guest signs (W89f), and Events settings' terms (the first part of an event's own waiver).
//
// Kept out of search, and it tells no other site where a visitor came from (`referrer`: no Referer header at all on
// anything this page asks for or links to).

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

/** The Health & Safety info page's address after /info/ (the Worker reads its version by the same slug: server/rules/orders/waiver-version.ts). */
const HEALTH_AND_SAFETY = 'health-and-safety'

/** The waiver's words with their own last published time; null when Sanity has no such page, or can't be read just now. */
async function readWaiverText(): Promise<WaiverText | null> {
  try {
    const page = await readSanity('waiverPage', HEALTH_AND_SAFETY)
    return page ? { title: page.title, version: page.updatedAt, text: <RichText blocks={page.body} /> } : null
  } catch {
    return null
  }
}

export default async function GuestWaiverPage() {
  // Read at request time, never at build (outside the reads' own guards: a failed read is "no words", not this).
  await connection()
  const [safety, events] = await Promise.all([readWaiverText(), readEventsSettings().catch(() => null)])
  const eventTerms = events && events.termsSummary.length > 0 ? <RichText blocks={events.termsSummary} spacing="panel" /> : null
  return <WaiverPage safety={safety} eventTerms={eventTerms} readEventWaiver={readEventWaiver} />
}
