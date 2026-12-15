import { defineField, defineType } from 'sanity'
import { ImageIcon, InlineElementIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * One half of an ArticleImageSplit: a picture or a video, and the message Figma's Media can carry over it (its "Show
 * Message"): a heading, a line and a button on a darkened picture. With no words there is no message.
 */
export const splitSide = defineType({
  name: 'splitSide',
  title: 'Image or Video with a message',
  type: 'object',
  icon: ImageIcon,
  fields: [
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown upright, 4 by 5' }),
    defineField({ name: 'heading', title: 'Message Heading', type: 'string', description: 'Optional. With any words here or below, the picture is darkened and the words are drawn over its middle' }),
    defineField({ name: 'text', title: 'Message Text', type: 'text', rows: 2, description: 'Optional. A line under the heading' }),
    defineField({ name: 'button', title: 'Message Button', type: 'moduleButton', description: 'Optional. For example "Read more"' }),
  ],
})

/**
 * A page module: ArticleImageSplit (W95; Figma "ArticleImageSplit"): two upright pictures or videos side by side (one
 * above the other on a phone), edge to edge or with space round them.
 */
export const articleImageSplit = defineType({
  name: 'articleImageSplit',
  title: 'Article Image Split',
  type: 'object',
  icon: InlineElementIcon,
  // W97 (WQ288): the site draws those itself (web/lib/blog/neighbours.ts).
  description: 'Two pictures or videos side by side, each with a message if you like. Not needed at the end of a blog post: every post already ends with the previous and next posts',
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'left', title: 'Left', type: 'splitSide', description: 'On a phone, the first one' }),
    defineField({ name: 'right', title: 'Right', type: 'splitSide', description: 'On a phone, the second one' }),
    defineField({ name: 'padding', title: 'Space around them', type: 'boolean', description: 'Off: the two meet, edge to edge. On: space at the sides and between them, with rounded corners', initialValue: false }),
    ...sectionFields(),
  ],
  preview: {
    select: { left: 'left.heading', right: 'right.heading', kind: 'left.media.kind', image: 'left.media.image', poster: 'left.media.poster' },
    prepare({ left, right, kind, image, poster }) {
      return {
        title: [left, right].filter(Boolean).join(' · ') || 'Article Image Split',
        subtitle: 'Article Image Split',
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
