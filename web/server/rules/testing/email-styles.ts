// Brief W94a item 3 (WQ257): how an email's HTML draws a piece of its text, for the tests that hold every booking email
// to drawing its session's (or event's) name as the order confirmation's booking card draws its title: Figma's
// PurchaseCard Title, Label 12 (GT America Medium, 12px, uppercase, 0.3px apart; read 11 Dec 2026). The reference is
// read from the card itself (lib/email/order-confirmation.tsx), never typed out here.
import { createElement } from 'react'
import { render } from 'react-email'
import { PurchaseCardBlock } from '@/lib/email/order-confirmation'

/** What draws a piece of text; its place (padding, margin, alignment) apart. */
const TEXT_PROPERTIES = new Set(['font-family', 'font-variant-numeric', 'font-weight', 'font-size', 'line-height', 'letter-spacing', 'text-transform', 'color'])

/** A piece of text as React writes it in HTML (its escapes), then as a pattern. */
const patternOf = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll("'", '&#x27;')
    .replaceAll('"', '&quot;')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Its text properties, in one order (a paragraph's are written in another order than a cell's). */
const textStyle = (style: string): string =>
  style
    .split(';')
    .filter((rule) => TEXT_PROPERTIES.has(rule.slice(0, rule.indexOf(':'))))
    .sort()
    .join(';')

/** A style as written in HTML, read back (its quotes' escapes end in `;`, which parts the rules). */
const unescaped = (style: string): string => style.replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&')

/** The whole style of each element (a paragraph or a cell) whose whole text is `text`, in the HTML's order. */
export function stylesOf(html: string, text: string): string[] {
  const pattern = new RegExp(`<(p|td)\\b[^>]*?\\sstyle="([^"]*)"[^>]*>${patternOf(text)}</\\1>`, 'g')
  return [...html.matchAll(pattern)].map((match) => unescaped(match[2] ?? ''))
}

/** The text style of each element (a paragraph or a cell) whose whole text is `text`, in the HTML's order. */
export const textStylesOf = (html: string, text: string): string[] => stylesOf(html, text).map(textStyle)

/** How far below the block before it each such element starts (its `padding-top`; none: ''). */
export const paddingTopsOf = (html: string, text: string): string[] =>
  stylesOf(html, text).map((style) => style.split(';').find((rule) => rule.startsWith('padding-top:'))?.slice('padding-top:'.length) ?? '')

/** The order confirmation's booking card's title as the card draws it (its text style). */
export async function cardTitleStyle(): Promise<string> {
  const html = await render(createElement(PurchaseCardBlock, { card: { title: 'Sauna', tag: 'Upcoming', rows: [] } }))
  const [style, ...more] = textStylesOf(html, 'Sauna')
  if (!style || more.length > 0) throw new Error('The booking card drew its title other than once')
  return style
}
