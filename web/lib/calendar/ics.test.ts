import { describe, expect, it } from 'vitest'
import { icsFile, icsFileName, icsMoment, icsText, type CalendarFacts } from './ics'

// Brief W89f (W89a plan 6.2): Add to calendar's file, from the Worker's calendar facts. W94a (WQ257): its SEQUENCE (a
// moved booking's file updates the entry its first file made), and every kind of file held to the iCalendar spec as Apple
// Calendar reads it (RFC 5545, and RFC 5546's PUBLISH).

const facts: CalendarFacts = { uid: 'booking-7f1c@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 }
const place = { location: 'The Paddock, Old Town, Hebden Bridge, HX7 8SW', stampedAt: '2026-11-10T09:00:00.000Z' }

describe('the .ics file (plan 6.2)', () => {
  it('one event: its own UID, UTC times from London moments (summer and winter), the title and the address escaped, CRLF lines', () => {
    const file = icsFile(facts, place) as string
    expect(file.split('\r\n')).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//The Paddock Wellness Club//Bookings//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:booking-7f1c@thepaddockwellnessclub.co.uk',
      'DTSTAMP:20261110T090000Z',
      'SEQUENCE:0',
      'DTSTART:20261112T080000Z',
      'DTEND:20261112T090000Z',
      'SUMMARY:Contrast Therapy',
      'LOCATION:The Paddock\\, Old Town\\, Hebden Bridge\\, HX7 8SW',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ])
    // 18:00 in London in summer is 17:00 UTC.
    expect(icsMoment('2027-07-02T18:00:00+01:00')).toBe('20270702T170000Z')
  })

  it('an event with no end has no DTEND; no start, no file; long lines folded at 75 octets; text escaped', () => {
    expect(icsFile({ ...facts, endsAt: null }, place)).not.toContain('DTEND')
    expect(icsFile({ ...facts, startsAt: 'not a time' }, place)).toBeNull()
    const long = icsFile({ ...facts, title: 'A very long name for an event that goes on and on past seventy five octets for sure' }, place) as string
    expect(long.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75)).toBe(true)
    expect(long).toContain('\r\n ')
    expect(icsText('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne')
  })

  it("the file's name is the title in plain letters", () => {
    expect([icsFileName('Contrast Therapy'), icsFileName('Full Moon Sauna & Cold Plunge!'), icsFileName('???')]).toEqual(['contrast-therapy.ics', 'full-moon-sauna-cold-plunge.ics', 'booking.ics'])
  })

  it('W94a (WQ257): a booking moved twice: the same UID, so a calendar moves its entry; SEQUENCE 2; the new times; stamped when made', () => {
    const moved = icsFile({ ...facts, startsAt: '2026-11-14T18:00:00+00:00', endsAt: '2026-11-14T19:00:00+00:00', sequence: 2 }, { ...place, stampedAt: '2026-11-11T12:30:00.000Z' }) as string
    expect(moved.split('\r\n').filter((line) => /^(UID|DTSTAMP|SEQUENCE|DTSTART|DTEND):/.test(line))).toEqual([
      'UID:booking-7f1c@thepaddockwellnessclub.co.uk',
      'DTSTAMP:20261111T123000Z',
      'SEQUENCE:2',
      'DTSTART:20261114T180000Z',
      'DTEND:20261114T190000Z',
    ])
    // A sequence that is no count (none can come through the Worker's contract) is written as 0, never as words a calendar refuses.
    for (const sequence of [-1, 1.5, Number.NaN]) expect(icsFile({ ...facts, sequence }, place)).toContain('\r\nSEQUENCE:0\r\n')
  })
})

/**
 * What RFC 5545 asks of a file, and RFC 5546 of a PUBLISH, as a list of what is wrong with it (none for a good file):
 * CRLF lines of at most 75 octets, folded with one space and never inside a character; content lines of a name, any
 * parameters and a value; one VCALENDAR (VERSION 2.0, a PRODID, METHOD PUBLISH) holding one VEVENT with one UID, one
 * UTC DTSTAMP, one DTSTART, at most one DTEND (after the start, with no DURATION), a SEQUENCE that is a count and is
 * there whenever it isn't 0 (`sequence`: the one the file was made with), one SUMMARY and at most one LOCATION, their
 * text escaped. RFC 5546's table also lists an ORGANIZER for PUBLISH: the club's files have none (as Add to calendar's
 * never had), so a calendar keeps the entry as the customer's own rather than an invitation from the club. This checks
 * the spec only; no real calendar opens a file here (W94a: left for the live test).
 */
