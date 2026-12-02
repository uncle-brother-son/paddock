import { defineArrayMember, defineField, defineType } from 'sanity'
import { DocumentTextIcon } from '@sanity/icons'
import { checkLinkSet, type LinkTo } from '../../lib/checks'

/**
 * W90c2 (WQ157): the text of one section of an info page. The one rich text (paragraphs, bullets, bold, links) with one
 * more style, a sub-heading, for a page that draws them inside a section (Terms & Conditions: "1.1 Making a booking").
 * The site numbers the sub-headings from their order in the section (1.1, 1.2): nobody types a number.
 * W90c10 (WQ173): and a sub-heading with no number (`h4`), drawn as the numbered one but never numbered or counted
 * (Terms and Privacy's "Swimwear", "Payment information").
 */
export const infoSectionText = defineType({
  name: 'infoSectionText',
  title: 'Section Text',
  type: 'array',
  of: [
    defineArrayMember({
      type: 'block',
      styles: [
        { title: 'Paragraph', value: 'normal' },
        { title: 'Sub-heading', value: 'h3' },
        { title: 'Sub-heading (no number)', value: 'h4' },
      ],
      lists: [{ title: 'Bullets', value: 'bullet' }],
      marks: {
        decorators: [{ title: 'Bold', value: 'strong' }],
        annotations: [
          {
            name: 'link',
            title: 'Link',
            type: 'linkTo',
            validation: (rule) => rule.custom((value) => checkLinkSet(value as LinkTo | undefined)),
          },
        ],
      },
    }),
  ],
})

/**
 * W90c2 (WQ157): one section of an info page: the words of its row, and what opens beneath them. The site numbers the
 * sections from their order on the page (1, 2, 3), and opens the first.
 */
export const infoSection = defineType({
  name: 'infoSection',
  title: 'Section',
  type: 'object',
  icon: DocumentTextIcon,
  fields: [
    defineField({
      name: 'heading',
      title: 'Heading',
      type: 'string',
      description: 'Without its number: the site numbers the sections in their order. For example "Health & Medical Conditions"',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'body',
      title: 'Text',
      type: 'infoSectionText',
      description: 'A Sub-heading is numbered by the site too (1.1, 1.2): leave its number out. A Sub-heading (no number) looks the same but has none, and is not counted',
      validation: (rule) => rule.required(),
    }),
  ],
  preview: { select: { title: 'heading' } },
})
