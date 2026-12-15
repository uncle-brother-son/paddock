import { defineField, defineType } from 'sanity'
import { ImageIcon } from '@sanity/icons'
import { sectionFields, sectionFieldset } from '../fields/sectionSettings'

/**
 * A page module: ArticleImage (W95; Figma "ArticleImage", Big=no): one picture or video, 3 by 2, at the right or the
 * left of the page. It has no space of its own above or below. (Figma's Big=yes is the Page Header's Large Image.)
 */
export const articleImage = defineType({
  name: 'articleImage',
  title: 'Article Image',
  type: 'object',
  icon: ImageIcon,
  fieldsets: [sectionFieldset],
  fields: [
    defineField({ name: 'media', title: 'Image or Video', type: 'media', description: 'Shown landscape, 3 by 2' }),
    defineField({ name: 'flip', title: 'Flip', type: 'boolean', description: 'Off: at the right of the page. On: at the left. A phone shows it the whole width either way', initialValue: false }),
    ...sectionFields(),
  ],
  preview: {
    select: { kind: 'media.kind', alt: 'media.image.alt', description: 'media.videoDescription', image: 'media.image', poster: 'media.poster', flip: 'flip' },
    prepare({ kind, alt, description, image, poster, flip }) {
      return {
        title: (kind === 'video' ? description : alt) || 'Article Image',
        subtitle: `Article Image, ${flip ? 'left' : 'right'}`,
        media: kind === 'video' ? poster : image,
      }
    },
  },
})
