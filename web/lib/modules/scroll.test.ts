import { describe, expect, it } from 'vitest'

import { backgroundOpacity, currentItem, floatOffset, HOLD_PER_ITEM, middleOfItem, PICTURE_SPEEDS, rowShift, scrolledForShift } from './scroll'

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

describe('BackgroundScroll: each picture floats at a speed of its own (W108, WQ336)', () => {
  // A picture 432 tall in a window 900 tall: in the middle of it at 234.
  const drawn = (top: number, speed: number, height = 432, windowHeight = 900) => top + floatOffset({ top, height, windowHeight, speed })

  it('the speeds are fixed, between 0.85 and 1.2 of the scroll, and no picture goes at the speed of the one beside it', () => {
    expect(PICTURE_SPEEDS).toEqual({ wide: [0.85, 1.1, 1, 1.2], narrow: [0.95, 1.05, 1.15, 1.05] })
    for (const speeds of Object.values(PICTURE_SPEEDS)) speeds.forEach((speed, index) => expect(speed).not.toBe(speeds[(index + 1) % speeds.length]))
  })

  it('in the middle of the window a picture is where Figma has it; scrolled 100 further it has gone 100 of its speed', () => {
    for (const speed of [0.85, 1, 1.2]) {
      expect(drawn(234, speed)).toBeCloseTo(234, 8)
      for (const top of [600, 234, 0, -200]) expect(drawn(top, speed) - drawn(top - 100, speed)).toBeCloseTo(100 * speed, 8)
    }
  })

  it('it has that speed for as long as any of it is in the window, and off either edge is moved no further', () => {
    for (const speed of [0.85, 0.95, 1.1, 1.2]) {
      let before = drawn(5000, speed)
      for (let top = 4999; top > -5000; top -= 1) {
        const now = drawn(top, speed)
        if (Math.min(before, now) < 899 && Math.max(before, now) > -431) expect(before - now, `${speed} at ${top}`).toBeCloseTo(speed, 8)
        before = now
      }
      expect(floatOffset({ top: 5000, height: 432, windowHeight: 900, speed })).toBeCloseTo((speed - 1) * (666 / speed), 8)
      expect(floatOffset({ top: -5000, height: 432, windowHeight: 900, speed })).toBeCloseTo((1 - speed) * (666 / speed), 8)
    }
  })

  /** The least room there is between a picture and the next one down its column, while both are in the window. `first`: the first one's top. */
  const leastRoom = (speeds: readonly number[], next: number, { height, down, windowHeight }: { height: number; down: number; windowHeight: number }) => {
    let least = Infinity
    speeds.forEach((speed, index) => {
      for (let top = windowHeight * 2; top > -windowHeight * 2; top -= 1) {
        const foot = drawn(top, speed, height, windowHeight) + height
        const below = drawn(top + down, speeds[(index + next) % speeds.length]!, height, windowHeight)
        if (foot > 0 && below < windowHeight) least = Math.min(least, below - foot)
      }
    })
    return Math.round(least)
  }

  it('no two meet: on a phone, where each is 64 under the last, there is always some of that left', () => {
    // Four of the six columns wide, 4 by 5, and 64 under it.
    const room = (height: number, windowHeight: number) => leastRoom(PICTURE_SPEEDS.narrow, 1, { height, down: height + 64, windowHeight })
    expect([room(295, 844), room(295, 667), room(328, 932), room(237, 568)]).toEqual([22, 31, 17, 37])
    expect(room(609, 1024)).toBeGreaterThan(8)
  })

  it('nor from 768px, where the two sides are apart and the next on the same side is two on', () => {
    const room = (height: number, windowHeight: number) => leastRoom(PICTURE_SPEEDS.wide, 2, { height, down: height + 240 + 64, windowHeight })
    expect(room(432.5, 900)).toBeGreaterThan(150)
    expect([room(225, 1024), room(432.5, 1300), room(775, 1440)].filter((least) => least < 64)).toEqual([])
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

describe("MembershipFeature: a phone's row of cards goes across in step with the page (W116, WQ391)", () => {
  // A phone 390 wide: the row starts with its first card at the window's right edge (374 past the margin it starts
  // behind) and ends with its third on the grid's last five columns, over 1041px of scrolling.
  const row = { room: 1041, from: 374, to: -667 }

  it('it starts off the window, ends lined up, and between the two goes a pixel for each pixel scrolled', () => {
    expect(rowShift({ ...row, scrolled: 0 })).toBe(374)
    expect(rowShift({ ...row, scrolled: 1041 })).toBe(-667)
    expect(rowShift({ ...row, scrolled: 100 })).toBeCloseTo(274, 6)
    expect(rowShift({ ...row, scrolled: 520.5 })).toBeCloseTo(-146.5, 6)
  })

  it('before the module has the window it is at its start, and after it has let go at its end', () => {
    expect(rowShift({ ...row, scrolled: -300 })).toBe(374)
    expect(rowShift({ ...row, scrolled: 5000 })).toBe(-667)
  })

  it('a module that is not held (reduced motion, 768px and up, not yet measured) has its row at the end', () => {
    expect(rowShift({ scrolled: 0, room: 0, from: 374, to: -667 })).toBe(-667)
    expect(rowShift({ scrolled: 50, room: -10, from: 374, to: 0 })).toBe(0)
  })

  it('the keyboard reaching a card puts the page where the row has that card lined up, and back again', () => {
    for (const scrolled of [0, 313, 677, 1041]) expect(scrolledForShift({ ...row, shift: rowShift({ ...row, scrolled }) })).toBeCloseTo(scrolled, 6)
    // The first card lined up on the last five columns: the row 2 cards and 2 gaps short of its end.
    expect(scrolledForShift({ ...row, shift: -667 + 2 * 364 })).toBeCloseTo(313, 6)
  })

  it('a place the row never has is the nearest it does, and a row that cannot move asks for no scrolling', () => {
    expect(scrolledForShift({ ...row, shift: 900 })).toBe(0)
    expect(scrolledForShift({ ...row, shift: -2000 })).toBe(1041)
    expect(scrolledForShift({ shift: 10, room: 0, from: 374, to: -667 })).toBe(0)
    expect(scrolledForShift({ shift: 10, room: 500, from: 80, to: 80 })).toBe(0)
  })
})
