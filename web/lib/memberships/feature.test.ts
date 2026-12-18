import { describe, expect, it } from 'vitest'

import type { MembershipCard } from '@/lib/sanity/schemas'
import type { ShopPlan } from '@/lib/shop/read'

import { HERD_LINE, membershipFeatureCards } from './feature'

// W116 (WQ391): the MembershipFeature module's cards, one a tier, from the Membership cards and the plans on sale.

const benefit = (key: string, text: string, showFor: 'both' | 'monthly' | 'yearly' = 'both') => ({ key, text, showFor })

/** A Membership card as the live ones are: one benefit for both billings, one for Monthly, one for Yearly. */
const card = (name: string, line: string): MembershipCard => ({
  id: `membershipCard-${name.toLowerCase()}`,
  name,
  line,
  corePlan: `plan-${name.toLowerCase()}-core`,
  allAccessPlan: `plan-${name.toLowerCase()}-all`,
  benefits: [benefit('b1', line), benefit('b3', 'Herd benefits after 6 months', 'monthly'), benefit('b4', 'Immediate Herd benefits', 'yearly')],
  herdBenefits: [],
})

const plan = (sanityId: string, level: ShopPlan['level'], priceMonthly: string | null, priceYearly: string | null): ShopPlan => ({
  sanityId,
  level,
  priceMonthly,
  priceYearly,
  yearlyBefore: null,
  sessionsPerMonth: 4,
  addonsIncluded: 1,
})

const CARDS = [card('Foal', '4 Sessions a month'), card('Yearling', '8 Sessions a month'), card('Champion', 'Unlimited sessions')]
const PLANS = [
  plan('plan-champion-all', 'all_access', '149.00', '1600.00'),
  plan('plan-champion-core', 'core', '109.00', '1100.00'),
  plan('plan-foal-all', 'all_access', '59.00', '630.00'),
  plan('plan-foal-core', 'core', '45.00', '490.00'),
  plan('plan-yearling-all', 'all_access', '105.00', '1100.00'),
  plan('plan-yearling-core', 'core', '79.00', '850.00'),
]

describe("MembershipFeature's cards", () => {
  it("are Figma's: a card a tier in Sanity's order, with its line, its name, its cheapest price and three lines", () => {
    expect(membershipFeatureCards({ cards: CARDS, plans: PLANS })).toEqual([
      { id: 'membershipCard-foal', name: 'Foal', line: '4 Sessions a month', from: 'From £45', lines: [{ key: 'billing', text: 'Monthly or Yearly Membership' }, { key: 'b1', text: '4 Sessions a month' }, { key: 'herd', text: HERD_LINE }] },
      { id: 'membershipCard-yearling', name: 'Yearling', line: '8 Sessions a month', from: 'From £79', lines: [{ key: 'billing', text: 'Monthly or Yearly Membership' }, { key: 'b1', text: '8 Sessions a month' }, { key: 'herd', text: HERD_LINE }] },
      { id: 'membershipCard-champion', name: 'Champion', line: 'Unlimited sessions', from: 'From £109', lines: [{ key: 'billing', text: 'Monthly or Yearly Membership' }, { key: 'b1', text: 'Unlimited sessions' }, { key: 'herd', text: HERD_LINE }] },
    ])
    expect(HERD_LINE).toBe('Herd benefits after 6 months (Immediate on Yearly)')
  })

  it('"From" is the least of every price the tier is sold at, compared as money and written as the site writes a price', () => {
    const from = (plans: ShopPlan[]) => membershipFeatureCards({ cards: [CARDS[0]!], plans })[0]?.from
    // As numbers, not as words: £9.50 is less than £45 though "9" comes after "4".
    expect(from([plan('plan-foal-core', 'core', '45.00', '490.00'), plan('plan-foal-all', 'all_access', '9.50', '630.00')])).toBe('From £9.50')
    // All-Access can be the cheaper, and so can a yearly price.
    expect(from([plan('plan-foal-core', 'core', '45.00', null), plan('plan-foal-all', 'all_access', '40.00', null)])).toBe('From £40')
    expect(from([plan('plan-foal-core', 'core', '45.00', '30.00')])).toBe('From £30')
    // A plan not on sale is not counted, cheap as it was.
    expect(from([plan('plan-foal-all', 'all_access', '59.00', '630.00'), plan('plan-other-core', 'core', '1.00', '1.00')])).toBe('From £59')
  })

  it('a tier with no plan on sale has no card, and with none on sale there are no cards', () => {
    expect(membershipFeatureCards({ cards: CARDS, plans: PLANS.filter((one) => !one.sanityId.includes('yearling')) }).map((one) => one.name)).toEqual(['Foal', 'Champion'])
    expect(membershipFeatureCards({ cards: CARDS, plans: [] })).toEqual([])
    expect(membershipFeatureCards({ cards: CARDS, plans: [plan('plan-foal-core', 'core', null, null)] })).toEqual([])
  })

  it("sold one way only, a card says which, and lists that billing's own benefit as it is written", () => {
    const lines = (plans: ShopPlan[]) => membershipFeatureCards({ cards: [CARDS[0]!], plans })[0]?.lines.map((line) => line.text)
    expect(lines([plan('plan-foal-core', 'core', '45.00', null)])).toEqual(['Monthly Membership', '4 Sessions a month', 'Herd benefits after 6 months'])
    expect(lines([plan('plan-foal-core', 'core', null, '490.00')])).toEqual(['Yearly Membership', '4 Sessions a month', 'Immediate Herd benefits'])
    // One level by the month and the other by the year: both can be bought.
    expect(lines([plan('plan-foal-core', 'core', '45.00', null), plan('plan-foal-all', 'all_access', null, '630.00')])).toEqual(['Monthly or Yearly Membership', '4 Sessions a month', HERD_LINE])
  })

  it("a card that does not list one benefit for each billing has what it lists, and never Figma's line", () => {
    const monthlyOnly: MembershipCard = { ...CARDS[0]!, benefits: [benefit('b1', '4 Sessions a month'), benefit('b2', 'A sauna hat'), benefit('b3', 'Herd benefits after 6 months', 'monthly')] }
    expect(membershipFeatureCards({ cards: [monthlyOnly], plans: PLANS })[0]?.lines.map((line) => line.text)).toEqual(['Monthly or Yearly Membership', '4 Sessions a month', 'A sauna hat', 'Herd benefits after 6 months'])
    const none: MembershipCard = { ...CARDS[0]!, benefits: [] }
    expect(membershipFeatureCards({ cards: [none], plans: PLANS })[0]?.lines.map((line) => line.text)).toEqual(['Monthly or Yearly Membership'])
  })
})
