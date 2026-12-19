import { sizedImage } from '@/lib/sanity/image'
import { linkHref } from '@/lib/sanity/links'
import { stillOf, videoOf, type ScreenVideo } from '@/lib/sanity/media'
import type {
  AccordionListModule,
  AddOnFeatureModule,
  BackgroundScrollModule,
  FacilitiesModule,
  FeatureGalleryModule,
  GalleryCarouselModule,
  GalleryScrollModule,
  Media,
  MembershipFeatureModule,
  ModuleButtonLink,
  PageHeaderModule,
  PageModule,
  Picture,
  RichText,
  TextBlockModule,
  TextListModule,
  TextMediaSmoothieModule,
  TextMediaStickyModule,
  UpSellRowModule,
} from '@/lib/sanity/schemas'

import { HERO_RATIO, type HeroMediaPicture } from './hero-media'
import { sectionIdOf, type SectionSettings } from './section'

// W80: what the content modules show (PageHeader, GalleryCarousel, AccordionList, TextMediaSticky, TextBlock), made
// from Sanity's answer. Nothing here reads Sanity. A module with nothing to show is null: it takes no room. W95:
// TextMediaSmoothie and GalleryScroll too; the article modules are in ./article.ts. W98: Facilities, AddOnFeature and
// BackgroundScroll. W100: FeatureGallery. W116: what an editor sets on MembershipFeature and on UpSellRow as a page module
// (their cards are read where they are drawn: components/modules/). W119: TextList.

/** What a module's section is given (WQ81, WQ83): its theme, and its id when it is one. */
export const sectionSettings = (module: Pick<PageModule, 'theme' | 'sectionId'>): SectionSettings => ({ theme: module.theme, sectionId: sectionIdOf(module.sectionId) })

/** A module's button: its words and where it goes. */
export type ModuleButton = { text: string; href: string }

/** A button as the site draws it, or null: none, or one whose page or event isn't published (WQ24: it is hidden). */
export function moduleButton(button: ModuleButtonLink | null): ModuleButton | null {
  if (!button || !button.text.trim()) return null
  const href = linkHref(button.link)
  return href ? { text: button.text.trim(), href } : null
}

/** A run of a paragraph's words: plain (`href` null) or a link. */
export type ParagraphPart = { key: string; text: string; href: string | null }

/**
 * One paragraph of a module's large text: its words, and, when it holds a link, its words in parts (each run of
 * plain words or of a link's words, in order, together the same words as `text`).
 */
export type Paragraph = { key: string; text: string; parts?: ParagraphPart[] }

/**
 * A module's large text (the Studio's Large Text) as paragraphs. WQ89 (Wayne, 27 Nov): paragraphs and links only.
 * A link to a page that isn't published is plain words (WQ24); a paragraph with no words is left out.
 */
export function paragraphsOf(text: RichText): Paragraph[] {
  return text.flatMap((block) => {
    const parts = block.children.map((span): ParagraphPart => {
      const link = span.marks.map((mark) => block.markDefs.find((definition) => definition._key === mark)?.link).find(Boolean)
      return { key: span._key, text: span.text, href: link ? linkHref(link) : null }
    })
    // The paragraph's words with no space at either end, as before links: spaces are taken off the start of the first
    // parts and the end of the last ones until words are reached, and a part left with no words goes.
    for (const part of parts) {
      part.text = part.text.trimStart()
      if (part.text) break
    }
    for (const part of [...parts].reverse()) {
      part.text = part.text.trimEnd()
      if (part.text) break
    }
    const trimmed = parts.filter((part) => part.text !== '')
    const words = trimmed.map((part) => part.text).join('')
    if (!words) return []
    return trimmed.some((part) => part.href) ? [{ key: block._key, text: words, parts: trimmed }] : [{ key: block._key, text: words }]
  })
}

/** Figma's Ratio=4:5: the shape of most of the modules' pictures. */
export const UPRIGHT_RATIO = 4 / 5

/** The widths a module's picture is offered at, for both of Figma's frames and wider and sharper screens. The first is the plain `src`. */
const MEDIA_WIDTHS = [720, 360, 480, 1080, 1440, 1920] as const

