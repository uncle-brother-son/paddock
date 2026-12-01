import { InfoParts } from '@/components/info/InfoParts'
import { TextLink } from '@/components/ui/TextLink'
import type { ShippingPage } from '@/lib/shop/product'

/**
 * W90c6 (WQ168): the info panel's Shipping & returns tab, on every product and the physical gift card: the Shipping &
 * Returns info page's own parts (components/info/InfoParts.tsx, as the checkout's popups draw a page: every section
 * starts shut, WQ163), then the link to the whole page.
 *
 * Figma's tab (ProductInfoPanel, Tab=shipping & returns: desktop 1802:39345, mobile 1802:39321) draws the old summary:
 * three bullets, then 32px beneath them "Review our Shipping & Returns pages for more info." in Copy 14 with the page's
 * name in Link 14. The parts take the summary's place, and the line keeps its words and its 32px; the page's own
 * title is the link's words. The panel puts the tab's first words 64px under the tabs, as before.
 */
export function ShippingReturnsTab({ page }: { page: ShippingPage }) {
  return (
    <div data-shop="shipping-tab" className="flex flex-col gap-32">
      <InfoParts page={page} outline="part" />
      <p className="text-copy-14 text-text-primary">
        Review our <TextLink href={page.href}>{page.title}</TextLink> pages for more info.
      </p>
    </div>
  )
}
