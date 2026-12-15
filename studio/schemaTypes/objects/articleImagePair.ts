import { defineField, defineType } from 'sanity'
import { SplitVerticalIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: ArticleImagePair (W95; Figma "ArticleImagePair"): a large upright picture or video and, when there is
 * one, a small one beside it that stays in place while the large one scrolls past. No space of its own above or below.
 */
export const articleImagePair = defineType({
  name: 'articleImagePair',
  title: 'Article Image Pair',
  type: 'object',
  icon: SplitVerticalIcon,
  // A new pair has no small picture: the media block's own default (Kind: Image) would ask for one.
  initialValue: { smallMedia: undefined },
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'largeMedia', title: 'Large Image or Video', type: 'media', description: 'Shown upright, 4 by 5' }),
    defineField({ name: 'smallMedia', title: 'Small Image or Video', type: 'media', description: 'Optional. Shown upright, 4 by 5: it stays in place while the large one scrolls past' }),
    defineField({ name: 'flip', title: 'Flip', type: 'boolean', description: 'Off: the large one on the left, the small one on the right. On: the other way round', initialValue: false }),
    ...sectionFields(),
  ],
  preview: {
    select: { kind: 'largeMedia.kind', alt: 'largeMedia.image.alt', description: 'largeMedia.videoDescription', image: 'largeMedia.image', poster: 'largeMedia.poster', flip: 'flip' },
    prepare({ kind, alt, description, image, poster, flip }) {
      return {
        title: (kind === 'video' ? description : alt) || 'Article Image Pair',
        subtitle: `Article Image Pair${flip ? ', flipped' : ''}`,
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
