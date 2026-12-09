import { describe, expect, it } from 'vitest'
import { icsFile, icsFileName, icsMoment, icsText } from './ics'

// Brief W89f (W89a plan 6.2): Add to calendar's file, from the Worker's calendar facts.

const facts = { uid: 'booking-7f1c@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00' }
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
})
