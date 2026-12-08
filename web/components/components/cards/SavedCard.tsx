import type { ReactNode } from 'react'

import { PaymentMark } from '@/components/brand/PaymentMark'
import { StatusTag } from '@/components/ui/tags/StatusTag'
import type { SavedCardView } from '@/lib/account/details'

/**
 * Figma "SavedCard" (04 Components, 1080:11873; on Personal info 1062:7950, on a phone 1081:12729): the customer's one
 * saved card, on Surface/Card with 4px corners and 16px all round, twice as wide as it is tall (Figma's 200:100), its
 * three parts spread from top to bottom: the card's mark (PaymentMark, 38 by 24) with its StatusTag at the right
 * ("Expires soon"); "Visa •••• 1234" and 8px under it "Expires 08/28", Copy 12 Text/Primary; and its presses (Replace
 * card, Link 12 Text/Muted Primary: W92h, which opens the Update card popup).
 *
 * Figma's tag is State=warning (Text/Error), which on the card's Surface/Card in Light is 4.13:1 at Label 10, under
 * WCAG AA's 4.5:1 (the a11y check refuses it; as W92a's "Payment needed" and W92c's membership tags): State=default
 * here. Not drawn: "Expired" (the card's last month gone by), and a card whose expiry isn't known yet (no line for it).
 */
export function SavedCard({ card, actions = null }: { card: SavedCardView; /** Its presses (Replace card); null with none. */ actions?: ReactNode }) {
  return (
    <article data-saved-card="" className="flex aspect-[2/1] flex-col items-start justify-between rounded-s bg-surface-card p-16">
      <div className="flex w-full items-start justify-between gap-8">
        {/* At its own size, 38 by 24; a brand with no mark is the word "Card", in Copy 12. */}
        <PaymentMark brand={card.brand} className="text-copy-12 text-text-primary" />
        {card.tag ? <StatusTag className="shrink-0">{card.tag}</StatusTag> : null}
      </div>
      {/* Each line its own text style, so each is trimmed to its capitals and the two sit 8 apart. */}
      <div className="flex flex-col gap-8 text-text-primary">
        <p className="text-copy-12">{card.name}</p>
        {card.expires ? <p className="text-copy-12">{card.expires}</p> : null}
      </div>
      {actions ? <div className="flex gap-16">{actions}</div> : null}
    </article>
  )
}
