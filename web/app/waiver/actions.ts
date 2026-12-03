'use server'

import { readSanity } from '@/lib/sanity/read'
import { cardPicture, cardPictures, type CardPicture } from '@/lib/shop/cards'

// W90c: an event's extra waiver, for a guest's waiver page (components/waiver/WaiverPage.tsx). The page learns which
// event it is only in the browser, from the Worker's read of the guest's link, so it asks here once it knows: by the
// event's Sanity id and nothing else. The link itself never comes here (it goes only to the Worker's two waiver
// routes, in a request's body). What is answered is what the Event page already shows anyone: the event's own waiver
// text, published in Sanity. Found with the site's existing reads (the events with an address, then the event at its
// slug): no query of its own.
//
// W90d3 (WQ180): and the event's picture for the page's booking card, asked the same way and for the same reason.
// W90d4 (WQ183): and a session's, its session type's first picture, by the session type's Sanity id alone.
// W90d5 (the W90d4 review's S1): the extra waiver is also the checkout's (app/checkout/page.tsx), for its Event Waiver
// popup: asked the same way, by the Sanity id of each event the checkout quote names (`eventWaivers`).

/** A Sanity document id: letters, digits, dots, dashes and underscores, never longer than Sanity allows. */
const LOOKS_LIKE_AN_ID = /^[A-Za-z0-9._-]{1,100}$/

/** The event's extra waiver as its editor typed it; null when the event has none, isn't published, or can't be read. Never throws. */
export async function readEventWaiver(sanityEventId: string): Promise<{ extraWaiver: string | null }> {
  if (typeof sanityEventId !== 'string' || !LOOKS_LIKE_AN_ID.test(sanityEventId)) return { extraWaiver: null }
  try {
    const slug = (await readSanity('eventCards')).find((event) => event.id === sanityEventId)?.slug
    if (!slug) return { extraWaiver: null }
    const event = await readSanity('event', slug)
    return { extraWaiver: event?.id === sanityEventId ? event.extraWaiver?.trim() || null : null }
  } catch {
    return { extraWaiver: null }
  }
}

/**
 * W90d3 (WQ180): the event's picture for the booking card: its gallery's first picture as a card draws it
 * (lib/shop/cards.ts), which is the picture the checkout's summary and the confirmation show for the same event
 * (app/checkout/confirmation/actions.ts). By the event's Sanity id alone, from the events any visitor is shown. Null
 * when the event isn't published, has no picture, or can't be read. Never throws: no picture is the card's plain box.
 */
export async function readEventPicture(sanityEventId: string): Promise<{ picture: CardPicture | null }> {
  if (typeof sanityEventId !== 'string' || !LOOKS_LIKE_AN_ID.test(sanityEventId)) return { picture: null }
  try {
    const card = (await readSanity('eventCards')).find((event) => event.id === sanityEventId)
    return { picture: card ? cardPictures(card.gallery).picture : null }
  } catch {
    return { picture: null }
  }
}

/**
 * W90d4 (WQ183): a session's picture for the booking card: its session type's first Sanity image as a card draws it
 * (lib/shop/cards.ts, `cardPicture`), the picture the bag, the checkout's summary and the confirmation show for the
 * same session. By the session type's Sanity id alone, from the session types any visitor can see. Null when the type
 * isn't published, has no picture, or can't be read. Never throws: no picture is the card's plain box.
 */
export async function readSessionPicture(sanityServiceTypeId: string): Promise<{ picture: CardPicture | null }> {
  if (typeof sanityServiceTypeId !== 'string' || !LOOKS_LIKE_AN_ID.test(sanityServiceTypeId)) return { picture: null }
  try {
    const found = (await readSanity('serviceTypePictures')).find((type) => type.id === sanityServiceTypeId)
    return { picture: cardPicture(found?.picture) }
  } catch {
    return { picture: null }
  }
}
