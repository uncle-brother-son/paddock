import { membershipFeatureCards, type FeatureCardView, type MembershipFeatureContent } from '@/lib/memberships/feature'
import type { MembershipCard } from '@/lib/sanity/schemas'

import { SAMPLE_PICTURE } from './sample-media'
import { SAMPLE_MEMBERSHIP_DOCUMENTS, SAMPLE_PLANS } from './sample-memberships'

// For the MembershipFeature module's stories (W116): Sanity's Membership cards as the live ones are (one benefit under
// both billings, one for Monthly, one for Yearly) with the live prices, put together by the site's own rule
// (lib/memberships/feature.ts), so a story shows Figma's cards (2324:15166) as a page would make them.

/** The Memberships stories' documents without their second line, which the live cards do not have. */
export const SAMPLE_FEATURE_DOCUMENTS: MembershipCard[] = SAMPLE_MEMBERSHIP_DOCUMENTS.map((card) => ({ ...card, benefits: card.benefits.filter((benefit) => benefit.key !== 'b2') }))

export const SAMPLE_FEATURE_CARDS: FeatureCardView[] = membershipFeatureCards({ cards: SAMPLE_FEATURE_DOCUMENTS, plans: SAMPLE_PLANS })

/** Where the stories' "More info" goes: the Memberships on their page. */
export const SAMPLE_MEMBERSHIPS_ADDRESS = '/memberships-and-passes#memberships'

export const SAMPLE_MEMBERSHIP_FEATURE: MembershipFeatureContent = {
  heading: null,
  background: { picture: { ...SAMPLE_PICTURE, alt: 'Four people laughing on a sauna bench' }, video: null },
  cards: SAMPLE_FEATURE_CARDS,
  moreHref: SAMPLE_MEMBERSHIPS_ADDRESS,
  theme: null,
  sectionId: null,
}

/** The tiers sold by the month only: each card says so, and lists Monthly's own benefit as it is written. */
export const SAMPLE_FEATURE_CARDS_MONTHLY_ONLY: FeatureCardView[] = membershipFeatureCards({ cards: SAMPLE_FEATURE_DOCUMENTS, plans: SAMPLE_PLANS.map((one) => ({ ...one, priceYearly: null, yearlyBefore: null })) })
