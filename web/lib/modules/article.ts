import type { ArticleDate, PostArticle } from '@/lib/blog/listing'
import { yearDayLine } from '@/lib/dates'
import { BLOG_ADDRESS } from '@/lib/sanity/links'
import type { ArticleCopyModule, ArticleHeaderModule, ArticleImageModule, ArticleImagePairModule, ArticleImageSplitModule, RichText, SplitPost, SplitSide } from '@/lib/sanity/schemas'

import { moduleButton, moduleMedia, paragraphsOf, sectionSettings, UPRIGHT_RATIO, type ModuleButton, type ModulePicture, type Paragraph } from './content'
import type { SectionSettings } from './section'

// W95 (WQ272): what the article modules show (ArticleHeader, ArticleCopy, ArticleImage, ArticleImagePair,
// ArticleImageSplit), made from Sanity's answer. A content page and a blog post can both hold them. Nothing here reads
// Sanity. A module with nothing to show is null: it takes no room.

const filled = (text: string | null): string | null => text?.trim() || null

export type ArticleHeaderContent = SectionSettings & {
  title: string | null
  intro: Paragraph[]
  category: string | null
  date: ArticleDate | null
}

/** `post`: the blog post the header is on (null on a content page), whose own words stand in for what it was not given. */
export function articleHeaderContent(module: ArticleHeaderModule, post: PostArticle | null): ArticleHeaderContent | null {
  const line = module.date ? yearDayLine(module.date) : ''
  const content = {
    title: filled(module.title) ?? post?.title ?? null,
    intro: paragraphsOf(module.intro),
    category: filled(module.category) ?? post?.category ?? null,
    date: module.date && line ? { day: module.date, line } : (post?.date ?? null),
  }
  if (!content.title && content.intro.length === 0 && !content.category && !content.date) return null
  return { ...sectionSettings(module), ...content }
}

export type ArticleText = { key: string; heading: string | null; text: RichText; align: ArticleCopyModule['texts'][number]['align'] }

export type ArticleCopyContent = SectionSettings & { texts: ArticleText[] }

/** Whether rich text has any words in it. */
const hasWords = (text: RichText): boolean => text.some((block) => block.children.some((span) => span.text.trim() !== ''))

export function articleCopyContent(module: ArticleCopyModule): ArticleCopyContent | null {
  const texts = module.texts.map((one) => ({ ...one, heading: filled(one.heading), text: hasWords(one.text) ? one.text : [] })).filter((one) => one.heading || one.text.length > 0)
  return texts.length > 0 ? { ...sectionSettings(module), texts } : null
}

/** Figma's Media in ArticleImage: Ratio=3:2, on both widths of screen. */
const LANDSCAPE_RATIO = 3 / 2

export type ArticleImageContent = SectionSettings & { media: ModulePicture; flip: boolean }

export function articleImageContent(module: ArticleImageModule): ArticleImageContent | null {
  return module.media ? { ...sectionSettings(module), media: moduleMedia(module.media, LANDSCAPE_RATIO), flip: module.flip } : null
}

export type ArticleImagePairContent = SectionSettings & { large: ModulePicture; small: ModulePicture | null; flip: boolean }

export function articleImagePairContent(module: ArticleImagePairModule): ArticleImagePairContent | null {
  if (!module.largeMedia) return null
  return {
    ...sectionSettings(module),
    large: moduleMedia(module.largeMedia, UPRIGHT_RATIO),
    small: module.smallMedia ? moduleMedia(module.smallMedia, UPRIGHT_RATIO) : null,
    flip: module.flip,
  }
}

/** The words over a picture (Figma's Media, Show Message=true). */
export type MediaMessage = { heading: string | null; text: string | null; button: ModuleButton | null }

export type ArticleImageSide = { media: ModulePicture; message: MediaMessage | null }

/** An editor's module always has both sides. One alone is the foot of a post when there are two posts (lib/blog/neighbours.ts). */
export type ArticleImageSplitContent = SectionSettings & { sides: [ArticleImageSide, ArticleImageSide] | [ArticleImageSide]; padding: boolean }

/** The button on a blog post's half: here, and at the foot of every post (lib/blog/neighbours.ts). */
export const READ_MORE = 'Read more'

/**
 * W117 (WQ404): a blog post an editor chose for a half, drawn as a half with a message: its featured picture (a
 * video's poster, which never plays here, as on its card in the blog's list) under its title and "Read more" to it.
 * Null for a post the read did not find (not published, or deleted) or one with no picture.
 */
function postSide(post: SplitPost | null): ArticleImageSide | null {
  if (!post?.media) return null
  return {
    media: { ...moduleMedia(post.media, UPRIGHT_RATIO), video: null },
    message: { heading: filled(post.title), text: null, button: { text: READ_MORE, href: `${BLOG_ADDRESS}/${post.slug}` } },
  }
}

/** A half with a post chosen shows the post; with none, or one that can't be shown, its own picture and words. */
function splitSide(side: SplitSide | null): ArticleImageSide | null {
  const post = postSide(side?.post ?? null)
  if (post) return post
  if (!side?.media) return null
  const message = { heading: filled(side.heading), text: filled(side.text), button: moduleButton(side.button) }
  return { media: moduleMedia(side.media, UPRIGHT_RATIO), message: message.heading || message.text || message.button ? message : null }
}

/** Both halves or nothing: one picture alone is not a split. */
export function articleImageSplitContent(module: ArticleImageSplitModule): ArticleImageSplitContent | null {
  const [left, right] = [splitSide(module.left), splitSide(module.right)]
  return left && right ? { ...sectionSettings(module), sides: [left, right], padding: module.padding } : null
}
