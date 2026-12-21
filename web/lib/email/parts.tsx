// Brief W89f item 4 (WQ137): the pieces the checkout's emails share, from Figma 05 Emails ("Order confirmation"
// 1194:48829 / 1205:26393, "Guest waiver invite" 1218:343 / 1218:352, "Signed waiver copy" 1218:361 / 1218:370) and the
// shared Header and Footer of the sign-in email (W85a: the full wordmark; the copyright line). The same rules as the
// sign-in email (sign-in-code.tsx): inline styles only, tables for layout, solid colours (Figma's see-through ones mixed
// onto Surface/Primary), pictures as PNGs on the site, the brand fonts first with system fonts after them, and each
// block's padding Figma's gap less where its line puts the capitals (`TRIM`), since no mail client trims text.
//
// Nothing here reads the database or works anything out: a template is given its words and figures (compose.ts).
// Money is written the site's one way (`pounds`, WQ123) and times its one way (`whenLine`, WQ69), by the composer.
import { Button, Heading, Img, Link, Section, Text } from 'react-email'
import type { CSSProperties, ReactNode } from 'react'
import { EMAIL_COLOURS, EMAIL_NUMBERS, EMAIL_WORDMARK, EmailWindow } from './sign-in-code'

/** Figma's colours the checkout's emails add, solid. */
export const MORE_COLOURS = {
  /** Object/Product BG: the picture box of a card. */
  productBg: '#d6d2c2',
  /** Surface/Card on Surface/Card: a status tag or a button inside a card. */
  cardOnCard: '#e1ded4',
} as const

/** As sign-in-code.tsx's: Times New Roman after GT Sectra Fine, for digits on the baseline (W92x; Georgia has none). */
const SERIF = "'GT Sectra Fine', 'Times New Roman', serif"
const SANS = "'GT America', 'Helvetica Neue', Helvetica, Arial, sans-serif"

/** Where each text style's line puts the capitals (px from the line's top, and from the baseline to its bottom). */
export const TRIM = {
  h1: { top: 4, bottom: 3 },
  copy14: { top: 5.5, bottom: 4.5 },
  copy12: { top: 4.5, bottom: 4 },
  label12: { top: 2, bottom: 1.5 },
  label10: { top: 1.5, bottom: 1.5 },
} as const
type Style = keyof typeof TRIM

export const TEXT: Record<Style, CSSProperties> = {
  h1: { fontFamily: SERIF, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 400, fontSize: '24px', lineHeight: '24px', letterSpacing: '0.6px', color: EMAIL_COLOURS.text, margin: 0 },
  copy14: { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 400, fontSize: '14px', lineHeight: '20px', color: EMAIL_COLOURS.text, margin: 0 },
  copy12: { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 400, fontSize: '12px', lineHeight: '17px', color: EMAIL_COLOURS.text, margin: 0 },
  label12: { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 500, fontSize: '12px', lineHeight: '12px', letterSpacing: '0.3px', textTransform: 'uppercase', color: EMAIL_COLOURS.text, margin: 0 },
  label10: { fontFamily: SANS, fontVariantNumeric: EMAIL_NUMBERS, fontWeight: 500, fontSize: '10px', lineHeight: '10px', letterSpacing: '0.3px', textTransform: 'uppercase', color: EMAIL_COLOURS.text, margin: 0 },
}
export const MUTED: CSSProperties = { color: EMAIL_COLOURS.muted }

export const px = (value: number): string => `${value}px`
/** Figma's gap between two blocks of text, less where each block's line puts its capitals. */
export const between = (above: Style, below: Style, gap = 32): number => gap - TRIM[above].bottom - TRIM[below].top
const MARGIN = 16

