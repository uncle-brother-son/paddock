import { defineArrayMember, defineField, defineType } from 'sanity'
import { UlistIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: TextList (W119, WQ408; Figma "TextList"): text with an optional button, and a list of short lines,
 * side by side or one above the other. The list was TextBlock's until W119.
 */
export const textList = defineType({
  name: 'textList',
  title: 'Text and List',
  type: 'object',
  icon: UlistIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'text', title: 'Text', type: 'leadText' }),
    defineField({ name: 'button', title: 'Button', type: 'moduleButton', description: 'Optional. Leave both empty for no button' }),
    defineField({
      name: 'list',
      title: 'List',
      type: 'array',
      description: 'Short lines, shown larger than the text',
      of: [defineArrayMember({ type: 'string' })],
    }),
    defineField({
      name: 'orientation',
      title: 'Orientation',
      type: 'string',
      description: 'Where the text goes. Left or Right: the list is at the other side. Centre: the list is above',
      options: {
        list: [
          { title: 'Left', value: 'left' },
          { title: 'Right', value: 'right' },
          { title: 'Centre', value: 'center' },
        ],
        layout: 'radio',
        direction: 'horizontal',
      },
      initialValue: 'left',
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { first: 'text.0.children.0.text', line: 'list.0', orientation: 'orientation' },
    prepare({ first, line, orientation }) {
      return { title: first || line || 'Text and List', subtitle: `Text and List, ${orientation === 'center' ? 'centre' : orientation === 'right' ? 'right' : 'left'}` }
    },
  },
})
