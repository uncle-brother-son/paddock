import { defineArrayMember, defineField, defineType } from 'sanity'
import { TextIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: TextBlock (W80; Figma "TextBlock"): a heading, text and an optional button, at the left, the centre
 * or the right of the page. Each of the three is optional.
 *
 * W98 (WQ294): an optional list. With one the text and the button are at the left, larger, and the list at the right;
 * without one the block is as it was.
 */
export const textBlock = defineType({
  name: 'textBlock',
  title: 'Text Block',
  type: 'object',
  icon: TextIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'heading', title: 'Heading', type: 'string', description: 'In small capitals, above the text' }),
    defineField({ name: 'text', title: 'Text', type: 'leadText' }),
    defineField({ name: 'button', title: 'Button', type: 'moduleButton', description: 'Optional. Leave both empty for no button' }),
    defineField({
      name: 'alignment',
      title: 'Position',
      type: 'string',
      options: {
        list: [
          { title: 'Left', value: 'left' },
          { title: 'Centre', value: 'center' },
          { title: 'Right', value: 'right' },
        ],
        layout: 'radio',
        direction: 'horizontal',
      },
      initialValue: 'left',
    }),
    // W95: both are drawn (the Smoothies page's and the blog post's button is the dark one).
    defineField({
      name: 'buttonStyle',
      title: 'Button Style',
      type: 'string',
      options: {
        list: [
          { title: 'Light', value: 'secondary' },
          { title: 'Dark', value: 'primary' },
        ],
        layout: 'radio',
        direction: 'horizontal',
      },
      initialValue: 'secondary',
    }),
    defineField({
      name: 'list',
      title: 'List',
      type: 'array',
      description: 'Optional. Short lines at the right; the text is then at the left and larger',
      of: [defineArrayMember({ type: 'string' })],
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'heading', first: 'text.0.children.0.text', alignment: 'alignment' },
    prepare({ heading, first, alignment }) {
      const place = alignment === 'center' ? 'centre' : alignment === 'right' ? 'right' : 'left'
      return { title: heading || first || 'Text Block', subtitle: `Text Block, ${place}` }
    },
  },
})