/** A module's picture (or a video's poster) cut to its shape on each width of screen, and the video. */
export type ModulePicture = { picture: HeroMediaPicture; video: ScreenVideo | null }

/** W95: a module's picture or video in the shape (width over height) it is drawn in from 768px, and below it when that is another. */
export function moduleMedia(media: Media, desktop: number, mobile: number = desktop): ModulePicture {
  const still = stillOf(media)
  return {
    picture: { desktop: sizedImage(still.wide, desktop, MEDIA_WIDTHS), mobile: sizedImage(still.phone, mobile, MEDIA_WIDTHS), alt: still.alt },
    video: videoOf(media),
  }
}

/** PageHeader draws two buttons at most (Figma: Show Button 1, Show Button 2). */
export const PAGE_HEADER_BUTTONS = 2

export type PageHeaderContent = SectionSettings & {
  title: string | null
  intro: Paragraph[]
  layout: PageHeaderModule['layout']
  buttons: Array<ModuleButton & { key: string }>
  /** W95 (WQ269): the large image under the header (Figma's ArticleImage, Big=yes); a header with none says nothing of it. */
  largeMedia?: ModulePicture | null
  /** The small one beside the intro, which sticks while the large one scrolls past: only ever with a large one. */
  smallMedia?: ModulePicture | null
}

/** Figma's ArticleImage, Big=yes: the large image is 3 by 2 on a desktop (1011 by 674) and 4 by 5 on a phone (390 by 488). */
const LARGE_IMAGE_RATIO = { desktop: 3 / 2, mobile: UPRIGHT_RATIO } as const

export function pageHeaderContent(module: PageHeaderModule): PageHeaderContent | null {
  const title = module.title?.trim() || null
  const intro = paragraphsOf(module.intro)
  const buttons = module.buttons
    .flatMap((button) => {
      const drawn = moduleButton(button)
      return drawn ? [{ ...drawn, key: button.key }] : []
    })
    .slice(0, PAGE_HEADER_BUTTONS)
  const large = module.largeMedia ? moduleMedia(module.largeMedia, LARGE_IMAGE_RATIO.desktop, LARGE_IMAGE_RATIO.mobile) : null
  if (!title && intro.length === 0 && buttons.length === 0 && !large) return null
  const header = { ...sectionSettings(module), title, intro, layout: module.layout, buttons }
  // With a large image the header is the stacked one, the only one Figma draws it under: a split intro would lie
  // beneath the small picture.
  return large ? { ...header, layout: 'stacked', largeMedia: large, smallMedia: module.smallMedia ? moduleMedia(module.smallMedia, UPRIGHT_RATIO) : null } : header
}

/** A picture's own shape, width over height, after the editor's crop. */
export function shapeOf(picture: Picture): number {
  const crop = picture.crop ?? { top: 0, bottom: 0, left: 0, right: 0 }
  const width = picture.width * (1 - crop.left - crop.right)
  const height = picture.height * (1 - crop.top - crop.bottom)
  return width > 0 && height > 0 ? width / height : 1
}

/**
 * The widths a carousel's picture is offered at: Figma's 297 to 523 across its two frames, and wider and sharper
 * screens (WQ89 amended: every picture is 7 or 9 columns wide again, whatever its shape, so none needs more).
 */
const CAROUSEL_WIDTHS = [480, 360, 720, 1080, 1440] as const

/**
 * One picture or video of a GalleryCarousel (WQ82): it keeps its own shape. `shape` is width over height on each
 * width of screen: a video with a poster of its own for phones (WQ35) has that poster's shape there.
 */
export type GalleryCarouselItem = { key: string; picture: HeroMediaPicture; video: ScreenVideo | null; shape: { phone: number; desktop: number } }

export type GalleryCarouselContent = SectionSettings & { items: GalleryCarouselItem[] }

