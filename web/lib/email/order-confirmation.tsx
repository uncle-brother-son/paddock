// Brief W89f item 4 (WQ137; W89a plan 6.4): the order confirmation, one per website order, from Figma 05 Emails "Order
// confirmation" (desktop 1194:48829, mobile 1205:26393). In Figma's order: the title and intro; the tracking line only
// when something is posted; View your order; the order number; a PurchaseCard for each thing bought (sessions, events,
// products, gift cards, a membership, a pass); the totals; Download receipt and Get help with this order; "Before you
// arrive" and "Find us" only with a session or an event (the guests' waiver point only with guests); the help line.
// Never a gift card's code (L12): a gift card's card says only where it was sent.
//
// The template is given everything as words (compose.ts makes them from the order read, order-view.ts); it works
// nothing out. Figma draws each card's picture in its box (Object/Product BG). W89f2 (WQ146): a product, an event, a
// gift card and a membership's plan show their first picture from Sanity, given by the composer
// (server/rules/email/pictures.ts); a session or a pass, or a picture Sanity didn't give in time, leaves the box empty, as
// Figma draws it for a session.
// W89f2 (WQ147): the card (`PurchaseCardBlock`) is also the membership welcome's (generic-email.tsx).
import { Img, Section, Text } from 'react-email'
import { Fragment } from 'react'
import { EMAIL_COLOURS } from './sign-in-code'
import { BeforeYouArrive, between, Block, EmailButton, EmailFrame, FindUs, HelpLine, MORE_COLOURS, MUTED, px, TEXT, Title, TRIM } from './parts'

/** Figma's words, and the lead's drafts where Figma has none (WQ139: Wayne approves them on the preview). */
export const ORDER_CONFIRMATION_WORDS = {
  subject: (orderNumber: string) => `Your order ${orderNumber} at The Paddock`,
  title: 'Thanks for your order',
  intro: 'Here’s everything in your order.',
  shippingNote: 'We’ll email you tracking details when your delivery is on its way.',
  viewOrder: 'View your order',
  orderNumber: (orderNumber: string) => `Order number: ${orderNumber}`,
  downloadReceipt: 'Download receipt',
  getHelp: 'Get help with this order',
  totalPaid: 'Total paid',
  sessionPoints: ['Arrive 10 minutes before your session to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
  /** Draft (WQ139): an order with an event and no session. */
  eventPoints: ['Arrive 10 minutes before your event starts to check in.', 'Bring swimwear and a water bottle. Towels and robes can be hired.'],
  guestsPoint: 'Your guests need to sign their waiver before they arrive. We’ve emailed each of them a link.',
} as const

/** A line of a card: a name, a muted note after it, a figure at the right. */
export interface CardRow {
  name: string
  note?: string
  value?: string
}

/** One PurchaseCard: its title and tag, an optional muted line under them, its rows, its lines of text, its buttons. */
export interface PurchaseCard {
  title: string
  tag: string
  /** Muted, under the title ("08:00 - Thursday 12 November - 60 min - Public - Off-Peak - 2 people"). */
  subline?: string
  rows: CardRow[]
  /** Copy 12 lines after the rows; muted ones as Figma's delivery lines. */
  lines?: Array<{ text: string; muted?: boolean }>
  actions?: Array<{ label: string; href: string }>
  /** W89f2: the picture in the box (Sanity's address, sized for it, and its alt text); none: the box is empty. */
  picture?: { src: string; alt: string } | null
}

/** Figma's picture box on a card: 96 by 120. */
const BOX = { width: 96, height: 120 } as const

export interface OrderConfirmationProps {
  site: string
  orderNumber: string
  preview: string
  viewOrderUrl: string
  receiptUrl: string
  /** A mailto to the club with the order number in the subject (L23); none when no club address is set. */
  helpUrl: string | null
  /** Something is posted: the tracking line. */
  posted: boolean
  cards: PurchaseCard[]
  priceLines: CardRow[]
  total: { note: string | null; value: string }
  /** The points of "Before you arrive", with "Find us": only with a session or an event. */
  beforeYouArrive: string[] | null
}

const rowGap = Math.max(0, between('copy12', 'copy12', 8))

function Rows({ rows, top, size = 'copy12', strongValue = false }: { rows: CardRow[]; top: number; size?: 'copy12' | 'copy14'; strongValue?: boolean }) {
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'collapse', marginTop: px(top) }}>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            <td style={{ ...TEXT[size], verticalAlign: 'top', paddingTop: index === 0 ? 0 : px(rowGap) }}>
              {row.name}
              {row.note ? <span style={{ ...MUTED, paddingLeft: '8px' }}>{row.note}</span> : null}
            </td>
            <td style={{ ...TEXT[size], ...(strongValue ? {} : MUTED), verticalAlign: 'top', textAlign: 'right', whiteSpace: 'nowrap', paddingLeft: '8px', paddingTop: index === 0 ? 0 : px(rowGap) }}>{row.value ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/**
 * A card's gaps (16 between its blocks, Figma's CardContent): the first block under the title (Label 12) and each after
 * (Copy 12), and what its buttons follow.
 */
function cardTops(card: PurchaseCard): { subline: number; rows: number; lines: number; actions: number } {
  const present = [Boolean(card.subline), card.rows.length > 0, (card.lines ?? []).length > 0]
  const topAt = (index: number): number => (present.slice(0, index).some(Boolean) ? between('copy12', 'copy12', 16) : between('label12', 'copy12', 16))
  return { subline: topAt(0), rows: topAt(1), lines: topAt(2), actions: 16 - (present.some(Boolean) ? TRIM.copy12.bottom : TRIM.label12.bottom) }
}

/** One PurchaseCard: the picture's box at the left, then its title and tag, sublines, rows, lines and buttons. */
export function PurchaseCardBlock({ card }: { card: PurchaseCard }) {
  const tops = cardTops(card)
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'separate', backgroundColor: EMAIL_COLOURS.card, borderRadius: '4px' }}>
      <tbody>
        <tr>
          <td style={{ padding: '16px', verticalAlign: 'top', width: px(BOX.width) }}>
            {card.picture ? (
              // The box's colour behind it while it loads, or where a mail client doesn't show pictures (its alt text then).
              <Img
                src={card.picture.src}
                width={String(BOX.width)}
                height={String(BOX.height)}
                alt={card.picture.alt}
                style={{ display: 'block', width: px(BOX.width), height: px(BOX.height), border: 0, borderRadius: '4px', backgroundColor: MORE_COLOURS.productBg, ...TEXT.label10 }}
              />
            ) : (
              <div style={{ width: px(BOX.width), height: px(BOX.height), backgroundColor: MORE_COLOURS.productBg, borderRadius: '4px' }} />
            )}
          </td>
          {/* 16 inside the card: the title's capitals 16 below its top; at the bottom a button's own 8 below it, or a line's descent, counts. */}
          <td style={{ padding: `${px(16 - TRIM.label12.top)} 16px ${px(card.actions && card.actions.length > 0 ? 8 : 16 - TRIM.copy12.bottom)} 0`, verticalAlign: 'top' }}>
            <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'collapse' }}>
              <tbody>
                <tr>
                  <td style={{ ...TEXT.label12, verticalAlign: 'top' }}>{card.title}</td>
                  <td style={{ verticalAlign: 'top', textAlign: 'right', whiteSpace: 'nowrap', paddingLeft: '8px' }}>
                    <span style={{ ...TEXT.label10, backgroundColor: MORE_COLOURS.cardOnCard, borderRadius: '4px', padding: `${px(4 - TRIM.label10.top)} 6px ${px(4 - TRIM.label10.bottom)}`, display: 'inline-block' }}>{card.tag}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            {card.subline ? <Text style={{ ...TEXT.copy12, ...MUTED, paddingTop: px(tops.subline) }}>{card.subline}</Text> : null}
            {card.rows.length > 0 ? <Rows rows={card.rows} top={tops.rows} /> : null}
            {(card.lines ?? []).map((line, index) => (
              <Text key={index} style={{ ...TEXT.copy12, ...(line.muted ? MUTED : {}), paddingTop: px(index === 0 ? tops.lines : rowGap) }}>
                {line.text}
              </Text>
            ))}
            {card.actions && card.actions.length > 0 ? (
              <Section style={{ paddingTop: px(tops.actions) }}>
                {card.actions.map((action) => (
                  <EmailButton key={action.label} href={action.href} kind="secondary" onCard>
                    {action.label}
                  </EmailButton>
                ))}
              </Section>
            ) : null}
          </td>
        </tr>
      </tbody>
    </table>
  )
}

