import type { Metadata } from 'next'

import { Checkout } from '@/components/checkout/Checkout'
import type { InfoTab } from '@/components/modules/shop/ProductInfoPanel'
import { RichText } from '@/components/ui/RichText'
import { offers } from '@/lib/checkout/offers'
import { CHECKOUT_COPY as COPY } from '@/lib/checkout/words'
import { readEventsSettings } from '@/lib/events/pages'
import { readSiteSettings } from '@/lib/frame/read'
import { readMembershipCards, readPassCards } from '@/lib/memberships/pages'
import { findInfoPage } from '@/lib/pages/read'
import { readShopMembershipsKept } from '@/lib/shop/read'

// W90a: the checkout (docs/url-map.md: /checkout, guest or signed in; an empty bag goes home). Everything it buys is in
// the bag in this browser, so the page itself is drawn there (components/checkout/Checkout.tsx). The server reads only
// what the bag can't give: the memberships and passes the offer lists (W81's cards, W80a's prices) and the words the
// Confirm ticks open (WQ94: the Health & Safety and Terms info pages; the Event Waiver is Events settings' terms).
// Kept out of search, as /account is.

export const metadata: Metadata = {
  title: COPY.pageTitle,
  robots: { index: false, follow: false },
}

/** The Health & Safety info page's address after /info/ (the Worker records its version: server/rules/orders/waiver-version.ts). */
const HEALTH_AND_SAFETY = 'health-and-safety'

export default async function CheckoutPage() {
  const [memberships, passes, shop, settings, safety, events] = await Promise.all([
    readMembershipCards(),
    readPassCards(),
    readShopMembershipsKept(),
    readSiteSettings(),
    findInfoPage(HEALTH_AND_SAFETY),
    readEventsSettings(),
  ])
  const terms = settings?.termsPage ? (await findInfoPage(settings.termsPage.slug)).page : null
  const passMonths = Object.fromEntries(shop.passes.map((pass) => [pass.sanityId, pass.expiryMonths]))

  // The popup's tabs, in the ticks' order; one with nothing to say is left out, and its link opens the panel on the next.
  const info: Record<'safety' | 'eventWaiver' | 'terms', InfoTab | null> = {
    safety: safety.page ? { id: 'safety', label: safety.page.title, content: <RichText blocks={safety.page.body} spacing="panel" /> } : null,
    eventWaiver: events && events.termsSummary.length > 0 ? { id: 'eventWaiver', label: COPY.eventWaiverLink, content: <RichText blocks={events.termsSummary} spacing="panel" /> } : null,
    terms: terms ? { id: 'terms', label: terms.title, content: <RichText blocks={terms.body} spacing="panel" /> } : null,
  }

  return <Checkout offers={offers(memberships.cards, passes, passMonths)} info={info} />
}
