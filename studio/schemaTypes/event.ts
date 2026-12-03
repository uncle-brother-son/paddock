import { defineArrayMember, defineType, defineField } from 'sanity'
import { CalendarIcon } from '@sanity/icons'
import { OnUnlessOffInput } from '../components/OnUnlessOffInput'
import { checkSlug } from '../lib/checks'
import { isSlugFree } from '../lib/slugs'
import { previousSlugs } from './fields/previousSlugs'
import { NO_SEO_AT_FIRST } from './objects/seo'

// Event content. Syncs name, the first image of its gallery, whether there is an extra waiver (plus a version
// fingerprint of its text) and (W90d4, WQ178) whether the event asks for the Sauna & Cold Plunge Disclaimer to the
// booking system via the webhook. Date and time, capacity, who can
// book, prices and the refund cut-off are set in Retool (Catalog → Events), not here.
export const event = defineType({
  name: 'event',
  title: 'Event',
  type: 'document',
  icon: CalendarIcon,
  initialValue: NO_SEO_AT_FIRST,
  fields: [
    defineField({
      name: 'name',
      title: 'Event Name',
      type: 'string',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      description: "The event's address, after /events/. Generate makes it from the name. Each date is its own event, so each needs its own: add the date when the name is used again",
      options: { source: 'name', maxLength: 96, isUnique: isSlugFree },
      validation: (rule) => rule.required().custom((slug) => checkSlug(slug?.current, 'page')),
    }),
    previousSlugs,
    defineField({
      name: 'description',
      title: 'Description',
      type: 'richText',
      description: 'What the event is, who it is for, what to bring',
    }),
    defineField({
      name: 'gallery',
      title: 'Gallery',
      type: 'array',
      of: [defineArrayMember({ type: 'media' })],
      description: 'Images and videos, in the order the site shows them. The first image is the picture in the booking system',
    }),
    // W90d4 (WQ178). On unless turned off: an event saved before this field existed has no value for it, and reads as
    // on everywhere (the Worker's webhook takes only `false` as off; the switch is drawn on by OnUnlessOffInput).
    // W90d5 (WQ186): the help ends with what turning it on later does: no email goes out by itself (the staff app's
    // Send waiver email, WQ187).
    defineField({
      name: 'needsDisclaimer',
      title: 'Needs the Sauna & Cold Plunge Disclaimer',
      type: 'boolean',
      initialValue: true,
      components: { input: OnUnlessOffInput },
      description:
        'On: everyone attending accepts the Sauna & Cold Plunge Disclaimer, at checkout or by the link emailed to them. Turn it off for an event with no sauna or cold plunge: attendees are then asked only for the Extra Waiver below, if there is one, and for nothing if there is none. A waiver already signed is kept. Turned on after people have booked: no email goes out by itself. Send it from the staff app, or they sign at the desk.',
    }),
    defineField({
      name: 'extraWaiver',
      title: 'Extra Waiver',
      type: 'text',
      rows: 8,
      description:
        'Optional. Extra terms every attendee must accept for this event, on top of the Sauna & Cold Plunge Disclaimer when the switch above is on. Leave empty if none. Changing it after people have booked creates a new waiver version.',
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  preview: {
    select: {
      title: 'name',
      kind: 'gallery.0.kind',
      image: 'gallery.0.image',
      poster: 'gallery.0.poster',
    },
    prepare: ({ title, kind, image, poster }) => ({ title, media: kind === 'video' ? poster : image }),
  },
})
