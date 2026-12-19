import { connection } from 'next/server'
import { cache } from 'react'

import { readSanity } from '@/lib/sanity/read'
import type { FirstPictures } from '@/lib/sanity/schemas'
import { cardPicturesById } from '@/lib/shop/cards'
import { readShopMembershipsKept } from '@/lib/shop/read'

import { membershipCards, membershipsAddress, passCards, passesAddress, type MembershipCardView, type PassCardView } from './cards'
import { membershipFeatureCards, type FeatureCardView } from './feature'

// W81: what the Memberships and SessionPasses modules read. Names, lines and benefits are Sanity's (the Membership
// and Session Pass cards); which plans and passes are on sale, every price, "Save up to N%" and how long a pass lasts
// are the Worker's (lib/shop/read.ts, at most a minute old). Each is read once for a request. A read that fails
// throws: never an empty row of cards.

/** W92b: where the account's "Buy a pass" goes (the Session Passes cards' page), or null while no page holds them. */
export const readPassesAddress = cache(async (): Promise<string | null> => {
  await connection()
  const page = await readSanity('passesPage')
  return page ? passesAddress(page) : null
})

/** W92c: where the account's "Rejoin" goes (the Membership cards' page), or null while no page holds them. */
export const readMembershipsAddress = cache(async (): Promise<string | null> => {
  await connection()
  const page = await readSanity('membershipsPage')
  return page ? membershipsAddress(page) : null
})

/**
 * The Membership cards to show, with W80a's largest yearly saving (null when no yearly price saves). W126: each plan
 * offered carries its plan's first Sanity picture, for its line in the bag and the checkout's summary (the cards
 * themselves draw none). The pictures may fail without the cards failing: a membership's line then has the plain box.
 */
export const readMembershipCards = cache(async (): Promise<{ cards: MembershipCardView[]; saveUpTo: number | null }> => {
  await connection()
  const [cards, shop, pictures] = await Promise.all([
    readSanity('membershipCards'),
    readShopMembershipsKept(),
    readSanity('planPictures').catch((error: unknown) => {
      console.error("The membership plans' pictures could not be read from Sanity; a membership's line is shown without one.", error)
      return [] as FirstPictures
    }),
  ])
  return { cards: membershipCards({ cards, plans: shop.plans, pictures: cardPicturesById(pictures) }), saveUpTo: shop.saveUpTo }
})

/** W116 (WQ391): the MembershipFeature module's cards, one for each tier on sale, from the same two reads as the Membership cards. */
export const readMembershipFeatureCards = cache(async (): Promise<FeatureCardView[]> => {
  await connection()
  const [cards, shop] = await Promise.all([readSanity('membershipCards'), readShopMembershipsKept()])
  return membershipFeatureCards({ cards, plans: shop.plans })
})

/**
 * The Session Pass cards to show. W90d4 (WQ183): each pass offered carries its pass type's first Sanity picture, for
 * its line in the bag and the checkout's summary (the cards themselves draw none). The pictures may fail without the
 * cards failing: a pass's line then has the plain box.
 */
export const readPassCards = cache(async (): Promise<PassCardView[]> => {
  await connection()
  const [cards, shop, pictures] = await Promise.all([
    readSanity('sessionPassCards'),
    readShopMembershipsKept(),
    readSanity('passTypePictures').catch((error: unknown) => {
      console.error("The session passes' pictures could not be read from Sanity; a pass's line is shown without one.", error)
      return [] as FirstPictures
    }),
  ])
  return passCards({ cards, passes: shop.passes, pictures: cardPicturesById(pictures) })
})
