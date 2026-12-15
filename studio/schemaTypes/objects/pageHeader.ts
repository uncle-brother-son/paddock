import { defineArrayMember, defineField, defineType } from 'sanity'
import { BlockElementIcon } from '@sanity/icons'
import { checkHeaderSmallMedia, type MediaValue } from '../../lib/checks'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: PageHeader (W80; Figma 05 Modules > Content, "PageHeader"). The page's title and its intro, side by
 * side (split) or one above the other (stacked), with up to two buttons. Its title is the page's heading (its h1).
 *
 * W95 (WQ269): it can have a large image under it (Figma's ArticleImage, Big=yes, as Our Story's top draws it) and a
 * small picture or video at the right, beside the intro, which stays in place while the large image scrolls past. They
 * are one module, so an editor can't separate them.
 */
export const pageHeader = defineType({
  name: 'pageHeader',
  title: 'Page Header',
  type: 'object',
  icon: BlockElementIcon,
  // A new header has neither picture: the media block's own default (Kind: Image) would ask for one.
  initialValue: { largeMedia: undefined, smallMedia: undefined },
  fieldsets: [sectionFieldset],
  fields: [
    defineField({
      name: 'title',
      title: 'Title',
      type: 'string',
      description: "The page's heading, in small capitals",
      validation: (rule) => rule.required(),
    }),
    defineField({ name: 'intro', title: 'Intro', type: 'leadText', description: 'The large text beside (or under) the title' }),
    defineField({
      name: 'layout',
      title: 'Layout',
      type: 'string',
      description: 'Split: the title on the left and the intro on the right. Stacked: the title above the intro. A phone shows both the same way. With a Large Image it is always stacked',
      options: {
        list: [
          { title: 'Split', value: 'split' },
          { title: 'Stacked', value: 'stacked' },
        ],
        layout: 'radio',
        direction: 'horizontal',
      },
      initialValue: 'split',
    }),
    defineField({
      name: 'buttons',
      title: 'Buttons',
      type: 'array',
      description: 'Up to two, under the intro',
      of: [defineArrayMember({ type: 'moduleButton' })],
      validation: (rule) => rule.max(2),
    }),
    defineField({
      name: 'largeMedia',
      title: 'Large Image',
      type: 'media',
      description: 'Optional. A large picture or video straight under the header, 3 by 2 (4 by 5 on a phone)',
    }),
    defineField({
      name: 'smallMedia',
      title: 'Small Image or Video',
      type: 'media',
      description: 'Optional, and only with a Large Image. Beside the intro, 4 by 5: it stays in place while the large image scrolls past. On a phone it is above the large image',
      validation: (rule) => rule.custom((value, context) => checkHeaderSmallMedia(value as MediaValue, (context.parent as { largeMedia?: MediaValue } | undefined)?.largeMedia)),
    }),
    ...sectionFields(),
  ],
  preview: {
    select: { title: 'title', layout: 'layout', kind: 'largeMedia.kind', image: 'largeMedia.image', poster: 'largeMedia.poster' },
    prepare({ title, layout, kind, image, poster }) {
      const large = kind === 'video' ? poster : image?.asset ? image : undefined
      const arrangement = large ? 'with a large image' : layout === 'stacked' ? 'stacked' : 'split'
      return { title: title || 'Page Header', subtitle: `Page Header, ${arrangement}`, ...(large ? { media: large } : {}) }
    },
  },
})
