import { describe, expect, it } from 'vitest'

import { backgroundOpacity, currentItem, HOLD_PER_ITEM, middleOfItem } from './scroll'

// Brief W98: what AddOnFeature shows and how far BackgroundScroll's background has faded, from where the page is
// scrolled to. Plain numbers in and out: nothing here reads a page.

describe("AddOnFeature: the current item, from how far the page has scrolled since the module took the window (WQ292)", () => {
  // Three items, each held for 450px: half of a window 900 tall.
  const at = (scrolled: number) => currentItem(scrolled, 450, 3)

  it('each item has half a window of scrolling, the last one too', () => {
    expect(HOLD_PER_ITEM).toBe(0.5)
    expect([at(0), at(449), at(450), at(899), at(900), at(1349)]).toEqual([0, 0, 1, 1, 2, 2])
  })

  it('before the module has the window it is the first, and after it has let go the last', () => {
    expect([at(-2000), at(-1), at(1350), at(99999)]).toEqual([0, 0, 2, 2])
  })

  it('one item, or a module that is not held at all (reduced motion, not yet measured), is always the first', () => {
    expect(currentItem(5000, 450, 1)).toBe(0)
    expect(currentItem(5000, 0, 3)).toBe(0)
    expect(currentItem(0, 450, 0)).toBe(0)
  })

  it('a press on a name goes to the middle of its stretch, which is that item', () => {
    for (const index of [0, 1, 2]) expect(at(middleOfItem(index, 450))).toBe(index)
    expect(middleOfItem(1, 450)).toBe(675)
  })
})

describe('BackgroundScroll: how much of the background is left (WQ293)', () => {
  // Figma's: a module 1800 tall, whose fade runs from 584 to 1428 down it; a window 900 tall, so its middle is at 450.
  const left = (top: number, height = 1800, windowHeight = 900) => backgroundOpacity({ top, height, windowHeight })
  /** Scrolled so that this far down the module is at the middle of the window. */
  const reached = (down: number) => left(450 - down)

  it('it is whole until Figma\'s start reaches the middle of the window, then goes in a straight line', () => {
    expect([reached(0), reached(450), reached(584)]).toEqual([1, 1, 1])
    // The end is 1350, not 1428: there the module's foot is at the window's, and the background would let go.
    const half = (584 + 1350) / 2
    expect(reached(half)).toBeCloseTo(0.5, 5)
    expect(reached(half - 100) - reached(half)).toBeCloseTo(reached(half) - reached(half + 100), 5)
  })

  it('it is gone before the module\'s foot reaches the window\'s, where the background would leave with the page', () => {
    for (const [height, windowHeight] of [[1800, 900], [2400, 1200], [4000, 900], [3000, 700]] as const) {
      const letsGo = windowHeight - height
      expect(left(letsGo, height, windowHeight), `${height} in ${windowHeight}`).toBe(0)
      expect(left(letsGo - 500, height, windowHeight)).toBe(0)
    }
  })

  it('it never starts to go before it has the window, however tall the window', () => {
    for (const [height, windowHeight] of [[1800, 900], [2400, 1200], [2800, 1400]] as const) expect(left(0, height, windowHeight), `${windowHeight}`).toBe(1)
  })

  it('a longer module fades later and more slowly: the same part of the way down it', () => {
    expect(left(450 - 584 * 2, 3600)).toBe(1)
    expect(left(450 - 1428 * 2, 3600)).toBe(0)
    expect(left(450 - 1006 * 2, 3600)).toBeCloseTo(0.5, 5)
  })
})
