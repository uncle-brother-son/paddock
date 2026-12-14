import type { Metadata } from 'next'

import { StopRemindersPage } from '@/components/reminders/StopRemindersPage'
import { REMINDERS_STOP_COPY as COPY } from '@/lib/reminders/stop'

// Brief W92p (WQ261): a guest's "Don't send me reminders" page, `/reminders/stop#<link>` (docs/url-map.md), opened from
// the link at the foot of their booking reminder. As the waiver page's (app/waiver/page.tsx), the link is what follows
// `#`, which no browser sends to any server: the page is drawn in the browser (components/reminders/StopRemindersPage.tsx),
// which reads the link, takes it off the address and sends it to the Worker only in the press's body.
//
// Kept out of search, and it tells no other site where a visitor came from (`referrer`: no Referer header at all).

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function RemindersStopPage() {
  return <StopRemindersPage />
}
