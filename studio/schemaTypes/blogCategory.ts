import { defineField, defineType } from 'sanity'
import { FilterIcon } from '@sanity/icons'
import { checkSlug } from '../lib/checks'

// A blog category (W95; Wayne, 15 Dec: a document of its own, as a product's). A post picks one; the blog's "All" list
// offers each one that has a post. A category that a post still points to can't be deleted.
export const blogCategory = defineType({
  name: 'blogCategory',
  title: 'Blog Category',
  type: 'document',
  icon: FilterIcon,
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      description: 'Shown on each post and in the blog\'s filter',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      description: "The category's name in the blog's address",
      options: { source: 'title', maxLength: 96 },
      validation: (rule) => rule.required().custom((slug) => checkSlug(slug?.current, 'category')),
    }),
    defineField({
      name: 'order',
      title: 'Order',
      type: 'number',
      description: 'Where it comes in the filter. Lowest first',
      validation: (rule) => rule.required().integer(),
    }),
  ],
  orderings: [{ title: 'Order', name: 'order', by: [{ field: 'order', direction: 'asc' }] }],
  preview: {
    select: { title: 'title', subtitle: 'slug.current' },
  },
})
