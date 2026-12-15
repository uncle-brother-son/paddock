import { defineField, defineType } from 'sanity'
import { ComposeIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: ArticleHeader (W95; Figma 05 Modules > Content, "ArticleHeader"): a category and a date with a Share
 * button at the right, then the title and an intro. On a blog post the category, the date and the title are the post's
 * own unless they are typed here, so a new post's header needs nothing but its intro. Its title is the page's heading.
 */
export const articleHeader = defineType({
  name: 'articleHeader',
  title: 'Article Header',
  type: 'object',
  icon: ComposeIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'title', title: 'Title', type: 'string', description: "On a blog post, leave empty to use the post's own title" }),
    defineField({ name: 'intro', title: 'Intro', type: 'leadText', description: 'Optional. The text under the title' }),
    defineField({ name: 'category', title: 'Category', type: 'string', description: "On a blog post, leave empty to use the post's own category. Shown above the title, at the left" }),
    defineField({ name: 'date', title: 'Date', type: 'date', description: "On a blog post, leave empty to use the day it was published. Shown after the category" }),
    ...sectionFields(),
  ],
  preview: {
    select: { title: 'title', category: 'category' },
    prepare({ title, category }) {
      return { title: title || 'Article Header', subtitle: ['Article Header', category].filter(Boolean).join(', ') }
    },
  },
})