export function galleryCarouselContent(module: GalleryCarouselModule): GalleryCarouselContent | null {
  const items = module.items.map(({ key, media }): GalleryCarouselItem => {
    const still = stillOf(media)
    const shape = { phone: shapeOf(still.phone), desktop: shapeOf(still.wide) }
    return {
      key,
      picture: { desktop: sizedImage(still.wide, shape.desktop, CAROUSEL_WIDTHS), mobile: sizedImage(still.phone, shape.phone, CAROUSEL_WIDTHS), alt: still.alt },
      video: videoOf(media),
      shape,
    }
  })
  return items.length > 0 ? { ...sectionSettings(module), items } : null
}

export type AccordionListContent = SectionSettings & {
  heading: string | null
  padding: boolean
  items: Array<{ key: string; question: string; answer: RichText }>
}

export function accordionListContent(module: AccordionListModule): AccordionListContent | null {
  const items = module.items.filter((item) => item.question.trim() !== '').map((item) => ({ key: item.key, question: item.question.trim(), answer: item.answer }))
  if (items.length === 0) return null
  return { ...sectionSettings(module), heading: module.heading?.trim() || null, padding: module.padding, items }
}

/** Figma's Media in TextMediaSticky: Ratio=4:5, in every variant. */
export const STICKY_MEDIA_RATIO = 4 / 5

/** Its widths: 236 (a phone, Size=small) to 523 (a desktop, Size=big) on Figma's frames, and wider and sharper screens. */
const STICKY_WIDTHS = [480, 360, 720, 1080, 1440] as const

export type StickyMedia = ModulePicture

const stickyMedia = (media: Media): StickyMedia => {
  const still = stillOf(media)
  return {
    picture: { desktop: sizedImage(still.wide, STICKY_MEDIA_RATIO, STICKY_WIDTHS), mobile: sizedImage(still.phone, STICKY_MEDIA_RATIO, STICKY_WIDTHS), alt: still.alt },
    video: videoOf(media),
  }
}

export type TextMediaStickyContent = SectionSettings & {
  heading: string | null
  text: Paragraph[]
  button: ModuleButton | null
  media: StickyMedia | null
  size: TextMediaStickyModule['size']
  flip: boolean
}

export function textMediaStickyContent(module: TextMediaStickyModule): TextMediaStickyContent | null {
  const heading = module.heading?.trim() || null
  const text = paragraphsOf(module.text)
  const media = module.media ? stickyMedia(module.media) : null
  if (!heading && text.length === 0 && !media) return null
  return { ...sectionSettings(module), heading, text, button: moduleButton(module.button), media, size: module.size, flip: module.flip }
}

export type TextBlockContent = SectionSettings & {
  heading: string | null
  text: Paragraph[]
  button: ModuleButton | null
  align: TextBlockModule['align']
  /** W95: Figma's Button, Type=secondary (the light one, when it isn't said) or Type=primary (the dark one). */
  buttonStyle?: TextBlockModule['buttonStyle']
}

export function textBlockContent(module: TextBlockModule): TextBlockContent | null {
  const heading = module.heading?.trim() || null
  const text = paragraphsOf(module.text)
  const button = moduleButton(module.button)
  if (!heading && text.length === 0 && !button) return null
  return { ...sectionSettings(module), heading, text, button, align: module.align, buttonStyle: module.buttonStyle }
}

export type TextListContent = SectionSettings & {
  text: Paragraph[]
  button: ModuleButton | null
  /** Its lines in order, an empty one left out. */
  list: string[]
  /** Where the text stands: the list is at the other side, or (center) above it. */
  orientation: TextListModule['orientation']
}

export function textListContent(module: TextListModule): TextListContent | null {
  const text = paragraphsOf(module.text)
  const button = moduleButton(module.button)
  const list = module.list.map((line) => line.trim()).filter((line) => line !== '')
  if (text.length === 0 && !button && list.length === 0) return null
  return { ...sectionSettings(module), text, button, list, orientation: module.orientation }
}

export type TextMediaSmoothieContent = SectionSettings & {
  /** The smoothie's name with its full stop ("High Brown Knoll."): the text runs on from it. */
  name: string | null
  text: Paragraph[]
  ingredients: string | null
  media: ModulePicture | null
  flip: boolean
}