function problemsOf(file: string, sequence = 0): string[] {
  const problems: string[] = []
  if (!file.endsWith('\r\n')) problems.push('does not end with CRLF')
  if (/\r(?!\n)|(?<!\r)\n/.test(file)) problems.push('a line break that is not CRLF')
  const physical = file.replace(/\r\n$/, '').split(/\r\n/)
  for (const line of physical) {
    if (new TextEncoder().encode(line).length > 75) problems.push(`over 75 octets: ${line}`)
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(line)) problems.push(`a character cut by a fold: ${line}`)
    if (/[\u0000-\u0008\u000A-\u001F\u007F]/.test(line)) problems.push(`a control character: ${JSON.stringify(line)}`)
  }
  if (/^[ \t]/.test(physical[0] ?? '')) problems.push('begins with a folded line')
  // Unfolded (3.1): a CRLF and one space or tab join two lines.
  const lines = file.replace(/\r\n$/, '').replace(/\r\n[ \t]/g, '').split('\r\n')
  const CONTENT_LINE = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/
  const held: Record<'VCALENDAR' | 'VEVENT', Array<{ name: string; value: string }>> = { VCALENDAR: [], VEVENT: [] }
  const open: string[] = []
  let events = 0
  let calendars = 0
  for (const line of lines) {
    const match = CONTENT_LINE.exec(line)
    if (!match) {
      problems.push(`not a content line: ${line}`)
      continue
    }
    const name = (match[1] ?? '').toUpperCase()
    const value = match[3] ?? ''
    if (name === 'BEGIN') {
      const expected = ['VCALENDAR', 'VEVENT'][open.length]
      if (value !== expected) problems.push(`BEGIN:${value} where ${expected ?? 'nothing'} can begin`)
      if (value === 'VEVENT') events += 1
      if (value === 'VCALENDAR') calendars += 1
      open.push(value)
    } else if (name === 'END') {
      if (open.pop() !== value) problems.push(`END:${value} closes nothing begun`)
    } else {
      const inside = open.at(-1)
      if (inside === 'VCALENDAR' || inside === 'VEVENT') held[inside].push({ name, value })
      else problems.push(`outside the calendar: ${line}`)
    }
  }
  if (open.length > 0) problems.push(`never closed: ${open.join(', ')}`)
  if (calendars !== 1 || lines[0] !== 'BEGIN:VCALENDAR' || lines.at(-1) !== 'END:VCALENDAR') problems.push('not one VCALENDAR')
  if (events !== 1) problems.push(`${events} VEVENTs`)
  const one = (component: 'VCALENDAR' | 'VEVENT', name: string, needed: boolean): string | null => {
    const found = held[component].filter((property) => property.name === name)
    if (needed ? found.length !== 1 : found.length > 1) problems.push(`${component} has ${found.length} ${name}`)
    return found[0]?.value ?? null
  }
  if (one('VCALENDAR', 'VERSION', true) !== '2.0') problems.push('VERSION is not 2.0')
  if (!one('VCALENDAR', 'PRODID', true)) problems.push('no PRODID')
  const scale = one('VCALENDAR', 'CALSCALE', false)
  if (scale !== null && scale !== 'GREGORIAN') problems.push(`CALSCALE ${scale}`)
  if (one('VCALENDAR', 'METHOD', true) !== 'PUBLISH') problems.push('METHOD is not PUBLISH')
  const UTC = /^\d{8}T\d{6}Z$/
  if (!one('VEVENT', 'UID', true)) problems.push('no UID')
  const stamp = one('VEVENT', 'DTSTAMP', true)
  if (stamp !== null && !UTC.test(stamp)) problems.push(`DTSTAMP ${stamp} is not a UTC time`)
  const start = one('VEVENT', 'DTSTART', true)
  if (start !== null && !UTC.test(start)) problems.push(`DTSTART ${start} is not a UTC time`)
  const end = one('VEVENT', 'DTEND', false)
  if (end !== null && (!UTC.test(end) || end <= (start ?? ''))) problems.push(`DTEND ${end} is not a UTC time after DTSTART`)
  if (end !== null && held.VEVENT.some((property) => property.name === 'DURATION')) problems.push('DTEND and DURATION')
  const written = one('VEVENT', 'SEQUENCE', false)
  if (written !== null && !/^(0|[1-9]\d*)$/.test(written)) problems.push(`SEQUENCE ${written} is not a count`)
  // RFC 5546 3.2.1: there whenever it is more than 0 (with none, a calendar reads 0: RFC 5545 3.8.7.4).
  if (Number(written ?? '0') !== sequence) problems.push(`SEQUENCE ${written ?? 'none'} where the file is revision ${sequence}`)
  one('VEVENT', 'SUMMARY', true)
  one('VEVENT', 'LOCATION', false)
  for (const { name, value } of held.VEVENT.filter((property) => property.name === 'SUMMARY' || property.name === 'LOCATION')) {
    if (/(?<!\\)(?:\\\\)*[;,]/.test(value)) problems.push(`${name} has a ; or , not escaped: ${value}`)
    if (/\\(?![;,nN])/.test(value.replace(/\\\\/g, ''))) problems.push(`${name} has a \\ that escapes nothing: ${value}`)
  }
  return problems
}

