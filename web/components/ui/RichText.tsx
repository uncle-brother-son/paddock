import type { ReactNode } from 'react'

import { Icon } from '@/components/brand/Icon'
import { linkAbout } from '@/lib/routes/link-name'
import { linkHref } from '@/lib/sanity/links'
import type { RichText as RichTextBlocks } from '@/lib/sanity/schemas'

import { TextLink, type TextLinkRoom } from './TextLink'

type Block = RichTextBlocks[number]

/**
 * W91b (WQ189's treatment, as W90d6 gave Confirm's presses): the room either side of a link in running text, so its
 * keyboard ring (1px out) runs over no letter. The site's ring, 4px out with no room, ran 0.56px over the colon of
 * "Email:" before Terms' and Privacy's links. 2px either side; a full stop or comma that follows straight on has none
 * before it, and the ring goes round it (W134; Wayne, 20 Dec: it had 4px). None where there is no letter to keep clear: before a link that starts its
 * block, and between two spans of one link (part of it in bold), where room would open a gap in the link's words.
 */
export function linkRoom(children: Block['children'], index: number, mark: string): TextLinkRoom {
  const previous = children[index - 1]
  const next = children[index + 1]
  const before = !previous || previous.marks.includes(mark) ? 0 : 2
  const after = next?.marks.includes(mark) ? 0 : /^[.,]/.test(next?.text ?? '') ? 'stop' : 2
  return { before, after }
}

/**
 * W134: what a link is about, for a screen reader, when its words say nothing ("click here"): the page it goes to. A link
 * can be several spans (part of it in bold): its words are all of theirs, and the last one says it.
 */
function aboutAt(children: Block['children'], index: number, mark: string, href: string): string | null {
  if (children[index + 1]?.marks.includes(mark)) return null
  let first = index
  while (children[first - 1]?.marks.includes(mark)) first--
  const words = children.slice(first, index + 1).map((span) => span.text)
  return linkAbout(words.join(''), null, href)
}

/**
 * One block's words: plain, bold (Bold 14's weight) and linked. A link to a page that isn't published is plain words
 * (WQ24). W91b: the info pages' section text (components/info/SectionText.tsx) draws its words with this too.
 */
export function Spans({ block }: { block: Pick<Block, 'children' | 'markDefs'> }) {
  return block.children.map((span, index) => {
    let words: ReactNode = span.text
    for (const mark of span.marks) {
      if (mark === 'strong') {
        words = <strong className="font-medium">{words}</strong>
        continue
      }
      const link = block.markDefs.find((definition) => definition._key === mark)?.link
      const href = link ? linkHref(link) : null
      if (href)
        words = (
          <TextLink href={href} room={linkRoom(block.children, index, mark)} about={aboutAt(block.children, index, mark, href)}>
            {words}
          </TextLink>
        )
    }
    return <span key={span._key}>{words}</span>
  })
}

/** Bullets that follow one another are one list. */
function grouped(blocks: RichTextBlocks): Array<{ key: string; list: boolean; blocks: Block[] }> {
  const groups: Array<{ key: string; list: boolean; blocks: Block[] }> = []
  for (const block of blocks) {
    const list = block.listItem === 'bullet'
    const last = groups[groups.length - 1]
    if (list && last?.list) last.blocks.push(block)
    else groups.push({ key: block._key, list, blocks: [block] })
  }
  return groups
}

/**
 * Sanity's one rich text (W72: paragraphs, bullets, bold and links) in Copy 14, with Link 14 for its links. Every
 * text style is trimmed to its capitals, so the room between paragraphs is a gap from the spacing scale. Drawn on
 * the server: the words are in the page's HTML.
 *
 * W74: `spacing="panel"` is the Product Info Panel's, as Figma draws rich text there (1402:53320): 32px between a
 * paragraph and a list, and 4px between a bullet and its words.
 *
 * W95: `spacing="article"` is an article's (Figma's ArticleText, 1663:6197): its lists as an info page's sections have
 * them (components/info/SectionText.tsx), the bullet 8px in and 4px from its words.
 */
export function RichText({ blocks, className, spacing = 'page' }: { blocks: RichTextBlocks; className?: string; spacing?: 'page' | 'panel' | 'article' }) {
  const panel = spacing === 'panel'
  return (
    <div className={`flex flex-col ${panel ? 'gap-32' : 'gap-16'} ${className ?? ''}`}>
      {grouped(blocks).map((group) =>
        group.list ? (
          <ul key={group.key} className="flex flex-col gap-12">
            {group.blocks.map((block) => (
              <li key={block._key} className={`flex items-start ${spacing === 'article' ? 'gap-4 pl-8' : panel ? 'gap-4' : 'gap-8'}`}>
                <Icon name="bullet" />
                <p className="text-copy-14">
                  <Spans block={block} />
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p key={group.key} className="text-copy-14">
            <Spans block={group.blocks[0]!} />
          </p>
        ),
      )}
    </div>
  )
}
