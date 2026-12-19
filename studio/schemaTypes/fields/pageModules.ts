import { defineArrayMember } from 'sanity'

/**
 * W95 (WQ268, WQ272): every module a page can be built from, in the order an editor is offered them. A content page and
 * a blog post take the same list from here, so a module one can use the other can too.
 */
export const PAGE_MODULES = [
  defineArrayMember({ type: 'heroMedia' }),
  defineArrayMember({ type: 'pageHeader' }),
  defineArrayMember({ type: 'galleryCarousel' }),
  defineArrayMember({ type: 'galleryScroll' }),
  defineArrayMember({ type: 'featureGallery' }),
  defineArrayMember({ type: 'membershipFeature' }),
  defineArrayMember({ type: 'textBlock' }),
  defineArrayMember({ type: 'textList' }),
  defineArrayMember({ type: 'textMediaSticky' }),
  defineArrayMember({ type: 'textMediaSmoothie' }),
  defineArrayMember({ type: 'facilities' }),
  defineArrayMember({ type: 'addOnFeature' }),
  defineArrayMember({ type: 'backgroundScroll' }),
  defineArrayMember({ type: 'accordionList' }),
  defineArrayMember({ type: 'memberships' }),
  defineArrayMember({ type: 'sessionPasses' }),
  defineArrayMember({ type: 'upcomingEvents' }),
  defineArrayMember({ type: 'upSellRow' }),
  defineArrayMember({ type: 'address' }),
  defineArrayMember({ type: 'contactForm' }),
  defineArrayMember({ type: 'articleHeader' }),
  defineArrayMember({ type: 'articleCopy' }),
  defineArrayMember({ type: 'articleImage' }),
  defineArrayMember({ type: 'articleImagePair' }),
  defineArrayMember({ type: 'articleImageSplit' }),
  defineArrayMember({ type: 'sectionSpacer' }),
]