/** A name as Figma sets it at the start of the text: with a full stop, added when an editor typed none. */
const asSentence = (name: string): string => (/[.!?]$/.test(name) ? name : `${name}.`)

export function textMediaSmoothieContent(module: TextMediaSmoothieModule): TextMediaSmoothieContent | null {
  const name = module.name?.trim() || null
  const text = paragraphsOf(module.text)
  const ingredients = module.ingredients?.trim() || null
  const media = module.media ? moduleMedia(module.media, UPRIGHT_RATIO) : null
  if (!name && text.length === 0 && !ingredients && !media) return null
  return { ...sectionSettings(module), name: name ? asSentence(name) : null, text, ingredients, media, flip: module.flip }
}

/** The two shapes a GalleryScroll's picture is drawn in, as Figma draws them: 5 by 4 and 4 by 5. */
const GALLERY_SHAPES = { landscape: 5 / 4, portrait: UPRIGHT_RATIO } as const

/**
 * One picture or video of a GalleryScroll (WQ271) with its own note: the two are one item from Sanity to the page, so
 * the note that turns black is always the one of the picture pointed at.
 */
export type GalleryScrollItem = ModulePicture & { key: string; note: string | null; shape: keyof typeof GALLERY_SHAPES }

export type GalleryScrollContent = SectionSettings & { items: GalleryScrollItem[] }

export function galleryScrollContent(module: GalleryScrollModule): GalleryScrollContent | null {
  const items = module.items.map(({ key, note, media }): GalleryScrollItem => {
    const shape = shapeOf(stillOf(media).wide) > 1 ? 'landscape' : 'portrait'
    return { key, note: note?.trim() || null, shape, ...moduleMedia(media, GALLERY_SHAPES[shape]) }
  })
  return items.length > 0 ? { ...sectionSettings(module), items } : null
}

/**
 * GalleryScroll's two columns from 768px: the first half of the items (and the odd one) at the left, the rest at the
 * right. A phone's one column is then the left's and after it the right's, which is the items' own order, as drawn.
 */
export function galleryColumns<Item>(items: readonly Item[]): [left: Item[], right: Item[]] {
  const left = Math.ceil(items.length / 2)
  return [items.slice(0, left), items.slice(left)]
}

/** Figma's picture in a Facilities row (W108, WQ335): 3 by 2, 700 by 466.67 on a desktop and 390 by 260 on a phone. */
const FACILITY_RATIO = 3 / 2

export type FacilityRow = { key: string; title: string | null; text: Paragraph[]; media: ModulePicture | null }

export type FacilitiesContent = SectionSettings & { rows: FacilityRow[] }

/** Facilities: its rows in order, however many. A row with nothing in it is left out. */
export function facilitiesContent(module: FacilitiesModule): FacilitiesContent | null {
  const rows = module.rows.flatMap((row): FacilityRow[] => {
    const title = row.title?.trim() || null
    const text = paragraphsOf(row.text)
    const media = row.media ? moduleMedia(row.media, FACILITY_RATIO) : null
    return title || text.length > 0 || media ? [{ key: row.key, title, text, media }] : []
  })
  return rows.length > 0 ? { ...sectionSettings(module), rows } : null
}

/** One Add-on of an AddOnFeature (W98, WQ292): its name as it is shown, and its first picture, 4 by 5. */
export type AddOnFeatureItem = { key: string; name: string; picture: HeroMediaPicture | null }

export type AddOnFeatureContent = SectionSettings & { heading: string | null; items: AddOnFeatureItem[] }

/** A name with the editor's word after it ("Lumb Falls" and "Smoothie"), once: a name that ends with it already is left as it is. */
function withSuffix(name: string, suffix: string): string {
  return !suffix || name.toLowerCase().endsWith(suffix.toLowerCase()) ? name : `${name} ${suffix}`
}

