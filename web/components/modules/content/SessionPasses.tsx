'use client'

import { useId, useState } from 'react'

import { ListSeen } from '@/components/analytics/ListSeen'
import { MembershipPlanCard } from '@/components/components/memberships/MembershipPlanCard'
import { track } from '@/lib/analytics/ga'
import { planItem, withValue } from '@/lib/analytics/items'
import { chosenLevel, type OfferLevel, type SessionPassesContent } from '@/lib/memberships/cards'
import { addToBag, bagPicture, thisPage, type BagLine, type BagShow } from '@/lib/shop/bag'

import { ModuleSection } from './ModuleSection'
import { PlanCardRow } from './PlanCardRow'

/** Figma's four empty Columns each side of the cards from 768px (1842:48612): two cards share the 16 between. */
const INSET_COLUMNS = 4

/** Figma draws two cards: one alone keeps half of the row, in the middle. */
const CARDS_DRAWN = 2

type SessionPassesProps = SessionPassesContent & {
  /** Where "Add to bag" goes: the site's one seam. A story passes its own to see what was added. */
  onAdd?: (line: BagLine, show: BagShow) => unknown
}

/**
 * SessionPasses (W81; Figma "SessionPasses", 05 Modules > Content, 1842:48611; WQ84): the Session Pass cards
 * (MembershipPlanCard) in Sanity's order, laid out by PlanCardRow, with 120px above and below (80px below 768px).
 * Each has its line, its name, an OfferSelector for Core and for All-Access with its price, Add to bag, and a ticked
 * list: first "Valid for N months", how long the pass that is chosen lasts, from the Worker's read; then (W141,
 * WQ521) the card's own lines from Sanity, in the Membership cards' style; with none, that one line. Core is chosen at
 * first on each card. With no card the module draws nothing.
 *
 * Add to bag goes to `addToBag()` with the pass chosen (its Sanity document id): never a price. W90d4 (WQ183): the
 * line keeps the pass type's first Sanity picture, when it has one, for its box in the bag and the checkout's summary
 * (Figma draws a pass's box plain; the card itself has no picture).
 *
 * Figma draws no heading. One an editor gives is the section's h2 for screen readers only, and the cards' names are
 * then h3s under it (h2s without one).
 */
export function SessionPasses({ heading, cards, theme, sectionId, onAdd = addToBag }: SessionPassesProps) {
  const id = useId()
  const [levels, setLevels] = useState<Record<string, OfferLevel>>({})
  if (cards.length === 0) return null
  return (
    <ModuleSection module="session-passes" theme={theme} sectionId={sectionId} {...(heading ? { 'aria-labelledby': `${id}-heading` } : {})} className="@container flex flex-col items-center py-80 md:py-120">
      {heading ? (
        <h2 id={`${id}-heading`} className="sr-only">
          {heading}
        </h2>
      ) : null}
      <PlanCardRow
        insetColumns={INSET_COLUMNS}
        drawn={CARDS_DRAWN}
        cards={cards.map((card) => {
          const level = chosenLevel(card.offers, levels[card.id])
          const chosen = card.offers.find((offer) => offer.level === level)
          return {
            key: card.id,
            card: (
              <MembershipPlanCard
                type={card.line}
                name={card.name}
                headingLevel={heading ? 3 : 2}
                offers={card.offers.map((offer) => ({ value: offer.level, offer: offer.name, info: offer.description, price: offer.price }))}
                chosen={level}
                onChoose={(value) => {
                  setLevels((now) => ({ ...now, [card.id]: value as OfferLevel }))
                  const offer = card.offers.find((one) => one.level === value)
                  if (offer) track('item_option_chosen', { item_id: offer.pass, item_name: card.name, option: 'plan', choice: offer.name, journey: 'pass' })
                }}
                onAdd={() => {
                  // WQ125: the line links back to the page these cards are on (Memberships & Passes).
                  if (!chosen) return
                  onAdd({ sessionPass: chosen.pass }, { name: `${chosen.name} - ${card.name}`, detail: null, note: chosen.validFor, picture: bagPicture(chosen.picture), href: thisPage() })
                  track('add_to_cart', withValue([planItem('pass', card, { id: chosen.pass, level: chosen.level, price: chosen.price })]))
                }}
                features={[...(chosen ? [{ key: 'valid', text: chosen.validFor }] : []), ...card.benefits]}
              />
            ),
          }
        })}
      />
      <ListSeen name="Session passes" cards={cards.flatMap((card) => card.offers.map((offer) => ({ item: planItem('pass', card, { id: offer.pass, level: offer.level, price: offer.price }) })))} />
    </ModuleSection>
  )
}
