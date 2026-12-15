import { describe, expect, it } from 'vitest'

import { isDrag, nearestStop, nextStop } from '@/lib/motion/strip'

import { cardAt, loopOf, sameCardAtHome, slotNearest } from './loop'

// Brief W100 (WQ302): FeatureGallery's endless row. Where it stands is a number of places along; which card that is,
// which card a drag of so many pixels ends on, both ways round, and what is a drag and what is a click.

/** One card and the gap after it, on Figma's two frames. */
const DESKTOP = 759 + 67
const PHONE = 236 + 8

/** Every place of a row of `count` cards, `pitch` apart. */
const stopsOf = (count: number, pitch: number) => Array.from({ length: loopOf(count).slots }, (_, slot) => slot * pitch)

/** The card in the middle after the row, at rest on its first card, is dragged `pixels` (leftwards: onwards) and let go of while still. */
const heldAfter = (count: number, pitch: number, pixels: number) => cardAt(nearestStop(stopsOf(count, pitch), loopOf(count).first * pitch + pixels) / pitch, count)

/** The same, let go of while it is moving that way. */
const thrownAfter = (count: number, pitch: number, pixels: number) => {
  const stops = stopsOf(count, pitch)
  return cardAt(nextStop(stops, loopOf(count).first * pitch + pixels, pixels > 0, stops.at(-1)!) / pitch, count)
}

describe('which card is in the middle after a drag', () => {
  it('held still and let go of: the nearest card, whichever way', () => {
    for (const pitch of [DESKTOP, PHONE]) {
      expect([0, 0.49, 0.51, 1, 1.49, 1.51].map((cards) => heldAfter(4, pitch, cards * pitch))).toEqual([0, 0, 1, 1, 1, 2])
      expect([-0.49, -0.51, -1.49, -1.51].map((cards) => heldAfter(4, pitch, cards * pitch))).toEqual([0, 3, 3, 2])
    }
  })

  it('let go of while moving: the next card that way, however short the drag', () => {
    expect([10, 400, 800, 830].map((pixels) => thrownAfter(3, DESKTOP, pixels))).toEqual([1, 1, 1, 2])
    expect([-10, -400, -800, -830].map((pixels) => thrownAfter(3, DESKTOP, pixels))).toEqual([2, 2, 2, 1])
  })

  it('it goes round both ways: after the last card the first, before the first the last, again and again', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((cards) => heldAfter(3, PHONE, cards * PHONE))).toEqual([1, 2, 0, 1, 2, 0, 1])
    expect([-1, -2, -3, -4, -5, -6, -7].map((cards) => heldAfter(3, PHONE, cards * PHONE))).toEqual([2, 1, 0, 2, 1, 0, 2])
  })
})

describe('the endless row', () => {
  it('each card stands at its place nearest the middle, so the middle has a card on both sides of it', () => {
    const round = (middle: number, count: number) => Array.from({ length: count }, (_, card) => slotNearest(card, middle, count))
    // At the start: the first card in the middle, the second at its right, the last at its left.
    expect(round(0, 3)).toEqual([0, 1, -1])
    expect(round(0, 5)).toEqual([0, 1, 2, -2, -1])
    // Ten along is the second card of three: the first is now at its left and the third at its right.
    expect(round(10, 3)).toEqual([9, 10, 11])
    for (const count of [3, 4, 5, 8]) {
      for (let middle = 40; middle < 60; middle += 0.25) {
        const places = round(middle, count)
        // Its own card every time, never two in one place, and the nearest ones with no gap between them.
        expect(places.map((slot) => cardAt(slot, count))).toEqual(Array.from({ length: count }, (_, card) => card))
        expect(new Set(places).size).toBe(count)
        expect(Math.max(...places) - Math.min(...places)).toBe(count - 1)
        expect(Math.abs(places[cardAt(Math.round(middle), count)]! - middle)).toBeLessThanOrEqual(0.5)
      }
    }
  })

  it.each([
    ['desktop', 1440, 759, DESKTOP],
    ['phone', 390, 236, PHONE],
  ])("three cards are enough for Figma's %s: one that moves to the other side is out of the window on both", (_, window, card, pitch) => {
    // A card changes sides when it is half the row from the middle. There, not even its edge is in the window.
    expect((3 * pitch) / 2).toBeGreaterThan(window / 2 + card / 2)
    expect((2 * pitch) / 2).toBeLessThan(window / 2 + card / 2)
  })

  it('it starts on the first card with many cards of room each way, and at rest goes back there on the same card', () => {
    for (const count of [3, 4, 5, 7, 12]) {
      const { slots, first } = loopOf(count)
      expect(cardAt(first, count)).toBe(0)
      expect(first).toBeGreaterThanOrEqual(48)
      expect(slots - 1 - first).toBeGreaterThanOrEqual(48)
      for (const slot of [0, 1, first - 1, first, first + 1, slots - 1]) {
        const home = sameCardAtHome(slot, count)
        expect(cardAt(home, count)).toBe(cardAt(slot, count))
        expect(home).toBeGreaterThanOrEqual(first)
        expect(home).toBeLessThan(first + count)
      }
    }
  })

  it('one card or two do not go round: a place for each, from the first to the last', () => {
    expect([loopOf(1), loopOf(2)]).toEqual([
      { slots: 1, first: 0, endless: false },
      { slots: 2, first: 0, endless: false },
    ])
    expect(loopOf(3).endless).toBe(true)
  })
})

describe('a drag or a click', () => {
  it('a mouse that moves less than 4 pixels sideways is a click; from 4, either way, it is a drag', () => {
    expect([0, 1, 3.9, -3.9].map(isDrag)).toEqual([false, false, false, false])
    expect([4, -4, 60, -300].map(isDrag)).toEqual([true, true, true, true])
  })
})

describe('where a strip settles (GalleryCarousel and FeatureGallery alike)', () => {
  // GalleryCarousel's own places on Figma's desktop: the last two pictures stop short, at the strip's end.
  const stops = [0, 472, 649, 649]

  it('the nearest place, with no speed', () => {
    expect([0, 235, 237, 500, 600, 900].map((at) => nearestStop(stops, at))).toEqual([0, 0, 472, 472, 649, 649])
  })

  it('WQ97: with speed, the next place that way, never back behind it; past the last, the end; before the first, the start', () => {
    expect([0, 100, 471, 472, 562, 649].map((at) => nextStop(stops, at, true, 649))).toEqual([472, 472, 649, 649, 649, 649])
    expect([649, 600, 472, 352, 0].map((at) => nextStop(stops, at, false, 649))).toEqual([472, 472, 0, 0, 0])
  })
})
