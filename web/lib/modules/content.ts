import { sizedImage } from '@/lib/sanity/image'
import { linkHref } from '@/lib/sanity/links'
import { stillOf, videoOf, type ScreenVideo } from '@/lib/sanity/media'
import type {
  AccordionListModule,
  GalleryCarouselModule,
  GalleryScrollModule,
  Media,
  ModuleButtonLink,
  PageHeaderModule,
  PageModule,
  Picture,
  RichText,
  TextBlockModule,
  TextMediaSmoothieModule,
  TextMediaStickyModule,
} from '@/lib/sanity/schemas'

import type { HeroMediaPicture } from './hero-media'
import { sectionIdOf, type SectionSettings } from './section'

// W80: what the content modules show (PageHeader, GalleryCarousel, AccordionList, TextMediaSticky, TextBlock), made
// from Sanity's answer. Nothing here reads Sanity. A module with nothing to show is null: it takes no room. W95:
// TextMediaSmoothie and GalleryScroll too; the article modules are in ./article.ts.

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
