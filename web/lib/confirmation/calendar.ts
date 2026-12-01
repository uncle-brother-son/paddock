import { icsFile, icsFileName, type CalendarFacts } from '@/lib/calendar/ics'
import { CHECKOUT_COPY } from '@/lib/checkout/words'

// W90c (W89a plan 6.2): Add to calendar on the confirmation and the waiver pages. The file is made in the browser by the
// one small module the emails attach it from (lib/calendar/ics.ts), from the facts the Worker gives on each booking and
// event, and handed to the visitor as a download: nothing is asked of any server, and no other site is told.

/** Where every session and event is: the club's address, as the checkout writes it. */
export const CLUB_ADDRESS = CHECKOUT_COPY.clubAddress

/** The club on a map, in a new tab. Its address only: nothing of the order, the visitor or the page they came from. */
export const CLUB_MAP = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(CLUB_ADDRESS)}`

/**
 * Hands the visitor one booking's or event's .ics file. False when there is none to make (its start is no moment).
 * `now`: when the file is made (its DTSTAMP).
 */
export function saveCalendarFile(facts: CalendarFacts, now: Date = new Date()): boolean {
  const file = icsFile(facts, { location: CLUB_ADDRESS, stampedAt: now.toISOString() })
  if (file === null) return false
  const address = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = address
  link.download = icsFileName(facts.title)
  // The file's own address is this page's memory: no request leaves the browser, and no Referer with it.
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  // Let go once the browser has taken it.
  window.setTimeout(() => URL.revokeObjectURL(address), 1_000)
  return true
}
