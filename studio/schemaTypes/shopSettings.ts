import { defineArrayMember, defineField, defineType } from 'sanity'
import { BasketIcon } from '@sanity/icons'
import { NO_THUMBNAIL_AT_FIRST, shopThumbnail } from './fields/thumbnail'
import { NO_SEO_AT_FIRST } from './objects/seo'

// One document (WQ6). W84 (WQ92): its Thumbnail is what the menu shows for a link to the shop.
export const shopSettings = defineType({
  name: 'shopSettings',
  title: 'Shop Settings',
  type: 'document',
  icon: BasketIcon,
  initialValue: { ...NO_THUMBNAIL_AT_FIRST, ...NO_SEO_AT_FIRST },
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      validation: (rule) => rule.required(),
    }),
    defineField({ name: 'intro', title: 'Intro', type: 'text', rows: 3 }),
    shopThumbnail,
    defineField({
      name: 'featuredOrder',
      title: 'Featured Order',
      type: 'array',
      // Weak: a product here can still be deleted, as any product can.
      of: [defineArrayMember({ type: 'reference', to: [{ type: 'product' }, { type: 'giftCardType' }], weak: true })],
      description: 'The order of the shop when it is sorted by Featured',
      validation: (rule) => rule.unique(),
    }),
    // W90c6 (WQ169): the line under a product's or the gift card's buy button. Which one shows is the staff app's
    // fulfilment method; the physical gift card shows the first. Left empty, the site shows these same words.
    defineField({
      name: 'deliveryBothLine',
      title: 'Delivery or collection',
      type: 'string',
      fieldset: 'buttonLines',
      initialValue: 'Delivery or collection from the Paddock.',
      description: 'For a product sent or collected, and the physical gift card',
    }),
    defineField({
      name: 'deliveryOnlyLine',
      title: 'Delivery only',
      type: 'string',
      fieldset: 'buttonLines',
      initialValue: 'Delivery only.',
    }),
    defineField({
      name: 'collectionOnlyLine',
      title: 'Collection only',
      type: 'string',
      fieldset: 'buttonLines',
      initialValue: 'Collection from the Paddock only.',
    }),
    defineField({
      name: 'digitalGiftCardLine',
      title: 'Digital gift card',
      type: 'string',
      fieldset: 'buttonLines',
      initialValue: 'Your gift card will be sent by email',
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  fieldsets: [{ name: 'buttonLines', title: 'Lines under the buy button', description: 'Left empty, the site shows the words it shows today' }],
  preview: { prepare: () => ({ title: 'Shop Settings' }) },
})
