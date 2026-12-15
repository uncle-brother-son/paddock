import { describe, expect, it } from 'vitest'
import { VAT_NUMBER, VAT_RATE_PERCENT } from '@/lib/vat'
import { vatIncluded } from './vat'

// Brief W94b (WQ258, WQ263): the VAT a receipt shows, worked out once on the receipt's whole VAT-able amount (never line
// by line), to the penny, half up. Every figure below is checked by hand in its comment: the VAT in a price that
// includes it at 20% is a sixth of it.

describe('W94b: the VAT in a VAT-inclusive amount', () => {
  it('the club: VAT number GB510107360, every price including VAT at 20%', () => {
    expect([VAT_NUMBER, VAT_RATE_PERCENT]).toEqual(['GB510107360', 20])
  })

  it.each([
    // £25.00 / 6 = £4.1666… → £4.17
    [2500, '4.17'],
    // £45.00 / 6 = £7.50 exactly (a monthly renewal)
    [4500, '7.50'],
    // £14.00 / 6 = £2.3333… → £2.33
    [1400, '2.33'],
    // £20.08 / 6 = £3.34666… → £3.35 (two £10.04 lines: a sixth of each, rounded, would be £1.67 + £1.67 = £3.34)
    [2008, '3.35'],
    // £1,234.56 / 6 = £205.76 exactly
    [123456, '205.76'],
  ])('%i pence includes %s of VAT', (pence, vat) => {
    expect(vatIncluded(pence)).toBe(vat)
  })

  it('rounds half up, to the penny: £12.03 / 6 = £2.005 → £2.01; 3p / 6 = 0.5p → 1p; 2p / 6 → 0p', () => {
    expect([vatIncluded(1203), vatIncluded(3), vatIncluded(2), vatIncluded(9)]).toEqual(['2.01', '0.01', '0.00', '0.02'])
  })

  it('nothing VAT-able (nothing, or less than nothing) is no VAT at all: null', () => {
    expect([vatIncluded(0), vatIncluded(-500)]).toEqual([null, null])
  })

  it('takes whole pence only: anything else is a mistake upstream, never rounded away', () => {
    for (const bad of [12.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => vatIncluded(bad)).toThrow()
  })
})
