import { defineArrayMember, defineField, defineType } from 'sanity'
import { ImageIcon, PresentationIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/** One card of a FeatureGallery (Figma "FeaturedCard"): a picture or video, its name and, if you like, where it goes. */
export const featuredCard = defineType({
  name: 'featuredCard',
  title: 'Card',
  type: 'object',
  icon: ImageIcon,
  fields: [
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown landscape, 3 by 2, and on a phone upright, 2 by 3', validation: (rule) => rule.required() }),
    defineField({ name: 'name', title: 'Name', type: 'string', description: 'Shown over the middle of the picture. With a mouse, when it is pointed at', validation: (rule) => rule.required() }),
    defineField({ name: 'link', title: 'Link', type: 'linkTo', description: 'Optional. Where the whole card goes' }),
  ],
  preview: {
    select: { name: 'name', kind: 'media.kind', image: 'media.image', poster: 'media.poster' },
    prepare({ name, kind, image, poster }) {
      return { title: name || 'Card', media: kind === 'video' ? poster : image }
    },
  },
})

type Card = { name?: string; media?: { kind?: string; image?: unknown; poster?: unknown } }

/**
 * A page module: FeatureGallery (W100, WQ302; Figma "FeatureGallery"): a small heading, a row of large cards with one in
 * the middle and its neighbours at the window's edges, which goes round for ever, and a button under it.
 */
export const featureGallery = defineType({
  name: 'featureGallery',
  title: 'Feature Gallery',
  type: 'object',
  icon: PresentationIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'heading', title: 'Heading', type: 'string', description: 'Optional. A few words, in small capitals above the cards' }),
    defineField({
      name: 'cards',
      title: 'Cards',
      type: 'array',
      description: 'The first is in the middle to begin with. Three or more go round for ever',
      of: [defineArrayMember({ type: 'featuredCard' })],
      validation: (rule) => rule.min(1),
    }),
    defineField({ name: 'button', title: 'Button', type: 'moduleButton', description: 'Optional. Under the cards' }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading', cards: 'cards' },
    prepare({ heading, cards }) {
      const list = (cards ?? []) as Card[]
      const first = list[0]?.media
      return {
        title: heading || 'Feature Gallery',
        subtitle: `Feature Gallery, ${list.length} ${list.length === 1 ? 'card' : 'cards'}`,
        media: (first?.kind === 'video' ? first.poster : first?.image) as never,
      }
    },
  },
})
