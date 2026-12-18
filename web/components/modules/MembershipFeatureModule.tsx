import { MembershipFeature } from '@/components/modules/content/MembershipFeature'
import { readMembershipFeatureCards, readMembershipsAddress } from '@/lib/memberships/pages'
import type { MembershipFeatureSettings } from '@/lib/modules/content'

/**
 * The MembershipFeature module (brief W116, WQ391): a card for each membership tier over an editor's picture. The cards
 * are read here, from the same Membership cards and plans on sale as the Memberships page's, and "More info" goes to
 * the page that holds the Memberships. With no tier on sale it draws nothing.
 */
export async function MembershipFeatureModule(settings: MembershipFeatureSettings) {
  const [cards, moreHref] = await Promise.all([readMembershipFeatureCards(), readMembershipsAddress()])
  return <MembershipFeature {...settings} cards={cards} moreHref={moreHref} />
}
