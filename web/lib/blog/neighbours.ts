import { READ_MORE, type ArticleImageSide, type ArticleImageSplitContent } from '@/lib/modules/article'
import { moduleMedia, UPRIGHT_RATIO } from '@/lib/modules/content'
import type { BlogPostCard } from '@/lib/sanity/schemas'

import { byPublished, postCard } from './listing'

// W97 (WQ288): the previous and next posts at the foot of every blog post, drawn by the site as Figma's
// ArticleImageSplit (1978:51476), never entered by an editor. W118 (WQ407): with the title and "Read more" only, as a
// post an editor chose for a half is (W117), and always with space round the halves (Padding=yes). Nothing here reads
// anything.

/** A post as one side: its featured picture (a video's poster, which never plays here) under its title and link. */
function sideOf(post: BlogPostCard): ArticleImageSide[] {
  if (!post.media) return []
  const { title, href } = postCard(post)
  return [{ media: { ...moduleMedia(post.media, UPRIGHT_RATIO), video: null }, message: { heading: title, text: null, button: { text: READ_MORE, href } } }]
}

/**
 * The post published just before the one with this id (left) and the one just after it (right), by the moments the
 * blog's list sorts by. Round again at each end: the oldest post's left is the newest, the newest's right the oldest.
 * With two posts it is the other one, once (the left side alone); with one, nothing. `posts` is the list's read, so
 * only published posts. A post with no picture is passed over: the Studio asks every post for one.
 */
export function postNeighbours(posts: BlogPostCard[], id: string): ArticleImageSplitContent | null {
  const sorted = posts.filter((post) => post.media !== null || post.id === id).sort(byPublished)
  const at = sorted.findIndex((post) => post.id === id)
  if (at < 0) return null
  const previous = sorted.at(at - 1)
  const next = sorted[(at + 1) % sorted.length]
  const others = [...new Set([previous, next])].flatMap((post) => (post && post.id !== id ? sideOf(post) : []))
  const [left, right] = others
  if (!left) return null
  return { theme: null, sectionId: null, padding: true, sides: right ? [left, right] : [left] }
}