export function addOnFeatureContent(module: AddOnFeatureModule): AddOnFeatureContent | null {
  const suffix = module.suffix?.trim() ?? ''
  const items = module.items.flatMap(({ key, name, picture }): AddOnFeatureItem[] => {
    if (!name.trim()) return []
    const sized = picture ? sizedImage(picture, UPRIGHT_RATIO, MEDIA_WIDTHS) : null
    return [{ key, name: withSuffix(name.trim(), suffix), picture: picture && sized ? { desktop: sized, mobile: sized, alt: picture.alt } : null }]
  })
  return items.length > 0 ? { ...sectionSettings(module), heading: module.heading?.trim() || null, items } : null
}

export type BackgroundScrollContent = SectionSettings & {
  /** Across the whole window: cut as a HeroMedia's is, 16 by 9 from 768px and 9 by 16 below. */
  background: ModulePicture
  line: string | null
  /** What passes over it, in order, each 4 by 5. */
  pictures: Array<ModulePicture & { key: string }>
}

/** BackgroundScroll (W98, WQ293). With no background there is nothing to scroll over, and no module. */
export function backgroundScrollContent(module: BackgroundScrollModule): BackgroundScrollContent | null {
  if (!module.background) return null
  return {
    ...sectionSettings(module),
    background: moduleMedia(module.background, HERO_RATIO.desktop, HERO_RATIO.mobile),
    line: module.line?.trim() || null,
    pictures: module.pictures.map(({ key, media }) => ({ key, ...moduleMedia(media, UPRIGHT_RATIO) })),
  }
}

/** What an editor sets on a MembershipFeature (W116, WQ391): its section, its heading (for screen readers) and the picture behind the cards. */
export type MembershipFeatureSettings = SectionSettings & { heading: string | null; background: ModulePicture }

/**
 * MembershipFeature. Its background fills the window, cut as a HeroMedia's is: 16 by 9 from 768px and 9 by 16 below. With
 * none there is nothing for the cards to stand on, and no module.
 */
export function membershipFeatureContent(module: MembershipFeatureModule): MembershipFeatureSettings | null {
  if (!module.background) return null
  return { ...sectionSettings(module), heading: module.heading?.trim() || null, background: moduleMedia(module.background, HERO_RATIO.desktop, HERO_RATIO.mobile) }
}

/** Figma's heading on the page module's instance (1402:50092), for a module an editor gave none. */
export const MERCH_HEADING = 'Our Merch'

/** What an editor sets on an UpSellRow page module (W116): its section, its heading, its button ("Shop all") and the products picked, if any. */
export type UpSellRowSettings = SectionSettings & { heading: string; button: ModuleButton | null; productIds: string[] }

export function upSellRowContent(module: UpSellRowModule): UpSellRowSettings {
  return { ...sectionSettings(module), heading: module.heading?.trim() || MERCH_HEADING, button: moduleButton(module.button), productIds: module.productIds }
}

/** Figma's FeaturedCard (W100): 3 by 2 from 768px (759 by 506) and 2 by 3 below it (236 by 354; Wayne, 15 Dec). */
const FEATURED_CARD_RATIO = { desktop: 3 / 2, mobile: 2 / 3 } as const

/** One card of a FeatureGallery: its picture or video, its name, and where the whole card goes, if anywhere. */
export type FeaturedCardContent = ModulePicture & { key: string; name: string | null; href: string | null }

export type FeatureGalleryContent = SectionSettings & { heading: string | null; cards: FeaturedCardContent[]; button: ModuleButton | null }

/**
 * FeatureGallery (W100, WQ302). With no card there is no module, whatever its heading and button. A card with no name is
 * its picture alone: the name is the link's words, so with none it is no link either. One to a page that isn't published
 * goes nowhere (WQ24).
 */
export function featureGalleryContent(module: FeatureGalleryModule): FeatureGalleryContent | null {
  const cards = module.cards.map(({ key, name: typed, media, link }): FeaturedCardContent => {
    const name = typed?.trim() || null
    return { key, name, href: name && link ? linkHref(link) : null, ...moduleMedia(media, FEATURED_CARD_RATIO.desktop, FEATURED_CARD_RATIO.mobile) }
  })
  return cards.length > 0 ? { ...sectionSettings(module), heading: module.heading?.trim() || null, cards, button: moduleButton(module.button) } : null
}
