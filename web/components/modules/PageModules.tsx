import type { ReactNode } from 'react'

import type { PostArticle } from '@/lib/blog/listing'
import { EVENTS_LIST_ID } from '@/lib/events/event'
import {
  articleCopyContent,
  articleHeaderContent,
  articleImageContent,
  articleImagePairContent,
  articleImageSplitContent,
  type ArticleCopyContent,
  type ArticleHeaderContent,
  type ArticleImageContent,
  type ArticleImagePairContent,
  type ArticleImageSplitContent,
} from '@/lib/modules/article'
import {
  accordionListContent,
  addOnFeatureContent,
  backgroundScrollContent,
  facilitiesContent,
  featureGalleryContent,
  galleryCarouselContent,
  galleryScrollContent,
  membershipFeatureContent,
  pageHeaderContent,
  sectionSettings,
  textBlockContent,
  textListContent,
  textMediaSmoothieContent,
  textMediaStickyContent,
  upSellRowContent,
  type AccordionListContent,
  type AddOnFeatureContent,
  type BackgroundScrollContent,
  type FacilitiesContent,
  type FeatureGalleryContent,
  type GalleryCarouselContent,
  type GalleryScrollContent,
  type MembershipFeatureSettings,
  type PageHeaderContent,
  type TextBlockContent,
  type TextListContent,
  type TextMediaSmoothieContent,
  type TextMediaStickyContent,
  type UpSellRowSettings,
} from '@/lib/modules/content'
import { heroMediaContent, type HeroMediaContent } from '@/lib/modules/hero-media'
import { inPageColour, type PageColourName } from '@/lib/modules/page-colour'
import { DEFAULT_SECTION_IDS, themeOf, type SectionSettings } from '@/lib/modules/section'
import type { PageModule, RichText } from '@/lib/sanity/schemas'

import { AccordionList } from './content/AccordionList'
import { AddOnFeature } from './content/AddOnFeature'
import { ArticleCopy } from './content/ArticleCopy'
import { ArticleHeader } from './content/ArticleHeader'
import { ArticleImage } from './content/ArticleImage'
import { ArticleImagePair } from './content/ArticleImagePair'
import { ArticleImageSplit } from './content/ArticleImageSplit'
import { BackgroundScroll } from './content/BackgroundScroll'
import { Facilities } from './content/Facilities'
import { FeatureGallery } from './content/FeatureGallery'
import { GalleryCarousel } from './content/GalleryCarousel'
import { GalleryScroll } from './content/GalleryScroll'
import { HeroMedia } from './content/HeroMedia'
import { PageHeader } from './content/PageHeader'
import { SectionSpacer } from './content/SectionSpacer'
import { TextBlock } from './content/TextBlock'
import { TextList } from './content/TextList'
import { TextMediaSmoothie } from './content/TextMediaSmoothie'
import { TextMediaSticky } from './content/TextMediaSticky'
import { AddressModule } from './AddressModule'
import { MembershipFeatureModule } from './MembershipFeatureModule'
import { MembershipsModule, SessionPassesModule } from './MembershipsModule'
import { ContactFormModule } from './ContactFormModule'
import { PageColour } from './PageColour'
import { PageTheme } from './PageTheme'
import { UpcomingEventsModule } from './UpcomingEventsModule'
import { UpSellRowModule } from './UpSellRowModule'

