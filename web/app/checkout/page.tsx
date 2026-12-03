import type { Metadata } from 'next'

import { readEventWaiver } from '@/app/waiver/actions'
import { Checkout } from '@/components/checkout/Checkout'
import { InfoParts } from '@/components/info/InfoParts'
import type { InfoDocument } from '@/components/info/InfoPopup'
import { RichText } from '@/components/ui/RichText'
import { offers } from '@/lib/checkout/offers'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { readEventsSettings } from '@/lib/events/pages'
import { readSiteSettings } from '@/lib/frame/read'
import { HEALTH_AND_SAFETY_SLUG } from '@/lib/info/health-and-safety'
import { readMembershipCards, readPassCards } from '@/lib/memberships/pages'
import { findInfoPage } from '@/lib/pages/read'
import { readShopMembershipsKept } from '@/lib/shop/read'

// W90a: the checkout (docs/url-map.md: /checkout, guest or signed in; an empty bag goes home). Everything it buys is in
// the bag in this browser, so the page itself is drawn there (components/checkout/Checkout.tsx). The server reads only
// what the bag can't give: the memberships and passes the offer lists (W81's cards, W80a's prices) and the words the
// Confirm ticks open (WQ94: the Health & Safety and Terms info pages; the Event Waiver is Events settings' terms).
// W90c2 (WQ156): each tick's link opens its own popup, as Figma draws them (components/info/InfoPopup.tsx), and the
// Health & Safety and Terms popups show those info pages' own parts (components/info/InfoParts.tsx), the first section
// open. The Worker records the Health & Safety page's Last updated date as the version accepted (WQ157:
// server/rules/orders/waiver-version.ts).
// W90d5 (the W90d4 review's S1): the Event Waiver popup also shows the own waiver of each event the tick accepts,
// after Events settings' terms. Which events those are is the checkout quote's to say (`eventWaivers`), in the browser,
// so the page asks for each one's words there, by the event's Sanity id alone, with the guest's waiver page's own read
// (app/waiver/actions.ts `readEventWaiver`).
// Kept out of search, as /account is.

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
}

export default async function CheckoutPage() {
  const [memberships, passes, shop, settings, safety, events] = await Promise.all([
    readMembershipCards(),
    readPassCards(),
    readShopMembershipsKept(),
    readSiteSettings(),
    findInfoPage(HEALTH_AND_SAFETY_SLUG),
    readEventsSettings(),
  ])
  const terms = settings?.termsPage ? (await findInfoPage(settings.termsPage.slug)).page : null
  const passMonths = Object.fromEntries(shop.passes.map((pass) => [pass.sanityId, pass.expiryMonths]))

  // What each tick's link opens; one with nothing to say is left out, and its link opens nothing.
  const info: Record<'safety' | 'eventWaiver' | 'terms', InfoDocument | null> = {
    // Figma's Health & Safety popup (1292:41504) draws no title over the words: it starts at the page's sub-heading.
    safety: safety.page ? { id: 'safety', label: safety.page.title, title: null, content: <InfoParts page={safety.page} outline="part" /> } : null,
    eventWaiver:
      events && events.termsSummary.length > 0
        ? { id: 'eventWaiver', label: COPY.eventWaiverLink, title: COPY.eventWaiverLink, content: <RichText blocks={events.termsSummary} spacing="panel" /> }
        : null,
    // Figma's Terms popup (1301:42862) has the page's title over them, in Label 12.
    terms: terms ? { id: 'terms', label: terms.title, title: terms.title, content: <InfoParts page={terms} outline="part" /> } : null,
  }

  return <Checkout offers={offers(memberships.cards, passes, passMonths)} info={info} readEventWaiver={readEventWaiver} />
}
