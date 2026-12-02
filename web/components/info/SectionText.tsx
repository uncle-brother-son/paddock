import type { ReactNode } from 'react'

import { Icon } from '@/components/brand/Icon'
import { TextLink } from '@/components/ui/TextLink'
import type { SectionBlock } from '@/lib/info/view'
import { linkHref } from '@/lib/sanity/links'

/** One block's words: plain, bold (Bold 14's weight) and linked, as the site's rich text draws them (components/ui/RichText.tsx). */
function Spans({ block }: { block: SectionBlock }) {
  return block.children.map((span) => {
    let words: ReactNode = span.text
    for (const mark of span.marks) {
      if (mark === 'strong') {
        words = <strong className="font-medium">{words}</strong>
        continue
      }
      const link = block.markDefs.find((definition) => definition._key === mark)?.link
      const href = link ? linkHref(link) : null
      if (href) words = <TextLink href={href}>{words}</TextLink>
    }
    return <span key={span._key}>{words}</span>
  })
}

/** A sub-heading and the text under it (or the text before the first sub-heading, with none). */
type Group = { key: string; heading: SectionBlock | null; parts: Array<{ key: string; list: boolean; blocks: SectionBlock[] }> }

/** The text in groups, a new one at each sub-heading; inside a group, bullets that follow one another are one list. */
function grouped(blocks: readonly SectionBlock[]): Group[] {
  const groups: Group[] = []
  for (const block of blocks) {
    if (block.style === 'h3' || block.style === 'h4') {
      groups.push({ key: block._key, heading: block, parts: [] })
      continue
    }
    const group = groups[groups.length - 1] ?? groups[groups.push({ key: block._key, heading: null, parts: [] }) - 1]!
    const list = block.listItem === 'bullet'
    const last = group.parts[group.parts.length - 1]
    if (list && last?.list) last.blocks.push(block)
    else group.parts.push({ key: block._key, list, blocks: [block] })
  }
  return groups
}

type SectionTextProps = {
  blocks: readonly SectionBlock[]
  /** The level of a sub-heading: one under whatever heads the text. */
  headingLevel: 2 | 3 | 4 | 5
  /**
   * How far apart Figma draws it. `card`: inside a section's card (Terms & Conditions 1287:38192): sub-sections 24px
   * apart, a sub-heading 12px above its text. `page`: straight on the page (Lost & Found 1291:39170): 32px apart and
   * 16px.
   */
  layout: 'card' | 'page'
}

/**
 * W90c2 (WQ157): the text of an info page's section, as its frames draw it: paragraphs and bullets in Copy 14, and
 * sub-headings in Label 12 (Terms & Conditions' "1.1 Making a Booking", numbered by lib/info/view.ts; Lost & Found's
 * plain headings, with no number). Each sub-heading starts a group with the text under it. W90c10 (WQ173): the
 * Studio's Sub-heading (no number), `h4`, is drawn and spaced as the numbered one, at the same heading level.
 *
 * Figma writes a group's paragraphs as one text 8px apart and its bullets 4px apart, in line heights; every text style
 * here is trimmed to its capitals, which makes those the spacing scale's 16 and 12 (as the site's rich text has them).
 * A bullet's words start 21px in, as Figma's lists do: 8px, the bullet, 4px.
 */
export function SectionText({ blocks, headingLevel, layout }: SectionTextProps) {
  const Heading = `h${headingLevel}` as const
  const card = layout === 'card'
  return (
    <div data-section-text="" className={`flex flex-col ${card ? 'gap-24' : 'gap-32'}`}>
      {grouped(blocks).map((group) => (
        <div key={group.key} className={`flex flex-col ${card ? 'gap-12' : 'gap-16'}`}>
          {group.heading ? (
            <Heading className="text-label-12">
              {group.heading.number ? `${group.heading.number} ` : null}
              <Spans block={group.heading} />
            </Heading>
          ) : null}
          {group.parts.length > 0 ? (
            <div className="flex flex-col gap-16">
              {group.parts.map((part) =>
                part.list ? (
                  <ul key={part.key} className="flex flex-col gap-12">
                    {part.blocks.map((block) => (
                      <li key={block._key} className="flex items-start gap-4 pl-8">
                        <Icon name="bullet" />
                        <p className="text-copy-14">
                          <Spans block={block} />
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p key={part.key} className="text-copy-14">
                    <Spans block={part.blocks[0]!} />
                  </p>
                ),
              )}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}
