// Brief W89f (W89a plan 6.2, the W89f row's ".ics module"): Add to calendar's file, made from the facts the Worker gives
// on each booking and event (`calendar`: uid, title, startsAt, endsAt; order-view.ts, guest-waiver.ts). One small module
// with no server code and no package: the emails attach it (W89f), and the pages make it in the browser (W90c).
//
// The times are written in UTC (`20261112T080000Z`), which every calendar shows in its own time zone: a session at
// 08:00 in London is 08:00 to anyone in the UK, summer or winter, as the Worker's moments carry London's offset. The
// UID is the booking's or event's own, so a second file updates the same entry. The location is the club's address.
//
// W94a (WQ257): the moved emails attach the file too, and a calendar takes a file for an entry it holds as the newer
// version only when its SEQUENCE is higher (RFC 5546 2.1.5): so each file carries the booking's revision, the times it
// has been moved (the Worker counts them: orders/order-view.ts, calendarFacts), 0 for one never moved and for an event.

/** What the Worker gives for one booking or event. */
export interface CalendarFacts {
  uid: string
  title: string
  startsAt: string
  endsAt: string | null
  /** W94a: its revision (SEQUENCE): the times it has been moved. */
  sequence: number
}

/** "20261112T080000Z": a moment in UTC as iCalendar writes it; null for something that is no moment. */
export function icsMoment(moment: string): string | null {
  const at = new Date(moment)
  if (Number.isNaN(at.getTime())) return null
  return at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/** Text as iCalendar wants it: backslash, semicolon, comma and line breaks escaped. */
export function icsText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

/** A content line folded at 75 octets, as iCalendar requires (a fold is CRLF and one space). */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line
  const parts: string[] = []
  let current = ''
  let size = 0
  for (const char of line) {
    const length = new TextEncoder().encode(char).length
    if (size + length > (parts.length === 0 ? 75 : 74)) {
      parts.push(current)
      current = ''
      size = 0
    }
    current += char
    size += length
  }
  parts.push(current)
  return parts.join('\r\n ')
}

/**
 * The .ics file for one booking or event, or null when its start is no moment. `stampedAt` is when the file was made
 * (DTSTAMP): given, so the same booking makes the same file each time it is asked for.
 */
export function icsFile(facts: CalendarFacts, place: { location: string; stampedAt: string }): string | null {
  return calendarText(facts, place, 'PUBLISH')
}

/**
 * W92p (item 3): the file a cancel email attaches: the booking's or event's own UID, so a calendar holding its entry
 * takes it off; METHOD:CANCEL and STATUS:CANCELLED (RFC 5546 3.2.5); SEQUENCE one higher than the booking's revision
 * (`facts.sequence`), as a calendar takes a cancel only when it is newer than the entry it holds. The times are the ones
 * cancelled. Null when its start is no moment.
 */
export function icsCancelFile(facts: CalendarFacts, place: { location: string; stampedAt: string }): string | null {
  return calendarText(facts, place, 'CANCEL')
}

function calendarText(facts: CalendarFacts, place: { location: string; stampedAt: string }, method: 'PUBLISH' | 'CANCEL'): string | null {
  const start = icsMoment(facts.startsAt)
  const stamp = icsMoment(place.stampedAt)
  if (!start || !stamp) return null
  const end = facts.endsAt ? icsMoment(facts.endsAt) : null
  // A count, as the spec has it; anything else (none can come through the Worker's contract) is the first revision.
  const revision = Number.isSafeInteger(facts.sequence) && facts.sequence > 0 ? facts.sequence : 0
  const sequence = method === 'CANCEL' ? revision + 1 : revision
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//The Paddock Wellness Club//Bookings//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${facts.uid}`,
    `DTSTAMP:${stamp}`,
    `SEQUENCE:${sequence}`,
    `DTSTART:${start}`,
    ...(end ? [`DTEND:${end}`] : []),
    `SUMMARY:${icsText(facts.title)}`,
    `LOCATION:${icsText(place.location)}`,
    ...(method === 'CANCEL' ? ['STATUS:CANCELLED'] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${lines.map(fold).join('\r\n')}\r\n`
}

/** The file's name: the title in plain letters, as "contrast-therapy.ics". */
export function icsFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${slug || 'booking'}.ics`
}
