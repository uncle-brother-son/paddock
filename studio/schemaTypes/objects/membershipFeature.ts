import { defineField, defineType } from 'sanity'
import { StarIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: MembershipFeature (W116, WQ391; Figma "MembershipFeature"): a picture or video that fills the screen
 * and stays there while a card for each membership (Foal, Yearling, Champion) scrolls in over it. The cards are the
 * Membership documents with the site's own prices: an editor gives the module only its background. Each card's
 * "More info" goes to the page that holds the Memberships module.
 */
export const membershipFeature = defineType({
  name: 'membershipFeature',
  title: 'Membership Feature',
  type: 'object',
  icon: StarIcon,
  description: 'A card for each membership, over a picture that fills the screen. The cards and their "From" prices come from the Memberships themselves',
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'heading',
      title: 'Heading',
      type: 'string',
      description: 'Optional. It is not shown on the page: it names this section for screen readers and search engines. Left empty it is "Memberships"',
    }),
    defineField({
      name: 'background',
      title: 'Background',
      type: 'media',
      description: 'Fills the screen behind the cards. Give a picture its Alt Text',
      validation: (rule) => rule.required(),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading', kind: 'background.kind', image: 'background.image', poster: 'background.poster' },
    prepare({ heading, kind, image, poster }) {
      return { title: 'Membership Feature', subtitle: heading || 'A card for each membership, over a picture', media: kind === 'video' ? poster : image }
    },
  },
})
