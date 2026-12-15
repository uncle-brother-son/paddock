import type { FeatureGalleryContent, FeaturedCardContent } from '@/lib/modules/content'

import { samplePicture } from './sample-media'

// For the stories only (W100): the words of Figma's FeatureGallery (1978:51583) as the Homepage has it (1978:51670), and
// pictures drawn on the spot, 3 by 2 for a desktop and 2 by 3 for a phone.

export const featuredCard = (key: string, name: string | null, href: string | null = null): FeaturedCardContent => ({
  key,
  name,
  href,
  picture: { desktop: samplePicture(600, 400).desktop, mobile: samplePicture(400, 600).mobile, alt: `A picture of ${name ?? key}` },
  video: null,
})

/** The first is the one in the middle: in this order the row stands as Figma draws it, The Cafe at the left. */
export const FEATURED_CARDS = [featuredCard('sauna', 'Finnish Sauna', '/the-experience'), featuredCard('plunges', 'The Cold Plunges', '/the-experience'), featuredCard('cafe', 'The Cafe')]

export const OUR_FACILITIES: FeatureGalleryContent = {
  heading: 'Our Facilities',
  cards: FEATURED_CARDS,
  button: { text: 'Find out more', href: '/the-experience' },
  theme: null,
  sectionId: null,
}
