import { RichText } from '@/components/ui/RichText'
import { SHIPPING_TAB, type GiftCardView } from '@/lib/shop/gift-card'

import type { InfoTab } from '@/components/modules/shop/ProductInfoPanel'

import { ShippingReturnsTab } from './ShippingReturnsTab'

/**
 * The info panel's tabs for the gift card, in order, as Figma's ProductInfoContainer lists their links (Type=gift card): Description
 * (the gift card's rich text), Gift Card Terms & Conditions (Sanity's terms, {validity} already filled: "6 months")
 * and Shipping & returns (the Shipping & Returns info page, as on every product: W90c6, WQ168; shown for a Physical card only: `tabsForFormat`). A tab with nothing to say is left out,
 * and its link with it. Drawn on the server, so every tab's words are in the page.
 */
export function giftCardInfoTabs(view: Pick<GiftCardView, 'description' | 'terms' | 'shipping'>): InfoTab[] {
  const tabs: InfoTab[] = []
  if (view.description.length > 0) tabs.push({ id: 'description', label: 'Description', content: <RichText blocks={view.description} spacing="panel" /> })
  if (view.terms.length > 0) tabs.push({ id: 'terms', label: 'Gift Card Terms & Conditions', content: <RichText blocks={view.terms} spacing="panel" /> })
  if (view.shipping) tabs.push({ id: SHIPPING_TAB, label: 'Shipping & returns', content: <ShippingReturnsTab page={view.shipping} /> })
  return tabs
}
