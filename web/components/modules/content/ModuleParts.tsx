import type { ReactNode } from 'react'

import { ButtonLabel, SMALL_PRIMARY_BUTTON, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { TextLink } from '@/components/ui/TextLink'
import type { ModuleButton, Paragraph } from '@/lib/modules/content'
import { linkAbout } from '@/lib/routes/link-name'

// W80: what the content modules share: their large text and their button.

/**
 * One paragraph's words: plain, or with its links, each a TextLink in the paragraph's own type. W134: a link whose words say
 * nothing on their own ("click here") tells a screen reader the page it goes to.
 */
export function ParagraphWords({ paragraph }: { paragraph: Paragraph }) {
  if (!paragraph.parts) return paragraph.text
  return paragraph.parts.map((part) =>
    part.href ? (
      <TextLink key={part.key} href={part.href} size="text" about={linkAbout(part.text, null, part.href)}>
        {part.text}
      </TextLink>
    ) : (
      <span key={part.key}>{part.text}</span>
    ),
  )
}

const TEXT_SIZE = { h1: 'text-h1', h2: 'text-h2', 'copy-14': 'text-copy-14' } as const

/**
 * A module's large text, in Figma's H2 (or H1: TextMediaSticky's big size). Figma sets its paragraphs as one text
 * with 8px between them (the style's paragraph spacing), so the style is on the element round them: it is trimmed
 * to the capitals of its first line and the baseline of its last, and each paragraph after the first starts 8px
 * beneath the line before it.
 *
 * WQ89 (Wayne, 27 Nov): paragraphs and links only. A link is a TextLink in the paragraph's own type (`size="text"`):
 * underlined, Text/Muted Primary, Text/Primary on hover and keyboard focus.
 *
 * `runIn`: a heading that runs in at the start of the first line (TextMediaSticky's big size, as Figma's Homepage
 * mobile draws it, 1678:6640). It is the first thing inside, floated to the left with its capitals level with the
 * text's, so the first line's words start after it and the lines below run the text's whole width. It is the real
 * heading, read before the text; no space is typed into the words for it.
 *
 * `size="copy-14"` (W119): TextList's text, which Figma sets in Copy 14, its paragraphs apart as Facilities' are.
 */
export function LeadText({ paragraphs, size = 'h2', runIn, className }: { paragraphs: Paragraph[]; size?: keyof typeof TEXT_SIZE; runIn?: ReactNode; className?: string }) {
  if (paragraphs.length === 0) return null
  return (
    <div data-module-text="" className={`${TEXT_SIZE[size]} text-text-primary [&>p+p]:mt-8 ${className ?? ''}`}>
      {runIn}
      {paragraphs.map((paragraph) => (
        <p key={paragraph.key}>
          <ParagraphWords paragraph={paragraph} />
        </p>
      ))}
    </div>
  )
}

/**
 * A module's button: Figma's Button, Type=secondary, Big=No (329:8561), as a link, or Type=primary (329:8563, W95). A link to a section of the page
 * scrolls there, and one to the booking panel opens it (SiteLink).
 *
 * W132: `subject` is what the module is about, its heading; null with none. A button whose words say nothing on their own
 * ("Find out more") tells a screen reader that, or with none the page it goes to.
 */
export function ModuleButtonLink({ button, subject, kind = 'secondary', className }: { button: ModuleButton; subject: string | null; kind?: 'primary' | 'secondary'; className?: string }) {
  return (
    <SiteLink href={button.href} about={linkAbout(button.text, subject, button.href)} className={`${kind === 'primary' ? SMALL_PRIMARY_BUTTON : SMALL_SECONDARY_LINK} ${className ?? ''}`}>
      <ButtonLabel>{button.text}</ButtonLabel>
    </SiteLink>
  )
}
