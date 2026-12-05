import { describe, expect, it } from 'vitest'
import { bonusPerLine, spendable } from './addon-credits'

// Brief W92c2 (WQ201): the spend order's arithmetic. A membership's add-on credits are its credit period's own and the
// bonus the club gave; a spend takes the period's own first, line by line in the order given, then the bonus. The
// database side (the claim's own guard, and each give-back) is in addon-credits-routes.test.ts and
// testing/migration-042.test.ts.

describe("W92c2 (WQ201): the period's own add-on credits first, then the bonus", () => {
  it('line by line: each line takes what is left of the period’s own, and the rest from bonus', () => {
    expect(bonusPerLine(1, [1, 2])).toEqual([0, 2])
    expect(bonusPerLine(2, [1, 2])).toEqual([0, 1])
    expect(bonusPerLine(1, [2, 1])).toEqual([1, 1])
    expect(bonusPerLine(0, [3])).toEqual([3])
    expect(bonusPerLine(5, [2, 2])).toEqual([0, 0])
    expect(bonusPerLine(1, [])).toEqual([])
    // A count below zero (never, by the database's check) gives nothing of its own.
    expect(bonusPerLine(-1, [1])).toEqual([1])
  })

  it('what a membership can spend: both together; no bonus read counts none', () => {
    expect(spendable({ addon_credits_remaining: 1, bonus_addon_credits: 2 })).toBe(3)
    expect(spendable({ addon_credits_remaining: 0, bonus_addon_credits: 2 })).toBe(2)
    expect(spendable({ addon_credits_remaining: 1 })).toBe(1)
    expect(spendable({ addon_credits_remaining: 1, bonus_addon_credits: null })).toBe(1)
  })
})
