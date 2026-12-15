import { defineField, defineType } from 'sanity'
import { DropIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: TextMediaSmoothie (W95, WQ270; Figma "TextMediaSmoothie"): a smoothie's name running into its text,
 * its ingredients in small print, and a tall picture or video. The words stay in place while the picture scrolls past.
 */
export const textMediaSmoothie = defineType({
  name: 'textMediaSmoothie',
  title: 'Text & Media (smoothie)',
  type: 'object',
  icon: DropIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'name', title: 'Name', type: 'string', description: 'For example "High Brown Knoll". It starts the text, in black, with a full stop after it' }),
    defineField({ name: 'text', title: 'Text', type: 'leadText', description: 'Goes on from the name, in grey' }),
    defineField({ name: 'ingredients', title: 'Ingredients', type: 'text', rows: 2, description: 'Small print under the text, for example "Chocolate, Banana, Peanut Butter"' }),
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown upright, 4 by 5' }),
    defineField({ name: 'flip', title: 'Flip', type: 'boolean', description: 'Off: the text on the left, the picture on the right. On: the other way round. A phone shows the picture first either way', initialValue: false }),
    ...sectionFields(),
  ],
  preview: {
    select: { name: 'name', kind: 'media.kind', image: 'media.image', poster: 'media.poster', flip: 'flip' },
    prepare({ name, kind, image, poster, flip }) {
      return {
        title: name || 'Text & Media (smoothie)',
        subtitle: `Text & Media (smoothie)${flip ? ', flipped' : ''}`,
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
