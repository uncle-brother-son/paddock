import type { MembershipFeatureSettings } from '@/lib/modules/content'
import type { MembershipCard } from '@/lib/sanity/schemas'
import { inPence, pounds } from '@/lib/shop/money'
import type { ShopPlan } from '@/lib/shop/read'

import { BILLING_NAMES, BILLINGS, membershipCards, type Billing } from './cards'

// W116 (WQ391): what the MembershipFeature module's cards say (Figma 2324:15166), one for each tier: Foal, Yearling,
// Champion. They are made from the same two reads as the Memberships page's cards (lib/memberships/cards.ts): Sanity's
// Membership cards (name, line, benefits) and the Worker's plans on sale with their prices. Nothing about a card is
// typed in the module. Nothing here works a price out: the cheapest is picked by comparing, and written as the site
// writes every price.

/** Figma's third line, where a card lists one Herd benefit for Monthly and another for Yearly (Wayne, 18 Dec). */
export const HERD_LINE = 'Herd benefits after 6 months (Immediate on Yearly)'

/** The words on each card's button, which goes to the Memberships page. */
export const MORE_INFO = 'More info'

/** The module's name for a screen reader when an editor gives it none. */
export const MEMBERSHIP_FEATURE_HEADING = 'Memberships'

/** One line of a card's ticked list. */
export type FeatureLine = { key: string; text: string }

export type FeatureCardView = {
  id: string
  name: string
  /** The line above the name ("4 Sessions a month"), null with none. */
  line: string | null
  /** "From £45": the cheapest price the tier is sold at, whichever level and billing that is. */
  from: string
  lines: FeatureLine[]
}

/** Figma's first line: "Monthly or Yearly Membership", or the one way the tier can be bought. */
const billingLine = (billings: readonly Billing[]): string => `${billings.map((billing) => BILLING_NAMES[billing]).join(' or ')} Membership`

/**
 * The cards, in Sanity's order: a tier is shown when the Memberships page would show it (a plan of its on sale).
 * - "From": the least of its plans' monthly and yearly prices.
 * - Its lines: how it can be paid for; then the benefits its card lists under both billings ("4 Sessions a month");
 *   then, where the card lists a benefit for Monthly alone and another for Yearly alone and both can be bought,
 *   Figma's one line for the two (`HERD_LINE`). A card that lists them any other way has them as they are written,
 *   for the billings on sale.
 */
export function membershipFeatureCards({ cards, plans }: { cards: readonly MembershipCard[]; plans: readonly ShopPlan[] }): FeatureCardView[] {
  const onSale = new Map(plans.map((plan) => [plan.sanityId, plan]))
  return membershipCards({ cards, plans }).flatMap((card): FeatureCardView[] => {
    const prices = card.offers.flatMap((offer) => {
      const plan = onSale.get(offer.plan)
      return plan ? [plan.priceMonthly, plan.priceYearly].filter((price) => price !== null) : []
    })
    const cheapest = prices.reduce<string | null>((least, price) => (least === null || inPence(price) < inPence(least) ? price : least), null)
    if (cheapest === null) return []
    const billings = BILLINGS.filter((billing) => card.offers.some((offer) => offer.prices[billing] !== null))
    const listedFor = (showFor: 'both' | Billing): FeatureLine[] => card.benefits.filter((benefit) => benefit.showFor === showFor).map(({ key, text }) => ({ key, text }))
    const [monthly, yearly] = [listedFor('monthly'), listedFor('yearly')]
    const oneForEach = billings.length === BILLINGS.length && monthly.length > 0 && yearly.length > 0
    return [
      {
        id: card.id,
        name: card.name,
        line: card.line,
        from: `From ${pounds(cheapest)}`,
        lines: [{ key: 'billing', text: billingLine(billings) }, ...listedFor('both'), ...(oneForEach ? [{ key: 'herd', text: HERD_LINE }] : billings.flatMap((billing) => (billing === 'monthly' ? monthly : yearly)))],
      },
    ]
  })
}

/** What the MembershipFeature module is given: an editor's settings, the cards, and where "More info" goes (null: no page holds the Memberships). */
export type MembershipFeatureContent = MembershipFeatureSettings & { cards: FeatureCardView[]; moreHref: string | null }
