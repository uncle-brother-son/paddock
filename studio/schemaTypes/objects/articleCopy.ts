import { defineArrayMember, defineField, defineType } from 'sanity'
import { BlockContentIcon, TextIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/** One text of an ArticleCopy (Figma "ArticleText"): an optional sub-heading and its words, at the left or the centre. */
export const articleText = defineType({
  name: 'articleText',
  title: 'Text',
  type: 'object',
  icon: TextIcon,
  fields: [
    defineField({ name: 'heading', title: 'Sub-heading', type: 'string', description: 'Optional' }),
    defineField({ name: 'text', title: 'Text', type: 'richText' }),
    defineField({
      name: 'alignment',
      title: 'Position',
      type: 'string',
      options: {
        list: [
          { title: 'Left', value: 'left' },
          { title: 'Centre', value: 'center' },
        ],
        layout: 'radio',
        direction: 'horizontal',
      },
      initialValue: 'left',
    }),
  ],
  preview: {
    select: { heading: 'heading', first: 'text.0.children.0.text' },
    prepare: ({ heading, first }) => ({ title: heading || first || 'Text' }),
  },
})

/**
 * A page module: ArticleCopy (W95; Figma "ArticleCopyWrapper"): the written part of an article, one or more texts under
 * each other with the same space between them as above and below.
 */
export const articleCopy = defineType({
  name: 'articleCopy',
  title: 'Article Copy',
  type: 'object',
  icon: BlockContentIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'texts',
      title: 'Texts',
      type: 'array',
      description: 'One for each part of the article, top to bottom',
      of: [defineArrayMember({ type: 'articleText' })],
      validation: (rule) => rule.min(1),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { heading: 'texts.0.heading', first: 'texts.0.text.0.children.0.text', texts: 'texts' },
    prepare({ heading, first, texts }) {
      const count = ((texts ?? []) as unknown[]).length
      return { title: heading || first || 'Article Copy', subtitle: `Article Copy, ${count} ${count === 1 ? 'text' : 'texts'}` }
    },
  },
})
