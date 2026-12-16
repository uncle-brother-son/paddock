import { defineArrayMember, defineField, defineType } from 'sanity'
import { StackIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: BackgroundScroll (W98, WQ293; Figma's The Experience): a picture or video that fills the screen with a
 * short line on it, and stays there while other pictures float up over it, behind the line (W108, WQ336). As they pass, it
 * fades away to the colour of the section's theme.
 */
export const backgroundScroll = defineType({
  name: 'backgroundScroll',
  title: 'Background Scroll',
  type: 'object',
  icon: StackIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'background',
      title: 'Background',
      type: 'media',
      description: 'Fills the screen, then fades to the colour of the Theme in Section settings',
      validation: (rule) => rule.required(),
    }),
    defineField({ name: 'line', title: 'Line', type: 'string', description: 'A few words in small capitals, kept in the middle of the screen over the pictures' }),
    defineField({
      name: 'pictures',
      title: 'Images and Videos',
      type: 'array',
      description: 'They float up between the background and the Line, at either side in turn. Shown 4 by 5',
      of: [defineArrayMember({ type: 'media' })],
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { line: 'line', pictures: 'pictures', kind: 'background.kind', image: 'background.image', poster: 'background.poster' },
    prepare({ line, pictures, kind, image, poster }) {
      const count = ((pictures ?? []) as unknown[]).length
      return { title: line || 'Background Scroll', subtitle: `Background Scroll, ${count} ${count === 1 ? 'image or video' : 'images and videos'}`, media: kind === 'video' ? poster : image }
    },
  },
})
