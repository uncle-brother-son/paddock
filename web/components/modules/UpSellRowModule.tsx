import { UpSellRow } from '@/components/modules/shop/UpSellRow'
import type { UpSellRowSettings } from '@/lib/modules/content'
import { readMerchRow } from '@/lib/shop/pages'

/**
 * UpSellRow as a page module (brief W116; "Our Merch" on the home page): a row of products to swipe through, under an
 * editor's heading and button. The products are read here: the ones the editor picked, or with none the newest on
 * sale (lib/shop/row.ts). With no product to show it draws nothing.
 */
export async function UpSellRowModule({ heading, button, productIds, theme, sectionId }: UpSellRowSettings) {
  const cards = await readMerchRow(productIds)
  return <UpSellRow type="merch" cards={cards} heading={heading} link={button} section={{ theme, sectionId }} />
}
