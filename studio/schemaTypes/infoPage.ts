import { defineArrayMember, defineField, defineType } from 'sanity'
import { InfoOutlineIcon } from '@sanity/icons'
import { checkLastUpdated, checkSlug } from '../lib/checks'
import { isSlugFree } from '../lib/slugs'
import { previousSlugs } from './fields/previousSlugs'
import { NO_THUMBNAIL_AT_FIRST, thumbnail, THUMBNAIL_PREVIEW, thumbnailMedia } from './fields/thumbnail'
import { NO_SEO_AT_FIRST } from './objects/seo'

// Terms, Privacy, Health & Safety and the like, at /info/[slug] (WQ26).
// W90c2 (WQ157): the parts Figma draws on an info page, each optional: a sub-heading, the Last Updated date, an intro,
// numbered sections that open and close, and a closing text. The older single Text is kept, and still shown, for a
// page not moved to sections yet. W116 (WQ373): one optional button under the intro (Manage Cookies: "Change cookie
// settings", which opens the cookie settings).
export const infoPage = defineType({
  name: 'infoPage',
  title: 'Info Page',
  type: 'document',
  icon: InfoOutlineIcon,
  initialValue: { ...NO_THUMBNAIL_AT_FIRST, ...NO_SEO_AT_FIRST },
  fields: [
    defineField({
      name: 'title',
      title: 'Page Title',
      type: 'string',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      description: "The page's address, after /info/. Generate makes it from the title",
      options: { source: 'title', maxLength: 96, isUnique: isSlugFree },
      validation: (rule) => rule.required().custom((slug) => checkSlug(slug?.current, 'info')),
    }),
    previousSlugs,
    thumbnail,
    defineField({
      name: 'subHeading',
      title: 'Sub-heading',
      type: 'string',
      description: 'The line above the date. For example "Sauna & Cold Plunge Disclaimer"',
    }),
    defineField({
      name: 'lastUpdated',
      title: 'Last Updated',
      type: 'date',
      description:
        'Shown on the page as "Last updated: 20 October 2026". On the Health & Safety page it is also the version of the waiver people sign: move it only when the waiver itself changes. Saving the page without moving the date asks nobody to sign again',
      options: { dateFormat: 'D MMMM YYYY' },
      validation: (rule) => rule.custom((date, context) => checkLastUpdated(date, (context.document?.slug as { current?: string } | undefined)?.current)),
    }),
    defineField({
      name: 'intro',
      title: 'Intro',
      type: 'richText',
      description: 'The text above the sections',
    }),
    defineField({
      name: 'button',
      title: 'Button',
      type: 'moduleButton',
      description: 'Optional. A filled button under the intro, above the sections. For example "Change cookie settings", going to Cookie settings',
    }),
    defineField({
      name: 'body',
      title: 'Text',
      type: 'infoSectionText',
      description:
        'For a page with no sections that open and close (Lost & Found). A Sub-heading here has no number. Shown under the intro, above any sections: empty it once its words have moved into sections',
    }),
    defineField({
      name: 'sections',
      title: 'Sections',
      type: 'array',
      description: 'Each opens and closes on the page, the first open. The site numbers them in this order (1, 2, 3): leave the numbers out',
      of: [defineArrayMember({ type: 'infoSection' })],
    }),
    defineField({
      name: 'closing',
      title: 'Closing Text',
      type: 'richText',
      description: 'The text under the sections',
    }),
    defineField({
      name: 'menuOrder',
      title: 'Order in the Left Menu',
      type: 'number',
      description: 'Lowest first',
      validation: (rule) => rule.required().integer(),
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  orderings: [{ title: 'Left menu', name: 'menuOrder', by: [{ field: 'menuOrder', direction: 'asc' }] }],
  preview: {
    select: { title: 'title', subtitle: 'slug.current', ...THUMBNAIL_PREVIEW },
    prepare: (selected) => ({ title: selected.title, subtitle: selected.subtitle, media: thumbnailMedia(selected) }),
  },
})
