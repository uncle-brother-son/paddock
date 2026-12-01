import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import type { WaiverViewOutput } from '@/contracts/order-view'
import { WAIVER_COPY } from '@/lib/confirmation/words'

import { visitDay, waiverBooking, waiverParagraphs } from './view'

// W90c: what a guest's waiver page shows of its booking, from the Worker's waiver read alone.

const SESSION: WaiverViewOutput = {
  state: 'sign',
  guest: { firstName: 'Jim', name: 'Jim Test', email: 'jim@gmail.com' },
  bookedBy: 'Bob Test',
  booking: {
    kind: 'session',
    name: 'Contrast Therapy',
    sanityId: 'service-contrast-therapy',
    startsAt: '2026-11-12T08:00:00+00:00',
    endsAt: '2026-11-12T09:00:00+00:00',
    minutes: 60,
    type: 'public',
    calendar: { uid: 'booking-1@thepaddockwellness.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00' },
  },
  waivers: { healthAndSafety: { slug: 'health-and-safety', signed: null }, event: null },
}

const withBooking = (over: Partial<NonNullable<WaiverViewOutput['booking']>>, bookedBy: string | null = 'Bob Test'): WaiverViewOutput => ({ ...SESSION, bookedBy, booking: { ...SESSION.booking!, ...over } })

describe('the booking on a waiver page', () => {
  it('a session: its name, when it is the site’s one way (WQ69), and "60 min - Public - Booked by Bob Test"', () => {
    expect(waiverBooking(SESSION, WAIVER_COPY)).toEqual({
      title: 'Contrast Therapy',
      when: '08:00 - Thursday 12 November',
      note: '60 min - Public - Booked by Bob Test',
      calendar: SESSION.booking?.calendar,
    })
    expect(waiverBooking(withBooking({ type: 'private', minutes: 90 }), WAIVER_COPY)?.note).toBe('90 min - Private - Booked by Bob Test')
  })

  it('when it is, is London’s time whatever the browser’s: a summer session carries its own offset', () => {
    expect(waiverBooking(withBooking({ startsAt: '2026-07-01T07:30:00+01:00' }), WAIVER_COPY)?.when).toBe('07:30 - Wednesday 1 July')
  })

  it('an event has no length or kind: only what the read gives is written', () => {
    const event = withBooking({ kind: 'event', name: 'Aufguss', minutes: null, type: null, startsAt: '2026-12-27T16:00:00+00:00', endsAt: null })
    expect(waiverBooking(event, WAIVER_COPY)).toMatchObject({ title: 'Aufguss', when: '16:00 - Sunday 27 December', note: 'Booked by Bob Test' })
    expect(waiverBooking(withBooking({ minutes: null, type: null }, null), WAIVER_COPY)?.note).toBeNull()
  })

  it('with no date there is no when, no day to say and no calendar; with no booking, nothing', () => {
    const undated = withBooking({ startsAt: null, calendar: null })
    expect(waiverBooking(undated, WAIVER_COPY)).toMatchObject({ when: null, calendar: null })
    expect(visitDay(undated)).toBeNull()
    expect(waiverBooking({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }, WAIVER_COPY)).toBeNull()
  })

  it('"See you on Thursday 12 November.": the London day, with no year', () => {
    expect(visitDay(SESSION)).toBe('Thursday 12 November')
    // 23:30 on the 31st in UTC is already the 1st in London's summer.
    expect(visitDay(withBooking({ startsAt: '2026-05-31T23:30:00+00:00' }))).toBe('Monday 1 June')
  })
})

describe('an event’s extra waiver', () => {
  it('is a paragraph for each blank line between, as the Event page draws it; none is none', () => {
    expect(waiverParagraphs('  Aufguss is hot.\nTell the sauna master.\n\n  \nDo not take part if pregnant.  ')).toEqual(['Aufguss is hot.\nTell the sauna master.', 'Do not take part if pregnant.'])
    expect(waiverParagraphs(null)).toEqual([])
    expect(waiverParagraphs('   ')).toEqual([])
  })
})

describe('the waiver page’s files', () => {
  const web = path.resolve(__dirname, '../..')
  const source = (file: string): string => readFileSync(path.join(web, file), 'utf8')

  it('the page tells no other site where its visitor came from, and stays out of search', () => {
    const page = source('app/waiver/page.tsx')
    expect(page).toContain("referrer: 'no-referrer'")
    expect(page).toContain('robots: { index: false, follow: false }')
  })

  it('the link goes to the Worker’s two waiver routes and nowhere else: never to the server action, the router or an address', () => {
    const page = source('components/waiver/WaiverPage.tsx')
    // The server action is asked by the event's Sanity id alone.
    expect(page).toContain('readEventWaiver(event.sanityEventId)')
    expect(page.match(/readEventWaiver\(/g)).toHaveLength(1)
    // The router is only ever asked to read the page again: no address is built here.
    expect(page).not.toMatch(/router\.(push|replace|prefetch)/)
    expect(page).not.toMatch(/location\.(href|assign|replace)|window\.open|console\./)
    // The action itself takes the id and reads Sanity: it has no link to send anywhere.
    const action = source('app/waiver/actions.ts')
    expect(action).not.toMatch(/fetch\(|headers\(|cookies\(/)
    expect(action).toContain("readSanity('eventCards')")
  })

  it('no server code and no sums in the page’s own files', () => {
    for (const file of ['components/waiver/WaiverPage.tsx', 'components/modules/waiver/WaiverSummary.tsx', 'lib/waiver/view.ts']) {
      expect(source(file), file).not.toMatch(/@\/server\//)
      expect(source(file), file).not.toMatch(/parseFloat|toFixed|Number\(/)
    }
  })
})