/** A module as it is drawn, or left out: each kind with what its component takes. */
type Shown = { key: string } & (
  | { kind: 'hero'; hero: HeroMediaContent; section: SectionSettings }
  | { kind: 'events'; events: { heading: string | null }; section: SectionSettings }
  | { kind: 'pageHeader'; content: PageHeaderContent }
  | { kind: 'gallery'; content: GalleryCarouselContent }
  | { kind: 'accordions'; content: AccordionListContent }
  | { kind: 'sticky'; content: TextMediaStickyContent }
  | { kind: 'text'; content: TextBlockContent }
  | { kind: 'textList'; content: TextListContent }
  | { kind: 'spacer'; section: SectionSettings }
  | { kind: 'memberships'; heading: string | null; note: RichText; section: SectionSettings }
  | { kind: 'passes'; heading: string | null; section: SectionSettings }
  | { kind: 'galleryScroll'; content: GalleryScrollContent }
  | { kind: 'smoothie'; content: TextMediaSmoothieContent }
  | { kind: 'articleHeader'; content: ArticleHeaderContent }
  | { kind: 'articleCopy'; content: ArticleCopyContent }
  | { kind: 'articleImage'; content: ArticleImageContent }
  | { kind: 'articleImagePair'; content: ArticleImagePairContent }
  | { kind: 'articleImageSplit'; content: ArticleImageSplitContent }
  | { kind: 'facilities'; content: FacilitiesContent }
  | { kind: 'addOnFeature'; content: AddOnFeatureContent }
  | { kind: 'backgroundScroll'; content: BackgroundScrollContent }
  | { kind: 'featureGallery'; content: FeatureGalleryContent }
  | { kind: 'contactForm'; section: SectionSettings }
  | { kind: 'membershipFeature'; content: MembershipFeatureSettings }
  | { kind: 'upSellRow'; content: UpSellRowSettings }
  | { kind: 'address'; heading: string | null; section: SectionSettings }
)

/** What a module is on the page, or nothing: a module with nothing to show yet takes no room. `post`: the blog post it is on. */
function shownOf(module: PageModule, post: PostArticle | null): Shown[] {
  const { key } = module
  switch (module.type) {
    case 'heroMedia': {
      const hero = heroMediaContent(module)
      return hero ? [{ key, kind: 'hero', hero, section: sectionSettings(module) }] : []
    }
    case 'upcomingEvents':
      return [{ key, kind: 'events', events: { heading: module.heading }, section: sectionSettings(module) }]
    case 'pageHeader': {
      const content = pageHeaderContent(module)
      return content ? [{ key, kind: 'pageHeader', content }] : []
    }
    case 'galleryCarousel': {
      const content = galleryCarouselContent(module)
      return content ? [{ key, kind: 'gallery', content }] : []
    }
    case 'accordionList': {
      const content = accordionListContent(module)
      return content ? [{ key, kind: 'accordions', content }] : []
    }
    case 'textMediaSticky': {
      const content = textMediaStickyContent(module)
      return content ? [{ key, kind: 'sticky', content }] : []
    }
    case 'textBlock': {
      const content = textBlockContent(module)
      return content ? [{ key, kind: 'text', content }] : []
    }
    case 'textList': {
      const content = textListContent(module)
      return content ? [{ key, kind: 'textList', content }] : []
    }
    case 'sectionSpacer':
      return [{ key, kind: 'spacer', section: sectionSettings(module) }]
    case 'memberships':
      // Every theme, as drawn (WQ91: Wayne accepts the muted words on Mud at 3.55:1).
      return [{ key, kind: 'memberships', heading: module.heading, note: module.note, section: sectionSettings(module) }]
    case 'sessionPasses':
      return [{ key, kind: 'passes', heading: module.heading, section: sectionSettings(module) }]
    case 'galleryScroll': {
      const content = galleryScrollContent(module)
      return content ? [{ key, kind: 'galleryScroll', content }] : []
    }
    case 'textMediaSmoothie': {
      const content = textMediaSmoothieContent(module)
      return content ? [{ key, kind: 'smoothie', content }] : []
    }
    case 'articleHeader': {
      const content = articleHeaderContent(module, post)
      return content ? [{ key, kind: 'articleHeader', content }] : []
    }
    case 'articleCopy': {
      const content = articleCopyContent(module)
      return content ? [{ key, kind: 'articleCopy', content }] : []
    }
    case 'articleImage': {
      const content = articleImageContent(module)
      return content ? [{ key, kind: 'articleImage', content }] : []
    }
    case 'articleImagePair': {
      const content = articleImagePairContent(module)
      return content ? [{ key, kind: 'articleImagePair', content }] : []
    }
    case 'articleImageSplit': {
      const content = articleImageSplitContent(module)
      return content ? [{ key, kind: 'articleImageSplit', content }] : []
    }
    case 'facilities': {
      const content = facilitiesContent(module)
      return content ? [{ key, kind: 'facilities', content }] : []
    }
    case 'addOnFeature': {
      const content = addOnFeatureContent(module)
      return content ? [{ key, kind: 'addOnFeature', content }] : []
    }
    case 'backgroundScroll': {
      const content = backgroundScrollContent(module)
      return content ? [{ key, kind: 'backgroundScroll', content }] : []
    }
    case 'featureGallery': {
      const content = featureGalleryContent(module)
      return content ? [{ key, kind: 'featureGallery', content }] : []
    }
    case 'contactForm':
      return [{ key, kind: 'contactForm', section: sectionSettings(module) }]
    case 'membershipFeature': {
      const content = membershipFeatureContent(module)
      return content ? [{ key, kind: 'membershipFeature', content }] : []
    }
    case 'upSellRow':
      return [{ key, kind: 'upSellRow', content: upSellRowContent(module) }]
    case 'address':
      return [{ key, kind: 'address', heading: module.heading?.trim() || null, section: sectionSettings(module) }]
  }
}

