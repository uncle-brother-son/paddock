import { DEFAULT_SECTION_IDS, sectionIdOf, type SectionSettings } from '@/lib/modules/section'
import type { MembershipCard, MembershipsPage, PassesPage, RichText, SessionPassCard } from '@/lib/sanity/schemas'
import type { CardPicture } from '@/lib/shop/cards'
import { pounds } from '@/lib/shop/money'
import type { ShopLevel, ShopPass, ShopPlan } from '@/lib/shop/read'

// W81 (WQ84-WQ86): what the Memberships and SessionPasses modules show, made from Sanity's cards (their names, lines
// and benefits) and the Worker's read (W80a: which plans and passes are on sale, every price, a yearly price's
// before-price, how long a pass lasts). Nothing here reads either, and nothing here works a price out: a price is
// only written the way the cards write it.

/**
 * W92b: where the account's "Buy a pass" goes: the Session Passes cards, on the page that holds them, at their section
 * ("/memberships-and-passes#passes": the Section ID an editor gave them, else W81's `passes`), as an Event page's "All
 * Events" goes to the events list (WQ60).
 */
export const passesAddress = (page: PassesPage): string => `${page.isHome ? '/' : `/${page.slug}`}#${sectionIdOf(page.sectionId) ?? DEFAULT_SECTION_IDS.sessionPasses}`

/**
 * W92c: where the account's "Rejoin" goes: the Membership cards, on the page that holds them, at their section
 * ("/memberships-and-passes#memberships": the Section ID an editor gave them, else W81's `memberships`).
 */
export const membershipsAddress = (page: MembershipsPage): string => `${page.isHome ? '/' : `/${page.slug}`}#${sectionIdOf(page.sectionId) ?? DEFAULT_SECTION_IDS.memberships}`

/** How a membership is paid for. Monthly comes first, on the switch and when the module opens. */
export type Billing = 'monthly' | 'yearly'
export const BILLINGS: readonly Billing[] = ['monthly', 'yearly']
export const BILLING_NAMES: Record<Billing, string> = { monthly: 'Monthly', yearly: 'Yearly' }

/** The two levels a card offers, in the order it lists them: Core is the one chosen at first. */
export type OfferLevel = 'core' | 'allAccess'
export const OFFER_LEVELS: readonly OfferLevel[] = ['core', 'allAccess']

/**
 * What an OfferSelector says for each level, as Figma writes it on every Membership and Session Pass card
 * (1842:46324, 1842:48611): the level's name, and under it which sessions it covers.
 */
export const OFFER_WORDS: Record<OfferLevel, { name: string; description: string }> = {
  core: { name: 'Core', description: 'Off-Peak and Core times' },
  allAccess: { name: 'All-Access', description: 'Every session, including Peak' },
}

/** The level the Worker must have for the plan or pass a card sells under each name. */
const SHOP_LEVEL: Record<OfferLevel, ShopLevel> = { core: 'core', allAccess: 'all_access' }

/** A price as a card writes it ("£490"), and for a yearly one the price it is struck against ("£540"), null with none. */
export type OfferPrice = { price: string; before: string | null }

/**
 * One level of a Membership card: its plan (the Sanity document id), and its price under each billing, null when it
 * can't be bought that way. W126: `picture`, the plan's first Sanity image as a card draws it, for the membership's
 * line in the bag and the checkout's summary (the card itself draws none); null with none.
 */
export type PlanOffer = { level: OfferLevel; plan: string; name: string; description: string; prices: Record<Billing, OfferPrice | null>; picture: CardPicture | null }

/** A benefit and the billing it is listed under (WQ86). */
export type CardBenefit = { key: string; text: string; showFor: 'both' | Billing }

export type MembershipCardView = {
  id: string
  name: string
  /** The line above the name ("4 Sessions a month"), null with none. */
  line: string | null
  /** The levels on sale, Core first: one or two. */
  offers: PlanOffer[]
  benefits: CardBenefit[]
  herdBenefits: CardBenefit[]
}

