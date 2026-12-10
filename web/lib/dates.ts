// W78a (WQ69): the one way the site writes when a booking or an event is, everywhere it says so (a card, the Event
// page, the booking panel's heading and summary, and later the bag, the checkout and the emails):
//
//   08:00 - Thursday 12 November
//
// 24-hour time, a space, a hyphen, a space, the day of the week, the day, the month. No year, and no "th". A day with
// no time is the same without its time ("Thursday 12 November"). A membership's dates keep their year: they are not
// written here.
//
// Always in UK time. The Worker gives a start as a real moment (ISO with the UK's own offset), so it is read here in
// Europe/London whatever the server's or the visitor's own time zone is. The names of the days and months are
// written here, not taken from the runtime's own lists, so the server and every browser write the same words.

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const

type LondonTime = { time: string; weekday: string; day: number; month: string; year: number }

/** The moment as a clock and a calendar in London show it; null for something that is no moment. */
export function inLondon(moment: string): LondonTime | null {
  const at = new Date(moment)
  if (Number.isNaN(at.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((one) => one.type === type)?.value ?? ''
  const [year, month, day] = [Number(part('year')), Number(part('month')), Number(part('day'))]
  const monthName = MONTHS[month - 1]
  // The day of the week of that London date: the date alone, so no time zone comes into it.
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
  if (!monthName || !weekday) return null
  return { time: `${part('hour')}:${part('minute')}`, weekday, day, month: monthName, year }
}

/** When a session or an event starts: "08:00 - Thursday 12 November". Empty for something that is no moment. */
export function whenLine(startsAt: string): string {
  const at = inLondon(startsAt)
  return at ? `${at.time} - ${at.weekday} ${at.day} ${at.month}` : ''
}

/**
 * W92f: a moment inside a sentence, as Figma's cancel popup and the detail cards' cut-off notes write it: "Cancel
 * Contrast Therapy at 08:00 on Thursday 12 November", "You can cancel until 08:00 on Wednesday 11 November". Empty for
 * something that is no moment.
 */
export function atLine(moment: string): string {
  const at = inLondon(moment)
  return at ? `${at.time} on ${at.weekday} ${at.day} ${at.month}` : ''
}

/**
 * W92m: a booking's new time as Figma's toast types it (1180:24451): "Booking moved to Thursday 12 November, 08:00". Empty
 * for something that is no moment.
 */
export function dayTimeLine(moment: string): string {
  const at = inLondon(moment)
  return at ? `${at.weekday} ${at.day} ${at.month}, ${at.time}` : ''
}

/** W87: the London day a moment falls on, as "2026-11-12" (the booking panel's days); null for something that is no moment. */
export function londonDay(moment: string): string | null {
  const at = inLondon(moment)
  if (!at) return null
  const month = MONTHS.findIndex((name) => name === at.month) + 1
  return `${at.year}-${String(month).padStart(2, '0')}-${String(at.day).padStart(2, '0')}`
}

/**
 * W87: a membership's or a pass's date, which keeps its year (WQ69): "12 December 2026", from a London day
 * ("2026-12-12", as the bag quote gives `renewsOn`). Empty for something that is no day.
 */
export function yearDayLine(day: string): string {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null
  if (!at || Number.isNaN(at.getTime())) return ''
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`
}

/** A London day ("2026-11-12") with no time, as the heading over a day's sessions: "Thursday 12 November". Empty for something that is no day. */
export function dayLine(day: string): string {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null
  if (!at || Number.isNaN(at.getTime())) return ''
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`
}

/** A London day as a date of its own, read as written (no time zone comes into it); null for something that is no day. */
const asDay = (day: string): Date | null => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null
  return at && !Number.isNaN(at.getTime()) ? at : null
}

/**
 * W92b: the day an order was placed, as Figma's Orders write it (Orders 1061:7629, Order detail 1061:7769): the day of
 * the week and the year, "Tuesday 10 November 2026". Empty for something that is no day.
 */
export function orderDayLine(day: string): string {
  const at = asDay(day)
  return at ? `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}` : ''
}

/** W92b: a booking's day inside a sentence, as Figma's Store credit writes it ("Booking cancelled (Contrast Therapy, 9 October)"). */
export function dayMonthLine(day: string): string {
  const at = asDay(day)
  return at ? `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}` : ''
}

/** W92b: a day in Store credit's history, as Figma types it there (1062:7815): "10/11/2026". */
export function slashedDayLine(day: string): string {
  const at = asDay(day)
  return at ? `${String(at.getUTCDate()).padStart(2, '0')}/${String(at.getUTCMonth() + 1).padStart(2, '0')}/${at.getUTCFullYear()}` : ''
}

/** W92c: a credit period's first or last day, as Figma's MembershipCard writes them (1104:19508): "12 Oct". */
export function shortDayMonthLine(day: string): string {
  const at = asDay(day)
  return at ? `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]?.slice(0, 3) ?? ''}` : ''
}
