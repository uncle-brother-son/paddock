import { serviceType } from './serviceType'
import { product } from './product'
import { addon } from './addon'
import { membershipPlan } from './membershipPlan'
import { membershipCard, planBenefit } from './membershipCard'
import { sessionPassType } from './sessionPassType'
import { sessionPassCard } from './sessionPassCard'
import { giftCardType } from './giftCardType'
import { event } from './event'
import { productCategory } from './productCategory'
import { productFamily } from './productFamily'
import { sizeGuide } from './sizeGuide'
import { contentPage } from './contentPage'
import { infoPage } from './infoPage'
import { blogCategory } from './blogCategory'
import { blogPost } from './blogPost'
import { blogSettings } from './blogSettings'
import { siteSettings } from './siteSettings'
import { navigation } from './navigation'
import { shopSettings } from './shopSettings'
import { eventsSettings } from './eventsSettings'
import { accordionItem, accordionList } from './objects/accordionList'
import { addressModule } from './objects/address'
import { addOnFeature } from './objects/addOnFeature'
import { articleCopy, articleText } from './objects/articleCopy'
import { articleHeader } from './objects/articleHeader'
import { articleImage } from './objects/articleImage'
import { articleImagePair } from './objects/articleImagePair'
import { articleImageSplit, splitSide } from './objects/articleImageSplit'
import { backgroundScroll } from './objects/backgroundScroll'
import { contactForm } from './objects/contactForm'
import { facilities, facilityRow } from './objects/facilities'
import { featuredCard, featureGallery } from './objects/featureGallery'
import { galleryCarousel } from './objects/galleryCarousel'
import { galleryScroll, galleryScrollItem } from './objects/galleryScroll'
import { heroMedia } from './objects/heroMedia'
import { infoSection, infoSectionText } from './objects/infoSection'
import { leadText } from './objects/leadText'
import { linkTo } from './objects/linkTo'
import { media } from './objects/media'
import { membershipFeature } from './objects/membershipFeature'
import { memberships } from './objects/memberships'
import { moduleButton } from './objects/moduleButton'
import { navLink } from './objects/navLink'
import { pageHeader } from './objects/pageHeader'
import { picture } from './objects/picture'
import { richText } from './objects/richText'
import { sectionSpacer } from './objects/sectionSpacer'
import { seo } from './objects/seo'
import { sessionPasses } from './objects/sessionPasses'
import { textBlock } from './objects/textBlock'
import { textList } from './objects/textList'
import { textMediaSmoothie } from './objects/textMediaSmoothie'
import { textMediaSticky } from './objects/textMediaSticky'
import { upcomingEvents } from './objects/upcomingEvents'
import { upSellRow } from './objects/upSellRow'

export const schemaTypes = [
  // Catalog types (sync to Supabase via webhook)
  serviceType,
  product,
  addon,
  membershipPlan,
  sessionPassType,
  giftCardType,
  event,
  // A product's category: a row of its own through the webhook (W72a)
  productCategory,

  // Content types (Sanity-only)
  contentPage,
  infoPage,
  blogPost,
  // W95: a post's category
  blogCategory,
  productFamily,
  sizeGuide,
  // W81 (WQ84): the cards the site shows for the memberships and the passes. The webhook reads neither.
  membershipCard,
  sessionPassCard,

  // Single documents (Sanity-only): one of each, see structure.ts
  siteSettings,
  navigation,
  shopSettings,
  eventsSettings,
  blogSettings,

  // Building blocks
  picture,
  media,
  richText,
  seo,
  linkTo,
  navLink,
  leadText,
  moduleButton,
  planBenefit,
  // W90c2 (WQ157): an info page's sections
  infoSectionText,
  infoSection,

  // A page's modules (05 Modules > Content)
  heroMedia,
  upcomingEvents,
  pageHeader,
  galleryCarousel,
  accordionItem,
  accordionList,
  textMediaSticky,
  textBlock,
  sectionSpacer,
  // 05 Modules > Content, W81
  memberships,
  sessionPasses,
  // 05 Modules > Content, W95
  galleryScrollItem,
  galleryScroll,
  textMediaSmoothie,
  articleHeader,
  articleText,
  articleCopy,
  articleImage,
  articleImagePair,
  splitSide,
  articleImageSplit,
  // 05 Modules > Content, W98
  facilityRow,
  facilities,
  addOnFeature,
  backgroundScroll,
  // 05 Modules > Content, W100
  featuredCard,
  featureGallery,
  // W102: the Contact page's form
  contactForm,
  // W116: the home page's modules
  membershipFeature,
  upSellRow,
  addressModule,
  // W119
  textList,
]
