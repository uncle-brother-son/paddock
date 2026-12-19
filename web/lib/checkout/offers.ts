import type { MembershipCardView, PassCardView } from '@/lib/memberships/cards'
import { bagPicture, type BagShow, type MembershipLine, type SessionPassLine } from '@/lib/shop/bag'

import { CHECKOUT_COPY as COPY } from './words'

// W90a: what "Add a membership or pass" offers (Figma MembershipOfferSection 1157:18617), from the cards the
// Memberships & Passes page shows (W81): the plans and passes on sale, each priced by the Worker (W80a's read, written
// with `pounds`). Each choice says what it adds to the bag and how the bag line reads, as the cards' own Add to bag.

export type Offer =
  | {
      kind: 'membership'
      value: string
      label: string
      note: string | null
      /** Each billing's price as written ("£45"), null when it can't be bought that way. */
      monthly: string | null
      yearly: string | null
      plan: string
      show: BagShow
    }
  | { kind: 'pass'; value: string; label: string; note: string; pass: string; show: BagShow }

export const offerValue = (line: MembershipLine | SessionPassLine): string => ('membershipPlan' in line ? `membership:${line.membershipPlan}` : `pass:${line.sessionPass}`)

/**
 * The choices, memberships first, in the cards' order: "Core - 4 Sessions Membership (From £45)" (the lowest of its
 * prices, the monthly one where there is one), "All-Access - 10 Session Pass (£175)". A Core plan has Figma's Core note;
 * a pass "This pass is valid for 6 months" (its months from W80a's read, `passMonths` by the pass's Sanity id).
 */
export function offers(memberships: readonly MembershipCardView[], passes: readonly PassCardView[], passMonths: Readonly<Record<string, number>>): Offer[] {
  const plans = memberships.flatMap((card) =>
    card.offers.map((offer): Offer => {
      const name = `${offer.name} - ${card.name}`
      const monthly = offer.prices.monthly?.price ?? null
      const yearly = offer.prices.yearly?.price ?? null
      return {
        kind: 'membership',
        value: `membership:${offer.plan}`,
        label: COPY.membershipOption(name, monthly ?? yearly ?? ''),
        note: offer.level === 'core' ? COPY.coreNote : null,
        monthly,
        yearly,
        plan: offer.plan,
        // W126: the plan's picture, as its own card's Add to bag keeps it.
        show: { name, detail: card.line, picture: bagPicture(offer.picture) },
      }
    })
  )
  const sold = passes.flatMap((card) =>
    card.offers.map((offer): Offer => {
      const name = `${offer.name} - ${card.name}`
      const months = passMonths[offer.pass]
      return {
        kind: 'pass',
        value: `pass:${offer.pass}`,
        label: COPY.passOption(name, offer.price),
        note: months === undefined ? offer.validFor : COPY.passValidFor(months),
        pass: offer.pass,
        // W90d4 (WQ183): the pass type's picture, as its own card's Add to bag keeps it.
        show: { name, detail: null, note: offer.validFor, picture: bagPicture(offer.picture) },
      }
    })
  )
  return [...plans, ...sold]
}
