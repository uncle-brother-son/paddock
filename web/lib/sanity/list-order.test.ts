import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isOrdered, planList, rankAfter, type ListedDocument } from '../../../studio/lib/listOrder'

// Brief W124 (WQ430): the Studio's draggable lists of add-ons and products (studio/lib/listOrder.ts): where a new document
// lands, the order the lists start with, and how the Studio's files use both.

const studioFile = (file: string) => readFileSync(path.resolve(__dirname, '../../../studio', file), 'utf8')
const doc = (type: 'addon' | 'product', id: string, over: Partial<ListedDocument> = {}): ListedDocument => ({ _id: id, _type: type, _createdAt: '2026-12-01T00:00:00Z', name: id, ...over })
const names = (plan: ReturnType<typeof planList>) => plan.order.map(({ name }) => name)

describe('a rank after the last', () => {
  it('the first of all, then each 16 further on, always later letter by letter', () => {
    expect([rankAfter(null), rankAfter('0|100008:'), rankAfter('0|10000o:')]).toEqual(['0|100008:', '0|10000o:', '0|100014:'])
    let last = rankAfter(null)
    for (let i = 0; i < 3000; i += 1) {
      const next = rankAfter(last)
      expect(next > last, `${last} then ${next}`).toBe(true)
      last = next
    }
  })
  it('after one dragged between two others, and after one so near the end that no whole step is left', () => {
    expect(rankAfter('0|100008:i')).toBe('0|10000o:')
    expect(rankAfter('0|zzzzzy:')).toBe('0|zzzzzy:i')
    expect(rankAfter('0|zzzzzy:i')).toBe('0|zzzzzy:ii')
    expect(rankAfter('not a rank')).toBe('0|100008:')
  })
})

describe("the lists start as today's", () => {
  it('products: the old Featured Order first (the gift card in it, or a product gone, is passed over), then newest first', () => {
    const products = [doc('product', 'old', { _createdAt: '2026-09-01T00:00:00Z' }), doc('product', 'new', { _createdAt: '2026-12-01T00:00:00Z' }), doc('product', 'mid', { _createdAt: '2026-11-01T00:00:00Z' }), doc('addon', 'towel')]
    expect(names(planList(products, 'product', ['gift', 'old', 'gone']))).toEqual(['old', 'new', 'mid'])
    expect(names(planList(products, 'product'))).toEqual(['new', 'mid', 'old'])
  })
  it('add-ons: by category, then by name; one never published comes after', () => {
    const addOns = [doc('addon', 'Tom', { category: 'food_drink' }), doc('addon', 'drafts.New', { name: 'A new one', category: 'amenities' }), doc('addon', 'choc2', { name: 'Hot Chocolate (with Marshmallow)', category: 'food_drink' }), doc('addon', 'choc', { name: 'Hot Chocolate ', category: 'food_drink' }), doc('addon', 'Robe', { category: 'amenities' })]
    const plan = planList(addOns, 'addon')
    expect(names(plan)).toEqual(['Robe', 'Hot Chocolate', 'Hot Chocolate (with Marshmallow)', 'Tom', 'A new one'])
    expect(plan.patches.map(({ id }) => id)).toEqual(['Robe', 'choc', 'choc2', 'Tom', 'drafts.New'])
  })
  it('a document and its draft have one place; one that has a place keeps it; run again, nothing changes', () => {
    const documents = [doc('product', 'a', { orderRank: '0|10000o:' }), doc('product', 'drafts.a'), doc('product', 'b', { orderRank: '0|100008:' }), doc('product', 'c')]
    const plan = planList(documents, 'product', ['c'])
    expect(plan.order.map(({ id, orderRank, isNew }) => [id, orderRank, isNew])).toEqual([['b', '0|100008:', false], ['a', '0|10000o:', false], ['c', '0|100014:', true]])
    expect(plan.patches).toEqual([{ id: 'drafts.a', orderRank: '0|10000o:' }, { id: 'c', orderRank: '0|100014:' }])
    const after = documents.map((document) => ({ ...document, orderRank: plan.patches.find(({ id }) => id === document._id)?.orderRank ?? document.orderRank ?? null }))
    expect(planList(after, 'product', ['c']).patches).toEqual([])
  })
})

describe("the Studio's files", () => {
  it('Add-ons and Products are the two draggable lists, and each has the hidden place', () => {
    const structure = studioFile('structure.ts')
    expect(structure).toContain("dragged(S, context, 'addon', 'Add-ons', CupSoda),")
    expect(structure).toContain("dragged(S, context, 'product', 'Products', Shirt),")
    expect(structure).not.toMatch(/documentTypeList\('(addon|product)'\)/)
    expect(['addon', 'product', 'event', 'membershipCard'].map(isOrdered)).toEqual([true, true, false, false])
    expect(studioFile('schemaTypes/addon.ts')).toContain("defineField({ name: 'orderRank', type: 'string', ...hiddenPlace('addon') }),")
    expect(studioFile('schemaTypes/product.ts')).toContain("defineField({ name: 'orderRank', type: 'string', ...hiddenPlace('product') }),")
    const field = studioFile('schemaTypes/fields/orderRank.ts')
    for (const part of ['hidden: true', 'readOnly: true', 'rankAfter(']) expect(field).toContain(part)
  })
  it('a copy goes to the end, with no old slugs; Shop Settings has no Featured Order', () => {
    expect(studioFile('sanity.config.ts')).toContain("slugged.map((action) => (action.action === 'duplicate' ? duplicateAtEnd(action) : action))")
    for (const file of ['actions/duplicateAtEnd.ts', 'actions/keepPreviousSlugs.ts']) expect(studioFile(file)).toContain('props.mapDocument?.(document) ?? document')
    expect(studioFile('schemaTypes/shopSettings.ts')).not.toContain('featuredOrder')
  })
})
