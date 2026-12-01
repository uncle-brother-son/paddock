import { InfoParts } from '@/components/info/InfoParts'
import type { ShippingPage } from '@/lib/shop/product'

/**
 * W90c6 (WQ168): the info panel's Shipping & returns tab, on every product and the physical gift card: the Shipping &
 * Returns info page's own parts (components/info/InfoParts.tsx, as the checkout's popups draw a page: every section
 * starts shut, WQ163), and nothing else.
 *
 * Figma's tab (ProductInfoPanel, Tab=shipping & returns: desktop 1802:39345, mobile 1802:39321) draws the old summary,
 * a "Review our Shipping & Returns pages for more info." line and an "If you have any further questions, please
 * contact us." line. The parts take the summary's place; neither line is drawn, as the tab already shows the whole
 * page (W90c7, WQ170). The panel puts the tab's first words 64px under the tabs, as before.
 */
export function ShippingReturnsTab({ page }: { page: ShippingPage }) {
  return (
    <div data-shop="shipping-tab">
      <InfoParts page={page} outline="part" />
    </div>
  )
}