/** The club's address (W89a plan 6.4, "Find us"), and a map link to it. */
export const CLUB_ADDRESS = 'The Paddock, Old Town, Hebden Bridge, HX7 8SW'
export const CLUB_MAP_URL = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(CLUB_ADDRESS)}`
/** Figma's "Find us" arrow (the Divider, 9 by 9), as a PNG three times its size. */
export const FIND_US_ARROW = { path: '/email/find-us-arrow.png', width: 9, height: 9 } as const

/** The words every email shares (Figma's). */
export const SHARED_WORDS = {
  beforeYouArrive: 'Before you arrive:',
  findUs: 'Find us at:',
  help: 'If you have any questions, you can contact us by replying to this email.',
  copyright: '©2026 The Paddock Wellness Club',
} as const

/** One block of the content, `top` px below the one before (or the header). */
export function Block({ top, children, bottom = 0 }: { top: number; children: ReactNode; bottom?: number }) {
  return <Section style={{ padding: `${px(top)} ${px(MARGIN)} ${px(bottom)}` }}>{children}</Section>
}

/**
 * The frame round every email: the header's wordmark (a link home), the content, then the footer's copyright line.
 * Terms and Privacy aren't in the footer until those pages exist (W89a plan 6.4). W90d2 (WQ176): its outside is the
 * sign-in email's own (`EmailWindow`, sign-in-code.tsx), which fills the mail window with the email's background.
 */
export function EmailFrame({ site, preview, children }: { site: string; preview: string; children: ReactNode }) {
  return (
    <EmailWindow preview={preview}>
      <Section style={{ padding: `27px ${px(MARGIN)}` }}>
        <Link href={site}>
          <Img src={`${site}${EMAIL_WORDMARK.path}`} width={String(EMAIL_WORDMARK.width)} height={String(EMAIL_WORDMARK.height)} alt="The Paddock Wellness Club" style={{ display: 'block', border: 0 }} />
        </Link>
      </Section>
      {children}
      <Section style={{ padding: `${px(32 - TRIM.label10.top)} ${px(MARGIN)} ${px(32 - TRIM.label10.bottom)}` }}>
        <Text style={{ ...TEXT.label10, ...MUTED }}>{SHARED_WORDS.copyright}</Text>
      </Section>
    </EmailWindow>
  )
}

/** The title (H1), 32 below the header. */
export function Title({ children }: { children: ReactNode }) {
  return (
    <Block top={32 - TRIM.h1.top}>
      <Heading as="h1" style={TEXT.h1}>
        {children}
      </Heading>
    </Block>
  )
}

/** Button Type=primary (Surface/Secondary) or secondary (Surface/Card): 12 above and below its words, 32 each side. */
export function EmailButton({ href, children, kind = 'primary', onCard = false }: { href: string; children: ReactNode; kind?: 'primary' | 'secondary'; onCard?: boolean }) {
  const primary = kind === 'primary'
  return (
    <Button
      href={href}
      style={{
        ...TEXT.label12,
        color: primary ? EMAIL_COLOURS.buttonText : EMAIL_COLOURS.text,
        backgroundColor: primary ? EMAIL_COLOURS.button : onCard ? MORE_COLOURS.cardOnCard : EMAIL_COLOURS.card,
        borderRadius: '4px',
        padding: `${px(12 - TRIM.label12.top)} 32px ${px(12 - TRIM.label12.bottom)}`,
        display: 'inline-block',
        margin: '0 8px 8px 0',
      }}
    >
      {children}
    </Button>
  )
}

/** A label (Label 12) over its lines, 16 between them (Figma's SessionSection, BeforeYouArriveSection, FindUsSection). */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={TEXT.label12}>{children}</Text>
}

/** Lines of Copy 14, 8 between them (Figma's SessionSection body: one text whose paragraphs are 8 apart, untrimmed between). */
export function Lines({ lines, top }: { lines: string[]; top: number }) {
  return (
    <>
      {lines.map((line, index) => (
        <Text key={index} style={{ ...TEXT.copy14, paddingTop: px(index === 0 ? top : 8) }}>
          {line}
        </Text>
      ))}
    </>
  )
}

/**
 * W94a (WQ257): a section's body that starts with its session's (or event's) name, on a line of its own, drawn as the
 * order confirmation's booking card draws its title (Label 12, uppercase: Figma's PurchaseCard Title), 16 under the
 * section's label as any body is; then its lines (Copy 14, 8 apart) 16 under the name, as the card's line is under its
 * title. Figma draws no email with it: built from those two (the generic format's emails only; Wayne's eye, the W94a
 * report).
 */
export function NamedLines({ name, lines }: { name: string; lines: string[] }) {
  return (
    <>
      <Text style={{ ...TEXT.label12, paddingTop: px(between('label12', 'label12', 16)) }}>{name}</Text>
      <Lines lines={lines} top={between('label12', 'copy14', 16)} />
    </>
  )
}

/** W141 (WQ521): a point that starts with a label in bold ("Arrival:"), then its words. */
export type ArrivalPoint = { label: string; text: string }

/**
 * "Before you arrive:" and its points (Copy 14, a bullet each, 4 between). W141: a point may start with its label in
 * bold, 700 as the generic email's bold words are (most mail clients show a fallback font, which has no medium).
 */
export function BeforeYouArrive({ points, top }: { points: ReadonlyArray<string | ArrivalPoint>; top: number }) {
  return (
    <Block top={top}>
      <SectionTitle>{SHARED_WORDS.beforeYouArrive}</SectionTitle>
      <table role="presentation" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'collapse', marginTop: px(between('label12', 'copy14', 16)) }}>
        <tbody>
          {points.map((point, index) => (
            <tr key={index}>
              <td style={{ ...TEXT.copy14, width: '21px', verticalAlign: 'top', paddingTop: index === 0 ? 0 : '4px', textAlign: 'center' }}>•</td>
              <td style={{ ...TEXT.copy14, verticalAlign: 'top', paddingTop: index === 0 ? 0 : '4px' }}>
                {typeof point === 'string' ? (
                  point
                ) : (
                  <>
                    <strong style={{ fontWeight: 700 }}>{point.label}</strong>
                    {` ${point.text}`}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Block>
  )
}

/** "Find us at:" and the club's address, underlined, a link to the map, with Figma's arrow. */
export function FindUs({ site, top }: { site: string; top: number }) {
  return (
    <Block top={top}>
      <SectionTitle>{SHARED_WORDS.findUs}</SectionTitle>
      <Text style={{ ...TEXT.copy12, paddingTop: px(between('label12', 'copy12', 16)) }}>
        <Link href={CLUB_MAP_URL} style={{ ...TEXT.copy12, textDecoration: 'underline' }}>
          {CLUB_ADDRESS}
        </Link>
        &nbsp;
        <Img src={`${site}${FIND_US_ARROW.path}`} width={String(FIND_US_ARROW.width)} height={String(FIND_US_ARROW.height)} alt="" style={{ display: 'inline-block', border: 0, verticalAlign: 'baseline' }} />
      </Text>
    </Block>
  )
}

/** The help line (Copy 12), the content's last block, 32 above the footer. */
export function HelpLine({ top }: { top: number }) {
  return (
    <Block top={top} bottom={32 - TRIM.copy12.bottom}>
      <Text style={TEXT.copy12}>{SHARED_WORDS.help}</Text>
    </Block>
  )
}
