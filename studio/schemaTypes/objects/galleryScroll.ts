import { defineArrayMember, defineField, defineType } from 'sanity'
import { ImageIcon, ThLargeIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/** One picture or video of a GalleryScroll with its own note. */
export const galleryScrollItem = defineType({
  name: 'galleryScrollItem',
  title: 'Image or Video with a note',
  type: 'object',
  icon: ImageIcon,
  fields: [
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'A landscape one is shown 5 by 4, any other 4 by 5' }),
    defineField({ name: 'note', title: 'Note', type: 'string', description: 'A few words about this one, with no full stop: the notes are read one after the other, with a comma between them' }),
  ],
  preview: {
    select: { note: 'note', kind: 'media.kind', alt: 'media.image.alt', description: 'media.videoDescription', image: 'media.image', poster: 'media.poster' },
    prepare({ note, kind, alt, description, image, poster }) {
      return { title: note || (kind === 'video' ? description : alt) || 'Image or Video', media: kind === 'video' ? poster : image }
    },
  },
})

type Item = { media?: { kind?: string; image?: unknown; poster?: unknown } }

/**
 * A page module: GalleryScroll (W95, WQ271; Figma "GalleryScroll"): two columns of pictures scrolling past their notes,
 * which stay in place together at the left. Pointing at a picture turns its note black. On a phone the pictures are one
 * column, each with its note under it.
 */
export const galleryScroll = defineType({
  name: 'galleryScroll',
  title: 'Gallery Scroll',
  type: 'object',
  icon: ThLargeIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'items',
      title: 'Images and Videos',
      type: 'array',
      description: 'Each with its note. The first half goes down the left column and the rest down the right; a phone shows them all in this order',
      of: [defineArrayMember({ type: 'galleryScrollItem' })],
      validation: (rule) => rule.min(1),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { items: 'items' },
    prepare({ items }) {
      const list = (items ?? []) as Item[]
      const first = list[0]?.media
      return {
        title: 'Gallery Scroll',
        subtitle: list.length === 1 ? '1 image or video' : `${list.length} images and videos`,
        media: (first?.kind === 'video' ? first.poster : first?.image) as never,
      }
    },
  },
})
