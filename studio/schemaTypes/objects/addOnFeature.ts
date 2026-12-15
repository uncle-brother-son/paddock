import { defineArrayMember, defineField, defineType } from 'sanity'
import { StarIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: AddOnFeature (W98, WQ292; Figma "AddOnFeature"): a label, a picture and a list of Add-ons' names. The
 * module fills the screen and stays there while the page is scrolled through the names, one at a time, each with its
 * picture. The editor picks the Add-ons; their names and pictures are their own documents'.
 */
export const addOnFeature = defineType({
  name: 'addOnFeature',
  title: 'Add-on Feature',
  type: 'object',
  icon: StarIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'heading', title: 'Label', type: 'string', description: 'In small capitals, at the left. For example "Our Smoothies"' }),
    defineField({
      name: 'addons',
      title: 'Add-ons',
      type: 'array',
      description: 'In the order they are shown. Each brings its own name and its first image',
      of: [defineArrayMember({ type: 'reference', to: [{ type: 'addon' }] })],
      validation: (rule) => rule.min(1).unique(),
    }),
    defineField({ name: 'suffix', title: 'Word after each name', type: 'string', description: 'Optional. "Smoothie" makes "Lumb Falls" read "Lumb Falls Smoothie"' }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading', addons: 'addons', media: 'addons.0.images.0' },
    prepare({ heading, addons, media }) {
      const count = ((addons ?? []) as unknown[]).length
      return { title: heading || 'Add-on Feature', subtitle: `Add-on Feature, ${count} ${count === 1 ? 'add-on' : 'add-ons'}`, media }
    },
  },
})
