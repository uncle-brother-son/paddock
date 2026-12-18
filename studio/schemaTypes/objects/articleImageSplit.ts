import { defineField, defineType } from 'sanity'
import { ImageIcon, InlineElementIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/** W117 (WQ404): a half with a blog post chosen shows the post, so its own fields are hidden while one is. */
const postChosen = ({ parent }: { parent?: { post?: unknown } }): boolean => Boolean(parent?.post)

/**
 * One half of an ArticleImageSplit: a picture or a video, and the message Figma's Media can carry over it (its "Show
 * Message"): a heading, a line and a button on a darkened picture. With no words there is no message.
 * W117 (WQ404): or a blog post, chosen by hand: its featured picture, its title and "Read more" to it.
 */
export const splitSide = defineType({
  name: 'splitSide',
  title: 'Image or Video with a message',
  type: 'object',
  icon: ImageIcon,
  fields: [
    defineField({
      name: 'post',
      title: 'Blog Post',
      type: 'reference',
      to: [{ type: 'blogPost' }],
      weak: true,
      description:
        "Optional. Shows the post's own picture, its title and a Read more button to it; the fields below are then not used, and hidden. Until the post is published (or if it is deleted), the fields below are shown on the site instead, and with none the module is hidden",
    }),
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown upright, 4 by 5. Not used when a blog post is chosen', hidden: postChosen }),
    defineField({ name: 'heading', title: 'Message Heading', type: 'string', description: 'Optional. With any words here or below, the picture is darkened and the words are drawn over its middle', hidden: postChosen }),
    defineField({ name: 'text', title: 'Message Text', type: 'text', rows: 2, description: 'Optional. A line under the heading', hidden: postChosen }),
    defineField({ name: 'button', title: 'Message Button', type: 'moduleButton', description: 'Optional. For example "Read more"', hidden: postChosen }),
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
  description: 'Two pictures or videos side by side, each with a message if you like, or a blog post you choose. Not needed at the end of a blog post: every post already ends with the previous and next posts',
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'left', title: 'Left', type: 'splitSide', description: 'On a phone, the first one' }),
    defineField({ name: 'right', title: 'Right', type: 'splitSide', description: 'On a phone, the second one' }),
    defineField({ name: 'padding', title: 'Space around them', type: 'boolean', description: 'Off: the two meet, edge to edge. On: space at the sides and between them, with rounded corners', initialValue: false }),
    ...sectionFields(),
  ],
  preview: {
    select: {
      left: 'left.heading',
      right: 'right.heading',
      leftPost: 'left.post.title',
      rightPost: 'right.post.title',
      kind: 'left.media.kind',
      image: 'left.media.image',
      poster: 'left.media.poster',
    },
    prepare({ left, right, leftPost, rightPost, kind, image, poster }) {
      return {
        title: [leftPost ?? left, rightPost ?? right].filter(Boolean).join(' · ') || 'Article Image Split',
        subtitle: 'Article Image Split',
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
