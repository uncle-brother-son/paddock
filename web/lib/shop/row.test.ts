import { describe, expect, it } from 'vitest'

import type { ShopCard, ShopItem } from './cards'
import { MERCH_ROW_LENGTH, merchRowCards } from './row'

// W116: the products of an UpSellRow page module ("Our Merch"): an editor's picks, or the newest on sale.

const item = (id: string): ShopItem => ({ card: { id } as ShopCard }) as ShopItem

/** Twelve products on sale, newest first. */
const ITEMS = Array.from({ length: 12 }, (_, index) => item(`product-${index + 1}`))
const ids = (cards: ShopCard[]) => cards.map((card) => card.id)

describe('the merch row', () => {
  it('with nothing picked, is the newest products on sale, as many as the row holds', () => {
    expect(ids(merchRowCards({ items: ITEMS, picked: [] }))).toEqual(ITEMS.slice(0, MERCH_ROW_LENGTH).map((one) => one.card.id))
    expect(ids(merchRowCards({ items: ITEMS.slice(0, 3), picked: [] }))).toEqual(['product-1', 'product-2', 'product-3'])
    expect(ids(merchRowCards({ items: ITEMS, picked: [], length: 2 }))).toEqual(['product-1', 'product-2'])
  })

  it("with picks, is those products in the editor's order, in place of the newest, each once", () => {
    expect(ids(merchRowCards({ items: ITEMS, picked: ['product-9', 'product-2', 'product-9', 'product-11'] }))).toEqual(['product-9', 'product-2', 'product-11'])
  })

  it('a pick that is not on sale is left out; when none of them is, the newest are shown', () => {
    expect(ids(merchRowCards({ items: ITEMS, picked: ['product-gone', 'product-4'] }))).toEqual(['product-4'])
    expect(ids(merchRowCards({ items: ITEMS.slice(0, 2), picked: ['product-gone'] }))).toEqual(['product-1', 'product-2'])
  })

  it('is empty, and the module hidden, only when no product is on sale', () => {
    expect(merchRowCards({ items: [], picked: [] })).toEqual([])
    expect(merchRowCards({ items: [], picked: ['product-1'] })).toEqual([])
  })
})
