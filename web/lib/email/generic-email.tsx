// Brief W89f item 4 (WQ137; W89a plan 6.4; the email list's design notes): the generic format for every email Figma
// doesn't draw on its own: a title, a short paragraph, its details, one button, the help line. Figma's "Customer
// account invite" frame, named as the generic format, is no longer on 05 Emails (read 30 Nov 2026), so this is built
// from the pieces the drawn emails share: Title (H1), Copy 14 paragraphs, a section's label over its lines (Label 12,
// Copy 14), Button Type=primary, the help line, and the sign-in email's code box (H1 size on Surface/Card) for a gift
// card's code. Three emails use it: the digital gift card, the membership welcome and the staff's new order to fulfil.
// The words are the lead's drafts (WQ139: Wayne approves them on the preview).
// W89f2 (WQ147): an email can also show PurchaseCards, the order confirmation's own (the membership welcome's plan), 32
// below the paragraphs.
// W94a (WQ257): a booking's section names its session (or event) first, drawn as the order confirmation's booking card
// draws its title (`name`, parts.tsx NamedLines): booking_confirmed, both moved emails and the three cancellations.
// W113: a paragraph can have words in bold, and paragraphs can follow the button (the emails to those who came from Wix).
import { Section, Text } from 'react-email'
import { EMAIL_COLOURS } from './sign-in-code'
import { PurchaseCards, type PurchaseCard } from './order-confirmation'
import { between, Block, EmailButton, EmailFrame, HelpLine, Lines, NamedLines, px, SectionTitle, TEXT, Title, TRIM } from './parts'

/** A paragraph: its words, or (W113) its pieces in order, those in bold marked. */
export type EmailParagraph = string | ReadonlyArray<string | { bold: string }>

export interface GenericEmailProps {
  site: string
  preview: string
  title: string
  paragraphs: EmailParagraph[]
  /** A code, in its own box: a gift card's, only in the gift card's own email (L12), or (W92o) the one a customer closes their account with. */
  code?: string
  /** W89f2: cards as the order confirmation draws them (never one with a gift card's code). */
  cards?: PurchaseCard[]
  /** Sections, each a label over its lines; W94a (WQ257): a booking's names its session or event first (`name`). */
  sections?: Array<{ label: string; name?: string; lines: string[] }>
  button?: { label: string; href: string }
  /** W113: paragraphs under the button. */
  afterButton?: EmailParagraph[]
  /** The help line ("reply to this email"); a staff email has none, nor W92j's notice of a changed email (its own last paragraph asks for the reply). */
  help?: boolean
}

/** What a block starts and ends with: text (trimmed to its capitals), the code's box (no trim), a button (its own 8 below it). */
type Edge = 'h1' | 'copy14' | 'label12' | 'copy12' | 'box' | 'button'
const topOf = (edge: Edge): number => (edge === 'box' || edge === 'button' ? 0 : TRIM[edge].top)
const bottomOf = (edge: Edge): number => (edge === 'box' ? 0 : edge === 'button' ? 8 : TRIM[edge].bottom)

/** Figma's 32 between each block and the one before it (less each line's own space), in the email's order. */
function layout(props: GenericEmailProps): { paragraphs: number[]; code: number; cards: number; sections: number[]; button: number; afterButton: number[]; help: number; end: number } {
  let last: Edge = 'h1'
  const after = (starts: Edge, ends: Edge = starts): number => {
    const top = 32 - bottomOf(last) - topOf(starts)
    last = ends
    return top
  }
  const paragraphs = props.paragraphs.map(() => after('copy14'))
  const code = props.code ? after('box') : 0
  const cards = props.cards && props.cards.length > 0 ? after('box') : 0
  // W94a: a section with a name and no lines ends with the name (Label 12).
  const sections = (props.sections ?? []).map((section) => after('label12', section.name && section.lines.length === 0 ? 'label12' : 'copy14'))
  const button = props.button ? after('button') : 0
  const afterButton = (props.afterButton ?? []).map(() => after('copy14'))
  const end = 32 - bottomOf(last)
  const help = props.help === false ? 0 : after('copy12')
  return { paragraphs, code, cards, sections, button, afterButton, help, end }
}

/** One paragraph (Copy 14). Bold is 700, not the brand's medium: most mail clients show a fallback font, which has no medium. */
function Paragraph({ words }: { words: EmailParagraph }) {
  return (
    <Text style={TEXT.copy14}>
      {typeof words === 'string' ? words : words.map((piece, index) => (typeof piece === 'string' ? piece : <strong key={index} style={{ fontWeight: 700 }}>{piece.bold}</strong>))}
    </Text>
  )
}

export function GenericEmail(props: GenericEmailProps) {
  const tops = layout(props)
  return (
    <EmailFrame site={props.site} preview={props.preview}>
      <Title>{props.title}</Title>
      {props.paragraphs.map((paragraph, index) => (
        <Block key={index} top={tops.paragraphs[index] ?? 0}>
          <Paragraph words={paragraph} />
        </Block>
      ))}
      {props.code ? (
        <Block top={tops.code}>
          <Section style={{ backgroundColor: EMAIL_COLOURS.card, borderRadius: '4px' }}>
            <Text style={{ ...TEXT.h1, padding: `${px(16 - TRIM.h1.top)} 16px ${px(16 - TRIM.h1.bottom)}` }}>{props.code}</Text>
          </Section>
        </Block>
      ) : null}
      {props.cards && props.cards.length > 0 ? (
        <Block top={tops.cards}>
          <PurchaseCards cards={props.cards} />
        </Block>
      ) : null}
      {(props.sections ?? []).map((section, index) => (
        <Block key={index} top={tops.sections[index] ?? 0}>
          <SectionTitle>{section.label}</SectionTitle>
          {section.name ? <NamedLines name={section.name} lines={section.lines} /> : <Lines lines={section.lines} top={between('label12', 'copy14', 16)} />}
        </Block>
      ))}
      {props.button ? (
        <Block top={tops.button}>
          <EmailButton href={props.button.href}>{props.button.label}</EmailButton>
        </Block>
      ) : null}
      {(props.afterButton ?? []).map((paragraph, index) => (
        <Block key={index} top={tops.afterButton[index] ?? 0}>
          <Paragraph words={paragraph} />
        </Block>
      ))}
      {props.help === false ? (
        <Section style={{ height: px(tops.end), lineHeight: px(tops.end), fontSize: '1px' }}>&nbsp;</Section>
      ) : (
        <HelpLine top={tops.help} />
      )}
    </EmailFrame>
  )
}