/** Cards one under another, 8 apart (Figma's PurchaseCard list). */
export function PurchaseCards({ cards }: { cards: PurchaseCard[] }) {
  return (
    <>
      {cards.map((card, index) => (
        <Fragment key={index}>
          {index > 0 ? <div style={{ height: '8px', lineHeight: '8px', fontSize: '1px' }}>&nbsp;</div> : null}
          <PurchaseCardBlock card={card} />
        </Fragment>
      ))}
    </>
  )
}

export function OrderConfirmationEmail(props: OrderConfirmationProps) {
  const words = ORDER_CONFIRMATION_WORDS
  return (
    <EmailFrame site={props.site} preview={props.preview}>
      <Title>{words.title}</Title>
      <Block top={between('h1', 'copy14')}>
        <Text style={TEXT.copy14}>{words.intro}</Text>
      </Block>
      {props.posted ? (
        <Block top={between('copy14', 'copy14')}>
          <Text style={TEXT.copy14}>{words.shippingNote}</Text>
        </Block>
      ) : null}
      <Block top={32 - TRIM.copy14.bottom}>
        <EmailButton href={props.viewOrderUrl}>{words.viewOrder}</EmailButton>
      </Block>
      {/* The button's own 8 below it (EmailButton's margin) is part of Figma's 32. */}
      <Block top={32 - 8 - TRIM.label12.top}>
        <Text style={TEXT.label12}>{words.orderNumber(props.orderNumber)}</Text>
      </Block>
      <Block top={32 - TRIM.label12.bottom}>
        <PurchaseCards cards={props.cards} />
      </Block>
      <Block top={32 - TRIM.copy12.top}>
        <Rows rows={props.priceLines} top={0} />
        <Rows rows={[{ name: words.totalPaid, ...(props.total.note ? { note: props.total.note } : {}), value: props.total.value }]} top={Math.max(0, between('copy12', 'copy14', 12))} size="copy14" strongValue />
      </Block>
      <Block top={32 - TRIM.copy14.bottom}>
        <EmailButton href={props.receiptUrl} kind="secondary">
          {words.downloadReceipt}
        </EmailButton>
        {props.helpUrl ? (
          <EmailButton href={props.helpUrl} kind="secondary">
            {words.getHelp}
          </EmailButton>
        ) : null}
      </Block>
      {props.beforeYouArrive ? (
        <>
          <BeforeYouArrive points={props.beforeYouArrive} top={32 - 8 - TRIM.label12.top} />
          <FindUs site={props.site} top={between('copy14', 'label12')} />
          <HelpLine top={between('copy12', 'copy12')} />
        </>
      ) : (
        <HelpLine top={32 - 8 - TRIM.copy12.top} />
      )}
    </EmailFrame>
  )
}

export default OrderConfirmationEmail
