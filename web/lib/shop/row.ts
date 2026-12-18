import type { ShopCard, ShopItem } from './cards'

// W116: the products an UpSellRow page module shows ("Our Merch" on the home page). Nothing here reads anything.

/** How many of the newest products the row holds when an editor picked none. */
export const MERCH_ROW_LENGTH = 8

/**
 * The row's cards. `items`: every product on sale, newest first (a sold-out one keeps its card; never the gift card).
 * `picked`: the Sanity ids of the products an editor chose in the module, in order.
 * - With picks, the row is those products, in the editor's order, each once; one that is not on sale is left out.
 * - With none, or when none of the picks is on sale, it is the newest products, up to the row's length.
 * So it is empty, and the module hidden, only when the shop has no product on sale.
 */
export function merchRowCards({ items, picked, length = MERCH_ROW_LENGTH }: { items: readonly ShopItem[]; picked: readonly string[]; length?: number }): ShopCard[] {
  const byId = new Map(items.map((item) => [item.card.id, item.card]))
  const chosen = [...new Set(picked)].flatMap((id) => byId.get(id) ?? [])
  return chosen.length > 0 ? chosen : items.slice(0, length).map((item) => item.card)
}