/** The theme a module's section carries for the page's fade (WQ87): a HeroMedia's is its own and takes no part. */
const pageThemeOf = (one: Shown) => (one.kind === 'hero' ? null : themeOf('content' in one ? one.content.theme : one.section.theme))

/**
 * A page's modules, top to bottom, as an editor ordered them in Sanity (W73b). Each kind of module has its own
 * component here: HeroMedia, the Upcoming Events list (W75), W80's content modules (PageHeader, GalleryCarousel,
 * AccordionList, TextMediaSticky, TextBlock, SectionSpacer), W81's Memberships and SessionPasses, W95's
 * GalleryScroll, TextMediaSmoothie and article modules, W98's Facilities, AddOnFeature and BackgroundScroll, W100's
 * FeatureGallery, W102's ContactForm, W116's MembershipFeature, UpSellRow and Address, and W119's TextList. A module with nothing to show yet takes no room: a HeroMedia with no picture or video, an events list
 * with no upcoming event, a text module with no words, a Memberships or SessionPasses module with no card on sale.
 *
 * Every module's section has its Section ID as its id, when an editor gave it one (WQ83). The page's first events
 * list with none of its own carries the id `events`, for a link to that section (an Event page's "All Events" goes to
 * the events list's own page, /events, since W95). W81: in the same way the page's first Memberships module is `memberships` and its first
 * SessionPasses module `passes` (`DEFAULT_SECTION_IDS`), which is where PageHeader's two buttons go.
 *
 * `heading` is the page's one h1. The page's first PageHeader or ArticleHeader with a title draws it: that title is the
 * h1 (a later one's is an h2). On a page with none it is there for screen readers and search engines only, and changes
 * nothing on screen: inside the first hero when the page starts with one, so the hero stays the page's first section
 * (the header takes its mode from it).
 *
 * WQ87, WQ299: when a module has a theme, `PageTheme` watches the page, and the whole page goes to the theme of the
 * section at the middle of the window. W95b (WQ273): a page with a `colour` of its own is that colour throughout, its
 * header and footer included (`PageColour`), so no section's theme is used and nothing fades.
 *
 * W93b (WQ236): the module after a HeroMedia slides up over it. Nothing is said here: the modules are drawn one
 * after the other with nothing round them, so each is a sibling of the hero before it, and the stylesheet goes by
 * that (app/globals.css: a hero with a module after it has room to hold in, and every module after a hero is drawn
 * over it and painted). Never wrap a module, or the modules, in an element of their own.
 *
 * W95 (WQ272): a blog post is built from the same modules. `post`: its own title, category and date, which its
 * ArticleHeader shows where the editor typed none there. Left out on a content page.
 *
 * W97 (WQ288): `foot`, a blog post's previous and next posts, is drawn after its modules as one more of them (so a
 * hero that ends the post has a module to go under, as any other).
 */