describe('W94a (WQ257): every file to the spec, as Apple Calendar reads it', () => {
  const files: Record<string, CalendarFacts> = {
    'a booking': facts,
    // A real UID, the booking's own id: with its name, over 75 octets, so it is folded.
    'a booking with its real id': { ...facts, uid: 'booking-f48defdd-d12c-4eba-9846-0c0bc7372942@thepaddockwellnessclub.co.uk' },
    'a booking moved twice': { ...facts, startsAt: '2026-11-14T18:00:00+00:00', endsAt: '2026-11-14T19:00:00+00:00', sequence: 2 },
    'an event with no end': { ...facts, uid: 'event-52aa@thepaddockwellnessclub.co.uk', title: 'Aufguss Session with Henry', startsAt: '2026-12-27T16:00:00+00:00', endsAt: null },
    'a summer evening': { ...facts, startsAt: '2027-07-02T18:00:00+01:00', endsAt: '2027-07-02T19:30:00+01:00', sequence: 1 },
    'a name with commas, semicolons, a backslash, a line break and letters beyond ASCII': { ...facts, title: 'Aufguss – “Full Moon”, Sauna; Cold Plunge \\ Special\nEdition 🌕 é' },
    'a name long enough to fold three times, with two- and four-byte letters at the folds': { ...facts, title: `Sauna ${'é'.repeat(40)} ${'🌕'.repeat(30)} ${'ü'.repeat(41)}` },
  }

  it.each(Object.entries(files))('%s: no problem', (_name, made) => {
    const file = icsFile(made, place)
    expect(file).not.toBeNull()
    expect(problemsOf(file as string, made.sequence)).toEqual([])
  })

  it('the check itself finds what is wrong (so a pass means something)', () => {
    const good = icsFile(facts, place) as string
    const broken: Record<string, string> = {
      'LF lines': good.replaceAll('\r\n', '\n'),
      'a line too long': good.replace('SUMMARY:Contrast Therapy', `SUMMARY:${'x'.repeat(80)}`),
      'no UID': good.replace(/UID:[^\r]*\r\n/, ''),
      'two UIDs': good.replace('DTSTAMP:', 'UID:another@thepaddockwellnessclub.co.uk\r\nDTSTAMP:'),
      'no DTSTAMP': good.replace(/DTSTAMP:[^\r]*\r\n/, ''),
      'a local DTSTAMP': good.replace('DTSTAMP:20261110T090000Z', 'DTSTAMP:20261110T090000'),
      'the end before the start': good.replace('DTEND:20261112T090000Z', 'DTEND:20261112T070000Z'),
      'a sequence that is no count': good.replace('SEQUENCE:0', 'SEQUENCE:-1'),
      'a comma not escaped': good.replace('SUMMARY:Contrast Therapy', 'SUMMARY:Contrast, Therapy'),
      'a backslash escaping nothing': good.replace('SUMMARY:Contrast Therapy', 'SUMMARY:Contrast \\Therapy'),
      'not PUBLISH': good.replace('METHOD:PUBLISH', 'METHOD:REQUEST'),
      'no VERSION': good.replace('VERSION:2.0\r\n', ''),
      'a VEVENT not closed': good.replace('END:VEVENT\r\n', ''),
      'a fold inside a letter': good.replace('SUMMARY:Contrast Therapy', 'SUMMARY:Contrast \uD83C\r\n \uDF15'),
    }
    for (const [name, file] of Object.entries(broken)) expect(problemsOf(file), name).not.toEqual([])
    // A moved booking's file with no SEQUENCE, or the first one's, would be taken as no newer than the entry it should move.
    expect(problemsOf(good.replace('SEQUENCE:0\r\n', ''), 1)).not.toEqual([])
    expect(problemsOf(good, 1)).not.toEqual([])
  })
})
