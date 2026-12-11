import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import type { WaiverViewOutput } from '@/contracts/order-view'
import { WAIVER_COPY } from '@/lib/confirmation/words'

import { accountOffer, confirmWords, logInOffer, pictureEventOf, pictureSessionOf, signVersions, visitDay, waiverBooking, waiverParagraphs, waiversAsked } from './view'

// W90c: what a guest's waiver page shows of its booking, from the Worker's waiver read alone. W90d3: and whether it
// offers an account (WQ179), and whose picture it asks the site for (WQ180).

const SESSION: WaiverViewOutput = {
  state: 'sign',
  guest: { firstName: 'Jim', name: 'Jim Test', email: 'jim@gmail.com', hasAccount: false },
  bookedBy: 'Bob Test',
  booking: {
    kind: 'session',
    name: 'Contrast Therapy',
    sanityId: 'service-contrast-therapy',
    startsAt: '2026-11-12T08:00:00+00:00',
    endsAt: '2026-11-12T09:00:00+00:00',
    minutes: 60,
    type: 'public',
    calendar: { uid: 'booking-1@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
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

describe('"Save your details / Create an account" on the signed page (W90d3, WQ179)', () => {
  const SIGNED: WaiverViewOutput = { ...SESSION, state: 'signed' }
  const guestIs = (over: Partial<NonNullable<WaiverViewOutput['guest']>>): WaiverViewOutput => ({ ...SIGNED, guest: { ...SIGNED.guest!, ...over } })

  it('is offered, with their email, to a guest who has one, has no account, and with nobody signed in', () => {
    expect(accountOffer(SIGNED, false)).toBe('jim@gmail.com')
  })

  it('is not offered when the Worker says the email already has an account', () => {
    expect(accountOffer(guestIs({ hasAccount: true }), false)).toBeNull()
  })

  it('is not offered with someone signed in on this browser, with no email, or with no guest at all', () => {
    expect(accountOffer(SIGNED, true)).toBeNull()
    expect(accountOffer(guestIs({ hasAccount: true }), true)).toBeNull()
    expect(accountOffer(guestIs({ email: null }), false)).toBeNull()
    expect(accountOffer(guestIs({ email: '' }), false)).toBeNull()
    expect(accountOffer({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }, false)).toBeNull()
  })
})

// --- W90d4 (the waiver page helper's block): WQ184's Log in line, and WQ178's event that asks only its own waiver.

describe('"Have an account? Log in to see your bookings." on the signed page (W90d4, WQ184)', () => {
  const SIGNED: WaiverViewOutput = { ...SESSION, state: 'signed' }
  const guestIs = (over: Partial<NonNullable<WaiverViewOutput['guest']>>): WaiverViewOutput => ({ ...SIGNED, guest: { ...SIGNED.guest!, ...over } })

  it('is offered, with their email, to a guest whose email already has an account, with nobody signed in', () => {
    expect(logInOffer(guestIs({ hasAccount: true }), false)).toBe('jim@gmail.com')
  })

  it('is not offered to a guest whose email has no account: they are offered Save your details', () => {
    expect(logInOffer(SIGNED, false)).toBeNull()
    expect(accountOffer(SIGNED, false)).toBe('jim@gmail.com')
  })

  it('is not offered with someone signed in on this browser, with no email, or with no guest at all', () => {
    expect(logInOffer(guestIs({ hasAccount: true }), true)).toBeNull()
    expect(logInOffer(guestIs({ hasAccount: true, email: null }), false)).toBeNull()
    expect(logInOffer(guestIs({ hasAccount: true, email: '' }), false)).toBeNull()
    expect(logInOffer({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }, false)).toBeNull()
  })

  it('a guest with an email is offered one of the two, never both; someone signed in neither', () => {
    for (const hasAccount of [true, false]) {
      const view = guestIs({ hasAccount })
      expect([accountOffer(view, false), logInOffer(view, false)].filter((offer) => offer !== null)).toEqual(['jim@gmail.com'])
      expect([accountOffer(view, true), logInOffer(view, true)]).toEqual([null, null])
    }
  })

  it('the words are Wayne’s, with Log in between them as the press', () => {
    expect(`${WAIVER_COPY.haveAnAccount}${WAIVER_COPY.logIn}${WAIVER_COPY.toSeeYourBookings}`).toBe('Have an account? Log in to see your bookings.')
  })
})

describe('what the page to sign asks, and what Sign sends (W90d4, WQ178)', () => {
  const EVENT = withBooking({ kind: 'event', name: 'Aufguss', sanityId: 'event-aufguss', minutes: null, type: null })
  const OWN = { sanityEventId: 'event-aufguss', version: '3f9a1c0b7d2e', signed: null }
  const both: WaiverViewOutput = { ...EVENT, waivers: { healthAndSafety: { slug: 'health-and-safety', signed: null }, event: OWN } }
  const eventOnly: WaiverViewOutput = { ...EVENT, waivers: { healthAndSafety: null, event: OWN } }
  const noLongerValid: WaiverViewOutput = { state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }

  it('a session asks the club’s waiver; an event with a waiver of its own, both; an event with its disclaimer switched off, only its own', () => {
    expect(waiversAsked(SESSION)).toEqual({ healthAndSafety: true, event: false })
    expect(waiversAsked(both)).toEqual({ healthAndSafety: true, event: true })
    expect(waiversAsked(eventOnly)).toEqual({ healthAndSafety: false, event: true })
    expect(waiversAsked(noLongerValid)).toEqual({ healthAndSafety: false, event: false })
  })

  it('Sign sends the Health & Safety version only when that waiver was shown: null for an event that asks only its own, whatever the server read', () => {
    expect(signVersions(SESSION, '2026-10-20')).toEqual({ version: '2026-10-20', eventVersion: null })
    expect(signVersions(both, '2026-10-20')).toEqual({ version: '2026-10-20', eventVersion: '3f9a1c0b7d2e' })
    expect(signVersions(eventOnly, '2026-10-20')).toEqual({ version: null, eventVersion: '3f9a1c0b7d2e' })
    expect(signVersions(eventOnly, null)).toEqual({ version: null, eventVersion: '3f9a1c0b7d2e' })
  })

  it('the one tick names what is asked; the event’s waiver alone never names the club’s', () => {
    expect(confirmWords(SESSION, WAIVER_COPY)).toBe('I confirm I have read and accept The Paddock waiver and Safety Terms.')
    expect(confirmWords(both, WAIVER_COPY)).toBe('I confirm I have read and accept The Paddock waiver and Safety Terms, and the Event Waiver.')
    expect(confirmWords(eventOnly, WAIVER_COPY)).toBe('I confirm I have read and accept the Event Waiver.')
    expect(WAIVER_COPY.confirmEventOnly).not.toMatch(/Paddock|Safety/)
  })
})

describe('the waiver page follows the read for what it asks and offers (W90d4)', () => {
  const page = readFileSync(path.join(path.resolve(__dirname, '../..'), 'components/waiver/WaiverPage.tsx'), 'utf8')

  it('what is shown, what the tick says and what Sign sends each go by the one read of what is asked (WQ178)', () => {
    expect(page).toContain('const asked = view ? waiversAsked(view) : { healthAndSafety: false, event: false }')
    // The "no words, nothing to sign" fault is for a place that is asked for the Health & Safety waiver.
    expect(page).toContain("if (!view || (view.state === 'sign' && (asked.healthAndSafety ? !safety : !asked.event))) {")
    expect(page).toContain('{asked.healthAndSafety && safety ? safety.text : null}')
    expect(page).toContain('{confirmWords(view, COPY)}')
    expect(page).toContain('const result = await sign({ link, ...signVersions(view, safety ? safety.version : null) })')
    // Sign is sent from one place, with no version of its own making.
    expect(page.match(/await sign\(/g)).toHaveLength(1)
    expect(page).not.toMatch(/version: safety/)
  })

  it('the Log in line is the read’s to offer (WQ184): the one rule, in the one place, opening sign-in with that email', () => {
    expect(page).toContain("const logIn = logInOffer(view, account.state.status === 'signed_in')")
    expect(page).toContain('{logIn ? <LogInLine email={logIn} /> : null}')
    expect(page.match(/<LogInLine /g)).toHaveLength(1)
    expect(page).toContain('<InlineLinkButton onClick={() => signIn({ email })}>{COPY.logIn}</InlineLinkButton>')
    expect(page.match(/signIn\(/g)).toHaveLength(1)
  })
})

describe('the booking card’s picture (W90d3, WQ180)', () => {
  it('an event: its picture is asked for by its Sanity id', () => {
    expect(pictureEventOf(withBooking({ kind: 'event', name: 'Aufguss', sanityId: 'event-aufguss', minutes: null, type: null }))).toBe('event-aufguss')
  })

  it("a session is not an event's to ask for, nor an event with no Sanity id, nor no booking", () => {
    expect(pictureEventOf(SESSION)).toBeNull()
    expect(pictureEventOf(withBooking({ kind: 'event', sanityId: null }))).toBeNull()
    expect(pictureEventOf(withBooking({ kind: 'event', sanityId: '' }))).toBeNull()
    expect(pictureEventOf({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null })).toBeNull()
  })

  it("W90d4 (WQ183): a session's is asked for by its session type's Sanity id; an event's, a type with none and no booking ask nothing here", () => {
    expect(pictureSessionOf(SESSION)).toBe('service-contrast-therapy')
    expect(pictureSessionOf(withBooking({ kind: 'event', sanityId: 'event-aufguss' }))).toBeNull()
    expect(pictureSessionOf(withBooking({ sanityId: null }))).toBeNull()
    expect(pictureSessionOf(withBooking({ sanityId: '' }))).toBeNull()
    expect(pictureSessionOf({ state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null })).toBeNull()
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
    // W90d3 (WQ180): the picture is asked for the same way: by the event's Sanity id alone, in one place, which the
    // read's own answer gives (never the link, which the page holds in `held`).
    expect(page).toContain('const pictureEvent = state.status === \'read\' ? pictureEventOf(state.view) : null')
    expect(page).toContain('readEventPicture(pictureEvent)')
    expect(page.match(/readEventPicture\(/g)).toHaveLength(1)
    expect(page).not.toMatch(/readEvent(Picture|Waiver)\([^)]*(link|held)/)
    expect(source('app/waiver/page.tsx')).toContain('readEventWaiver={readEventWaiver} readEventPicture={readEventPicture}')
    // W90d4 (WQ183): a session's picture the same way: by its session type's Sanity id alone, in one place.
    expect(page).toContain("const pictureSession = state.status === 'read' ? pictureSessionOf(state.view) : null")
    expect(page).toContain('readSessionPicture(pictureSession)')
    expect(page.match(/readSessionPicture\(/g)).toHaveLength(1)
    expect(page).not.toMatch(/readSessionPicture\([^)]*(link|held)/)
    expect(source('app/waiver/page.tsx')).toContain('readSessionPicture={readSessionPicture}')
    expect(action).toContain("readSanity('serviceTypePictures')")
  })

  it("W90d5 (the W90d4 review's S1): the checkout asks for an event's own waiver the same way, in one place, by the Sanity ids the quote names", () => {
    const checkout = source('components/checkout/Checkout.tsx')
    expect(checkout).toContain('const eventWaiverIds = checkout?.eventWaivers ?? NO_EVENT_WAIVERS')
    expect(checkout).toContain('void readEventWaiver(id)')
    expect(checkout.match(/readEventWaiver\(/g)).toHaveLength(1)
    expect(source('app/checkout/page.tsx')).toContain('readEventWaiver={readEventWaiver}')
  })

  it('the signed page offers an account only as the read decides (WQ179): the one rule, in the one place', () => {
    const page = source('components/waiver/WaiverPage.tsx')
    expect(page).toContain("const offer = accountOffer(view, account.state.status === 'signed_in')")
    expect(page).toContain('{offer ? <SaveYourDetails email={offer} body={COPY.saveYourDetailsBody(offer)} /> : null}')
    expect(page.match(/<SaveYourDetails/g)).toHaveLength(1)
  })

  it('no server code and no sums in the page’s own files', () => {
    for (const file of ['components/waiver/WaiverPage.tsx', 'components/modules/waiver/WaiverSummary.tsx', 'lib/waiver/view.ts']) {
      expect(source(file), file).not.toMatch(/@\/server\//)
      expect(source(file), file).not.toMatch(/parseFloat|toFixed|Number\(/)
    }
  })
})
