import { defineField, defineType } from 'sanity'
import { CalendarIcon } from '@sanity/icons'
import { eventsThumbnail, NO_THUMBNAIL_AT_FIRST } from './fields/thumbnail'
import { NO_SEO_AT_FIRST } from './objects/seo'

// One document (WQ17 item 5). W95 (WQ267): and what the events list at /events says about itself.
export const eventsSettings = defineType({
  name: 'eventsSettings',
  title: 'Events Settings',
  type: 'document',
  icon: CalendarIcon,
  initialValue: { title: 'Our Events', ...NO_THUMBNAIL_AT_FIRST, ...NO_SEO_AT_FIRST },
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      description: 'The heading of the events list',
      validation: (rule) => rule.required(),
    }),
    defineField({ name: 'intro', title: 'Intro', type: 'text', rows: 3, description: 'Not drawn on the page: search results and link previews use it when the SEO description is empty' }),
    eventsThumbnail,
    defineField({
      name: 'termsSummary',
      title: 'Event Terms Summary',
      type: 'richText',
      description: "Shown on every event's Event Terms & Conditions tab, before the event's own extra waiver",
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  preview: { prepare: () => ({ title: 'Events Settings' }) },
})
