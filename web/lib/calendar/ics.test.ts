import { describe, expect, it } from 'vitest'
import { problemsOf } from '@/server/rules/testing/ics-problems'
import { icsCancelFile, icsFile, icsFileName, icsMoment, icsText, type CalendarFacts } from './ics'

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

  it('W92p (item 3): a cancel file: the same UID, METHOD:CANCEL, STATUS:CANCELLED, SEQUENCE one higher than the booking\'s revision; the times as they were', () => {
    const cancelled = icsCancelFile({ ...facts, sequence: 2 }, place) as string
    expect(cancelled.split('\r\n')).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//The Paddock Wellness Club//Bookings//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:CANCEL',
      'BEGIN:VEVENT',
      'UID:booking-7f1c@thepaddockwellnessclub.co.uk',
      'DTSTAMP:20261110T090000Z',
      'SEQUENCE:3',
      'DTSTART:20261112T080000Z',
      'DTEND:20261112T090000Z',
      'SUMMARY:Contrast Therapy',
      'LOCATION:The Paddock\\, Old Town\\, Hebden Bridge\\, HX7 8SW',
      'STATUS:CANCELLED',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ])
    // A booking never moved: its first file was SEQUENCE 0, so the cancel is 1. No start, no file.
    expect(icsCancelFile(facts, place)).toContain('\r\nSEQUENCE:1\r\n')
    expect(icsCancelFile({ ...facts, startsAt: 'not a time' }, place)).toBeNull()
    // The publish file is as it was: no STATUS.
    expect(icsFile(facts, place)).not.toContain('STATUS')
  })
})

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

  it.each(Object.entries(files))('W92p: %s, cancelled: no problem (CANCEL, STATUS:CANCELLED, SEQUENCE one higher)', (_name, made) => {
    const file = icsCancelFile(made, place)
    expect(file).not.toBeNull()
    expect(problemsOf(file as string, made.sequence + 1, 'CANCEL')).toEqual([])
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
    // W92p: a cancel with no STATUS, or one at the entry's own SEQUENCE, or a published file read as a cancel.
    const cancel = icsCancelFile(facts, place) as string
    expect(problemsOf(cancel, 1, 'CANCEL')).toEqual([])
    expect(problemsOf(cancel.replace('STATUS:CANCELLED\r\n', ''), 1, 'CANCEL')).not.toEqual([])
    expect(problemsOf(cancel, 0, 'CANCEL')).not.toEqual([])
    expect(problemsOf(good, 0, 'CANCEL')).not.toEqual([])
    expect(problemsOf(good.replace('END:VEVENT', 'STATUS:CONFIRMED\r\nEND:VEVENT'))).not.toEqual([])
  })
})