const words = (value: string | null): string | null => value?.trim() || null

/** A plan's or a pass's picture by its document id, its own entry only: an id is never read as one of an object's built-in names. */
const pictureIn = (pictures: Readonly<Record<string, CardPicture>>, id: string): CardPicture | null => (Object.hasOwn(pictures, id) ? (pictures[id] ?? null) : null)

/**
 * The Membership cards the site shows, in Sanity's order. A level is offered when the card names a plan for it, that
 * plan is on sale (it is in the Worker's read, which leaves out one with no price) and is of that level in the
 * database: a card never sells a plan under the other level's name. A card with neither level isn't shown. W126:
 * `pictures` are the plans' pictures by their document ids (lib/shop/cards.ts, `cardPicturesById`): each level offered
 * carries its own plan's, or none.
 */
export function membershipCards({ cards, plans, pictures = {} }: { cards: readonly MembershipCard[]; plans: readonly ShopPlan[]; pictures?: Readonly<Record<string, CardPicture>> }): MembershipCardView[] {
  const onSale = new Map(plans.map((plan) => [plan.sanityId, plan]))
  return cards.flatMap((card) => {
    const offers = OFFER_LEVELS.flatMap((level): PlanOffer[] => {
      const id = level === 'core' ? card.corePlan : card.allAccessPlan
      const plan = id === null ? undefined : onSale.get(id)
      if (!plan || plan.level !== SHOP_LEVEL[level]) return []
      const monthly = plan.priceMonthly === null ? null : { price: pounds(plan.priceMonthly), before: null }
      const yearly = plan.priceYearly === null ? null : { price: pounds(plan.priceYearly), before: plan.yearlyBefore === null ? null : pounds(plan.yearlyBefore) }
      return [{ level, plan: plan.sanityId, ...OFFER_WORDS[level], prices: { monthly, yearly }, picture: pictureIn(pictures, plan.sanityId) }]
    })
    if (offers.length === 0) return []
    const listed = (benefits: MembershipCard['benefits']): CardBenefit[] => benefits.flatMap((benefit) => (benefit.text.trim() ? [{ ...benefit, text: benefit.text.trim() }] : []))
    return [{ id: card.id, name: card.name.trim(), line: words(card.line), offers, benefits: listed(card.benefits), herdBenefits: listed(card.herdBenefits) }]
  })
}

/** The billings at least one card can be bought by, Monthly first: with only one there is nothing to switch between. */
export const billingsOf = (cards: readonly MembershipCardView[]): Billing[] => BILLINGS.filter((billing) => cards.some((card) => card.offers.some((offer) => offer.prices[billing] !== null)))

/** A level of a card as it is offered under one billing. */
export type BilledOffer = { level: OfferLevel; plan: string; name: string; description: string; picture: CardPicture | null } & OfferPrice

/** A card under one billing: the levels that can be bought that way, and the benefits listed for it. */
export type BilledCard = { id: string; name: string; line: string | null; offers: BilledOffer[]; benefits: CardBenefit[]; herdBenefits: CardBenefit[] }

/** The cards as they are under one billing. A card with no level to buy that way isn't shown under it. */
export function cardsFor(cards: readonly MembershipCardView[], billing: Billing): BilledCard[] {
  const listed = (benefits: readonly CardBenefit[]) => benefits.filter((benefit) => benefit.showFor === 'both' || benefit.showFor === billing)
  return cards.flatMap((card) => {
    const offers = card.offers.flatMap(({ prices, ...offer }): BilledOffer[] => {
      const price = prices[billing]
      return price ? [{ ...offer, ...price }] : []
    })
    return offers.length === 0 ? [] : [{ id: card.id, name: card.name, line: card.line, offers, benefits: listed(card.benefits), herdBenefits: listed(card.herdBenefits) }]
  })
}

