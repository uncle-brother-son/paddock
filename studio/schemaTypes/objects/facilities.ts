import { defineArrayMember, defineField, defineType } from 'sanity'
import { BlockElementIcon, StackCompactIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/** One row of Facilities: its title, its text and its own picture or video. */
export const facilityRow = defineType({
  name: 'facilityRow',
  title: 'Row',
  type: 'object',
  icon: BlockElementIcon,
  fields: [
    defineField({ name: 'title', title: 'Title', type: 'string', description: 'For example "Our Finnish Sauna"' }),
    defineField({ name: 'text', title: 'Text', type: 'leadText' }),
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown 5 by 4 (landscape) on every screen' }),
  ],
  preview: {
    select: { title: 'title', kind: 'media.kind', image: 'media.image', poster: 'media.poster' },
    prepare({ title, kind, image, poster }) {
      return { title: title || 'Row', media: kind === 'video' ? poster : image }
    },
  },
})

type Row = { title?: string }

/**
 * A page module: Facilities (W98, WQ291; Figma "Facilities"): rows of a title, text and a picture or video, which stack
 * like cards as the page is scrolled: each holds near the top while the next slides up over it.
 */
export const facilities = defineType({
  name: 'facilities',
  title: 'Facilities',
  type: 'object',
  icon: StackCompactIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'rows',
      title: 'Rows',
      type: 'array',
      description: 'As many as you like. Each stays in place while the next slides up over it',
      of: [defineArrayMember({ type: 'facilityRow' })],
      validation: (rule) => rule.min(1),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { rows: 'rows' },
    prepare({ rows }) {
      const list = (rows ?? []) as Row[]
      return { title: list[0]?.title || 'Facilities', subtitle: `Facilities, ${list.length} ${list.length === 1 ? 'row' : 'rows'}` }
    },
  },
})
