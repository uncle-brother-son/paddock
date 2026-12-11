import { SAMPLE_PICTURES } from '@/components/checkout/sample-confirmation'
import { InfoParts } from '@/components/info/InfoParts'
import { HEALTH_AND_SAFETY, paragraph } from '@/components/info/sample-info'
import { RichText } from '@/components/ui/RichText'
import type { WaiverViewOutput } from '@/contracts/order-view'
import type { CardPicture } from '@/lib/shop/cards'

import type { WaiverText } from './WaiverPage'

// W90c: what the waiver page's stories are drawn from: the Worker's waiver read as it answers each state (contracts/
// order-view.ts), with Figma's own names and times (Guest waiver "Sign" 989:5376: Jim, booked in by Bob Test, Contrast
// Therapy at 08:00 on Thursday 12 November). W90c2 (WQ156): the waiver's words are the Health & Safety info page's own
// parts (components/info/sample-info.ts), drawn as the server draws them for this page: every section shut.

/** The waiver's words as the server hands them to the page, with the page's Last updated date (WQ157: the version signed). */
export const SAMPLE_WAIVER_TEXT: WaiverText = { title: HEALTH_AND_SAFETY.title, version: '2026-10-20', text: <InfoParts page={HEALTH_AND_SAFETY} outline="part" /> }

/** The same page with its waiver changed and its date moved: what the server hands over after a refresh. */
export const SAMPLE_WAIVER_TEXT_UPDATED: WaiverText = {
  title: HEALTH_AND_SAFETY.title,
  version: '2026-12-01',
  text: (
    <InfoParts
      page={{ ...HEALTH_AND_SAFETY, lastUpdated: '2026-12-01', closing: [...HEALTH_AND_SAFETY.closing, paragraph('e', 'Children under 18 may not use the sauna or the plunge.')] }}
      outline="part"
    />
  ),
}

/** Events settings' terms, as the server draws them for an event's own waiver. */
export const SAMPLE_EVENT_TERMS = <RichText blocks={[paragraph('t', 'Events run in all weathers. Places can be cancelled for store credit up to the cut-off.')]} spacing="panel" />

/** An event's extra waiver, as its editor typed it: two paragraphs. */
export const SAMPLE_EXTRA_WAIVER = 'Aufguss is hot. Tell the sauna master if you feel unwell, and leave the sauna at once if you need to.\n\nDo not take part if you are pregnant or have a heart condition.'

const SESSION = {
  kind: 'session' as const,
  name: 'Contrast Therapy',
  sanityId: 'service-contrast-therapy',
  startsAt: '2026-11-12T08:00:00+00:00',
  endsAt: '2026-11-12T09:00:00+00:00',
  minutes: 60,
  type: 'public' as const,
  calendar: { uid: 'booking-7c1f@thepaddockwellnessclub.co.uk', title: 'Contrast Therapy', startsAt: '2026-11-12T08:00:00+00:00', endsAt: '2026-11-12T09:00:00+00:00', sequence: 0 },
}

/** Jim, as Figma's frames have him: a guest with no account of his own (the Signed frame draws "Save your details"). */
const JIM = { firstName: 'Jim', name: 'Jim Test', email: 'jim@gmail.com', hasAccount: false }

/** W90d3 (WQ179): the same read for a guest whose email already has an account (`guest.hasAccount`). */
export const withAccount = (view: WaiverViewOutput): WaiverViewOutput => ({ ...view, guest: view.guest ? { ...view.guest, hasAccount: true } : null })

/**
 * W90d3 (WQ180): what the site's server answers for the sample event's picture (its gallery's first, as a card draws
 * it): the confirmation's own sample of the same event's picture (a flat colour, 4 by 5), so a story needs no file.
 */
export const SAMPLE_EVENT_PICTURE: CardPicture | null = SAMPLE_PICTURES.events['event-aufguss']?.picture ?? null

/** "Guest waiver — Sign": Jim's place on Bob's session, not signed yet. */
export const SIGN_VIEW: WaiverViewOutput = {
  state: 'sign',
  guest: JIM,
  bookedBy: 'Bob Test',
  booking: SESSION,
  waivers: { healthAndSafety: { slug: 'health-and-safety', signed: null }, event: null },
}

/** "Guest waiver — Signed": the same place, signed. */
export const SIGNED_VIEW: WaiverViewOutput = {
  ...SIGN_VIEW,
  state: 'signed',
  waivers: { healthAndSafety: { slug: 'health-and-safety', signed: { version: '2026-10-20', at: '2026-11-10T19:02:11Z' } }, event: null },
}

/** "Guest waiver — Link no longer valid": every dead link's answer, with nothing of any booking. */
export const INVALID_VIEW: WaiverViewOutput = { state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }

/** Not drawn in Figma: a place at an event that has a waiver of its own, to be signed with the club's. */
export const EVENT_SIGN_VIEW: WaiverViewOutput = {
  state: 'sign',
  guest: JIM,
  bookedBy: 'Bob Test',
  booking: {
    kind: 'event',
    name: 'Aufguss Session with Henry',
    sanityId: 'event-aufguss',
    startsAt: '2026-12-27T16:00:00+00:00',
    endsAt: null,
    minutes: null,
    type: null,
    calendar: { uid: 'event-52aa@thepaddockwellnessclub.co.uk', title: 'Aufguss Session with Henry', startsAt: '2026-12-27T16:00:00+00:00', endsAt: null, sequence: 0 },
  },
  waivers: { healthAndSafety: { slug: 'health-and-safety', signed: null }, event: { sanityEventId: 'event-aufguss', version: '3f9a1c0b7d2e', signed: null } },
}

/** The same place signed: an event's Before you arrive. */
export const EVENT_SIGNED_VIEW: WaiverViewOutput = {
  ...EVENT_SIGN_VIEW,
  state: 'signed',
  waivers: {
    healthAndSafety: { slug: 'health-and-safety', signed: { version: '2026-10-20', at: '2026-12-20T10:00:00Z' } },
    event: { sanityEventId: 'event-aufguss', version: '3f9a1c0b7d2e', signed: { version: '3f9a1c0b7d2e', at: '2026-12-20T10:00:00Z' } },
  },
}

// --- W90d4 (the waiver page helper's block; WQ178): an event whose Sauna & Cold Plunge Disclaimer switch is off.

/**
 * Not drawn in Figma: a place at an event that asks only its own waiver. The Worker's read holds no Health & Safety
 * waiver (`healthAndSafety: null`), so the page to sign shows the event's waiver alone.
 */
export const EVENT_ONLY_SIGN_VIEW: WaiverViewOutput = {
  ...EVENT_SIGN_VIEW,
  waivers: { healthAndSafety: null, event: { sanityEventId: 'event-aufguss', version: '3f9a1c0b7d2e', signed: null } },
}

/** The same place signed: only the event's own waiver was asked, and is what was recorded. */
export const EVENT_ONLY_SIGNED_VIEW: WaiverViewOutput = {
  ...EVENT_SIGN_VIEW,
  state: 'signed',
  waivers: { healthAndSafety: null, event: { sanityEventId: 'event-aufguss', version: '3f9a1c0b7d2e', signed: { version: '3f9a1c0b7d2e', at: '2026-12-20T10:00:00Z' } } },
}