/**
 * The level chosen on a card: the one the visitor picked while it is offered, and Core at first (the first level
 * offered, when the card has no Core or the pick can't be bought under this billing).
 */
export function chosenLevel(offers: readonly { level: OfferLevel }[], picked: OfferLevel | undefined): OfferLevel {
  return offers.find((offer) => offer.level === picked)?.level ?? offers[0]?.level ?? 'core'
}

/** WQ85: the line under the switch, with W80a's largest yearly saving. */
export const saveUpToLine = (percent: number): string => `Save up to ${percent}% yearly`

/** The words over a card's Herd list (Figma: HerdFeatures' Title). */
export const HERD_BENEFITS_TITLE = 'Herd benefits'

/**
 * One level of a Session Pass card: its pass (the Sanity document id), its price, and how long the pass lasts.
 * W90d4 (WQ183): `picture`, the pass type's first Sanity image as a card draws it, for the pass's line in the bag and
 * the checkout's summary (the card itself draws none: Figma's Session Pass card has no picture); null with none.
 */
export type PassOffer = { level: OfferLevel; pass: string; name: string; description: string; price: string; validFor: string; picture: CardPicture | null }

/**
 * A Session Pass card as the site shows it. W141 (WQ521): `benefits`, the card's own ticked lines, listed under its
 * "Valid for" line in Sanity's order, each whatever its "Show for" says (a pass has no billing); none: only that line.
 */
export type PassCardView = { id: string; name: string; line: string | null; offers: PassOffer[]; benefits: PassBenefit[] }

/** One of a Session Pass card's ticked lines (W141). */
export type PassBenefit = { key: string; text: string }

/** W80a's expiry as a card writes it: "Valid for 3 months". */
export const validForLine = (months: number): string => `Valid for ${months} ${months === 1 ? 'month' : 'months'}`

/**
 * The Session Pass cards the site shows, in Sanity's order, by the same rule as the Membership cards. W90d4 (WQ183):
 * `pictures` are the pass types' pictures by their document ids (lib/shop/cards.ts, `cardPicturesById`): each level
 * offered carries its own pass's, or none.
 */
export function passCards({ cards, passes, pictures = {} }: { cards: readonly SessionPassCard[]; passes: readonly ShopPass[]; pictures?: Readonly<Record<string, CardPicture>> }): PassCardView[] {
  const onSale = new Map(passes.map((pass) => [pass.sanityId, pass]))
  return cards.flatMap((card) => {
    const offers = OFFER_LEVELS.flatMap((level): PassOffer[] => {
      const id = level === 'core' ? card.corePass : card.allAccessPass
      const pass = id === null ? undefined : onSale.get(id)
      if (!pass || pass.level !== SHOP_LEVEL[level]) return []
      return [{ level, pass: pass.sanityId, ...OFFER_WORDS[level], price: pounds(pass.price), validFor: validForLine(pass.expiryMonths), picture: pictureIn(pictures, pass.sanityId) }]
    })
    // W141: a line with no words is left out, as a Membership card's is.
    const benefits = card.benefits.flatMap((benefit): PassBenefit[] => (benefit.text.trim() ? [{ key: benefit.key, text: benefit.text.trim() }] : []))
    return offers.length === 0 ? [] : [{ id: card.id, name: card.name.trim(), line: words(card.line), offers, benefits }]
  })
}

/** Whether a rich text has any words: a note of empty paragraphs is no note. */
export const hasWords = (text: RichText): boolean => text.some((block) => block.children.some((span) => span.text.trim() !== ''))

/** What the Memberships module is given: its section, its heading (for screen readers), the saving, the cards and the note. */
export type MembershipsContent = SectionSettings & { heading: string | null; saveUpTo: number | null; cards: MembershipCardView[]; note: RichText }

/** What the SessionPasses module is given: its section, its heading (for screen readers) and the cards. */
export type SessionPassesContent = SectionSettings & { heading: string | null; cards: PassCardView[] }
