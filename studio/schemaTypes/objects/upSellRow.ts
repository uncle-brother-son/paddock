import { defineArrayMember, defineField, defineType } from 'sanity'
import { BasketIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: a row of products to swipe through (W116; Figma "UpSellRow", Type=products: "Our Merch" on the home
 * page). Left alone it shows the newest products on sale; with products picked here it shows those instead, in this
 * order. Names, pictures and prices are the products' own. With no product on sale the module is not shown.
 */
export const upSellRow = defineType({
  name: 'upSellRow',
  title: 'Merch Row',
  type: 'object',
  icon: BasketIcon,
  description: 'A row of products to swipe through: the newest, or the ones picked here',
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'heading', title: 'Heading', type: 'string', description: 'For example "Our Merch". Left empty it is "Our Merch"' }),
    defineField({
      name: 'button',
      title: 'Button',
      type: 'moduleButton',
      description: 'Optional. The link at the right of the heading, for example "Shop all" to the shop',
    }),
    defineField({
      name: 'products',
      title: 'Products',
      type: 'array',
      // Weak: a product here can still be deleted, as any product can.
      of: [defineArrayMember({ type: 'reference', to: [{ type: 'product' }], weak: true })],
      description:
        'Optional. Leave empty and the row shows the newest products on sale. Pick products and it shows those instead, in this order; one that is not on sale is left out',
      validation: (rule) => rule.unique(),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading', products: 'products' },
    prepare({ heading, products }) {
      const count = ((products ?? []) as unknown[]).length
      return { title: heading || 'Our Merch', subtitle: count === 0 ? 'Merch Row, the newest products' : `Merch Row, ${count} picked ${count === 1 ? 'product' : 'products'}` }
    },
  },
})
