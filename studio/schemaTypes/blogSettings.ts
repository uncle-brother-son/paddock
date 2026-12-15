import { defineField, defineType } from 'sanity'
import { DocumentsIcon } from '@sanity/icons'
import { blogThumbnail, NO_THUMBNAIL_AT_FIRST } from './fields/thumbnail'
import { NO_SEO_AT_FIRST } from './objects/seo'

// One document (W95): what the blog's list at /blog says about itself.
export const blogSettings = defineType({
  name: 'blogSettings',
  title: 'Blog Settings',
  type: 'document',
  icon: DocumentsIcon,
  initialValue: { title: 'Blog', ...NO_THUMBNAIL_AT_FIRST, ...NO_SEO_AT_FIRST },
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      description: 'The heading of the blog\'s list',
      validation: (rule) => rule.required(),
    }),
    defineField({ name: 'intro', title: 'Intro', type: 'text', rows: 3, description: 'Not drawn on the page: search results and link previews use it when the SEO description is empty' }),
    blogThumbnail,
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  preview: { prepare: () => ({ title: 'Blog Settings' }) },
})
