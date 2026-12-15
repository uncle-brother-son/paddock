import { defineField, defineType } from 'sanity'
import { DocumentTextIcon } from '@sanity/icons'
import { checkSlug } from '../lib/checks'
import { isSlugFree } from '../lib/slugs'
import { PAGE_MODULES } from './fields/pageModules'
import { previousSlugs } from './fields/previousSlugs'
import { NO_SEO_AT_FIRST } from './objects/seo'

// A blog post at /blog/[slug] (W95, WQ272): built from modules as a page is, starting with an Article Header, which
// shows this post's own title, category and date. The title, excerpt, category, date and featured picture are its card
// on the blog's list, and what is shown when it is shared.
export const blogPost = defineType({
  name: 'blogPost',
  title: 'Blog Post',
  type: 'document',
  icon: DocumentTextIcon,
  initialValue: { modules: [{ _type: 'articleHeader' }], ...NO_SEO_AT_FIRST },
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'slug',
      title: 'Slug',
      type: 'slug',
      description: "The post's address, after /blog/",
      options: { source: 'title', maxLength: 96, isUnique: isSlugFree },
      validation: (rule) => rule.required().custom((slug) => checkSlug(slug?.current, 'post')),
    }),
    previousSlugs,
    defineField({
      name: 'category',
      title: 'Category',
      type: 'reference',
      to: [{ type: 'blogCategory' }],
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'publishedAt',
      title: 'Published At',
      type: 'datetime',
      description: 'The date shown on the post, and its place in the list. The post is on the site as soon as it is published, whatever this says',
      initialValue: () => new Date().toISOString(),
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'excerpt',
      title: 'Excerpt',
      type: 'text',
      rows: 3,
      description: "A short summary: on its card in the blog's list, and in search results when the SEO description is empty",
      validation: (rule) => rule.required().max(200),
    }),
    // W82 (WQ90): the one media block (WQ43): a picture, or a video with its poster. A picture keeps its Alt Text (or
    // Decorative); a video's Description describes it.
    defineField({
      name: 'featuredImage',
      title: 'Featured Image or Video',
      type: 'media',
      description: "On its card in the blog's list (4 by 5; a video shows its poster), and when the post is shared. It is not drawn on the post itself: add a module for that",
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'modules',
      title: 'Modules',
      type: 'array',
      description: 'The post, top to bottom. An empty Article Header shows the title, category and date above. The site adds the previous and next posts at the end, so no Article Image Split is needed for them',
      of: PAGE_MODULES,
    }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
  orderings: [{ title: 'Newest', name: 'publishedAt', by: [{ field: 'publishedAt', direction: 'desc' }] }],
  preview: {
    select: {
      title: 'title',
      subtitle: 'publishedAt',
      kind: 'featuredImage.kind',
      image: 'featuredImage.image',
      poster: 'featuredImage.poster',
    },
    prepare({ title, subtitle, kind, image, poster }) {
      return {
        title,
        subtitle: subtitle ? new Date(subtitle).toLocaleDateString() : 'No date',
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