export function PageModules({ modules, heading, colour = 'light', post = null, foot = null }: { modules: PageModule[]; heading: string; colour?: PageColourName; post?: PostArticle | null; foot?: ArticleImageSplitContent | null }) {
  const shown = inPageColour(modules, colour).flatMap((module) => shownOf(module, post))
  if (foot) shown.push({ key: 'post-neighbours', kind: 'articleImageSplit', content: foot })
  const firstEvents = shown.findIndex((one) => one.kind === 'events')
  const firstMemberships = shown.findIndex((one) => one.kind === 'memberships')
  const firstPasses = shown.findIndex((one) => one.kind === 'passes')
  const titled = shown.findIndex((one) => (one.kind === 'pageHeader' || one.kind === 'articleHeader') && one.content.title !== null)
  const h1 = titled < 0 ? <h1 className="sr-only">{heading}</h1> : null
  const startsWithHero = shown[0]?.kind === 'hero'
  const draw = (one: Shown, index: number): ReactNode => {
    switch (one.kind) {
      case 'hero':
        return (
          // Only the first thing on the page loads ahead of everything else: a hero further down waits until it is near.
          <HeroMedia key={one.key} {...one.hero} {...one.section} priority={index === 0}>
            {index === 0 ? h1 : null}
          </HeroMedia>
        )
      case 'events':
        return <UpcomingEventsModule key={one.key} heading={one.events.heading} theme={one.section.theme} id={one.section.sectionId ?? (index === firstEvents ? EVENTS_LIST_ID : null)} />
      case 'pageHeader':
        return <PageHeader key={one.key} {...one.content} headingLevel={index === titled ? 1 : 2} />
      case 'gallery':
        return <GalleryCarousel key={one.key} {...one.content} />
      case 'accordions':
        return <AccordionList key={one.key} {...one.content} />
      case 'sticky':
        return <TextMediaSticky key={one.key} {...one.content} />
      case 'text':
        return <TextBlock key={one.key} {...one.content} />
      case 'textList':
        return <TextList key={one.key} {...one.content} />
      case 'spacer':
        return <SectionSpacer key={one.key} {...one.section} />
      case 'memberships':
        return (
          <MembershipsModule
            key={one.key}
            heading={one.heading}
            note={one.note}
            theme={one.section.theme}
            sectionId={one.section.sectionId ?? (index === firstMemberships ? DEFAULT_SECTION_IDS.memberships : null)}
          />
        )
      case 'passes':
        return <SessionPassesModule key={one.key} heading={one.heading} theme={one.section.theme} sectionId={one.section.sectionId ?? (index === firstPasses ? DEFAULT_SECTION_IDS.sessionPasses : null)} />
      case 'galleryScroll':
        return <GalleryScroll key={one.key} {...one.content} />
      case 'smoothie':
        return <TextMediaSmoothie key={one.key} {...one.content} />
      case 'articleHeader':
        return <ArticleHeader key={one.key} {...one.content} headingLevel={index === titled ? 1 : 2} />
      case 'articleCopy':
        return <ArticleCopy key={one.key} {...one.content} />
      case 'articleImage':
        return <ArticleImage key={one.key} {...one.content} />
      case 'articleImagePair':
        return <ArticleImagePair key={one.key} {...one.content} />
      case 'articleImageSplit':
        return <ArticleImageSplit key={one.key} {...one.content} />
      case 'facilities':
        return <Facilities key={one.key} {...one.content} />
      case 'addOnFeature':
        return <AddOnFeature key={one.key} {...one.content} />
      case 'backgroundScroll':
        return <BackgroundScroll key={one.key} {...one.content} />
      case 'featureGallery':
        return <FeatureGallery key={one.key} {...one.content} />
      case 'contactForm':
        return <ContactFormModule key={one.key} {...one.section} />
      case 'membershipFeature':
        return <MembershipFeatureModule key={one.key} {...one.content} />
      case 'upSellRow':
        return <UpSellRowModule key={one.key} {...one.content} />
      case 'address':
        return <AddressModule key={one.key} heading={one.heading} {...one.section} />
    }
  }
  return (
    <>
      {startsWithHero ? null : h1}
      {shown.map(draw)}
      {shown.some((one) => pageThemeOf(one) !== null) ? <PageTheme /> : null}
      {colour === 'light' ? null : <PageColour colour={colour} />}
    </>
  )
}
