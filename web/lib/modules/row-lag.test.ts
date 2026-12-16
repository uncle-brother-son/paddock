import { describe, expect, it } from 'vitest'

import { ROW_SPEED, rowLag } from './scroll'

// Brief W107, item 2 (WQ328): how far a row of Facilities is held back, from where the page is scrolled to. Plain
// numbers in and out: nothing here reads a page.

describe('Facilities: a row that has reached the top goes on at 0.65 of the scroll (WQ328)', () => {
  // Figma's row, 560 tall, in a window 900 tall. `top`: where the row would be with nothing holding it back.
  const lag = (top: number, edge = 0, height = 560, windowHeight = 900) => rowLag({ top, height, edge, windowHeight })
  /** Where its top is seen. */
  const seen = (top: number, edge = 0, height = 560, windowHeight = 900) => top + lag(top, edge, height, windowHeight)

  it('the speed is 0.65', () => {
    expect(ROW_SPEED).toBe(0.65)
  })

  it('until its top reaches the top of the window it scrolls as everything does', () => {
    expect([lag(900), lag(340), lag(1), lag(0)]).toEqual([0, 0, 0, 0])
  })

  it('from there it goes 65px for every 100 the page does, with no jump as it starts', () => {
    expect(seen(-1)).toBeCloseTo(-0.65, 10)
    expect(seen(-100)).toBeCloseTo(-65, 10)
    expect(seen(-400)).toBeCloseTo(-260, 10)
    expect(seen(-200) - seen(-300)).toBeCloseTo(65, 10)
  })

  it('under a header that stays it starts at the foot of the header, not at the top of the window', () => {
    expect([lag(73, 73), lag(74, 73)]).toEqual([0, 0])
    expect(seen(-27, 73)).toBeCloseTo(73 - 65, 10)
    // With no header kept, the same place has only just passed the window's top.
    expect(seen(-27)).toBeCloseTo(-27 * 0.65, 10)
  })

  it('the next row, still at full speed, passes over its lower part and has covered it whole as it reaches the same edge', () => {
    for (const edge of [0, 73]) {
      const next = (scrolled: number) => edge + 560 - scrolled
      const foot = (scrolled: number) => seen(edge - scrolled, edge) + 560
      expect(foot(0) - next(0)).toBe(0)
      expect(foot(200) - next(200)).toBeCloseTo(70, 10)
      expect(foot(560) - next(560)).toBeCloseTo(196, 10)
      // All of it that is still under the edge is under the next row.
      expect(next(560)).toBe(edge)
    }
  })

  it('the lag ends when the row is out of view: its foot has gone off the top of the window, and it is held back no further', () => {
    for (const edge of [0, 73]) {
      const gone = (edge + 560) / 0.65
      expect(seen(edge - gone, edge) + 560).toBeCloseTo(0, 10)
      const most = lag(edge - gone, edge)
      expect(most).toBeCloseTo(0.35 * gone, 10)
      expect(lag(edge - gone + 10, edge)).toBeLessThan(most)
      expect([lag(edge - gone - 10, edge), lag(-99999, edge)]).toEqual([most, most])
    }
  })

  it('a row taller than the window starts when its foot has come up to the window\'s foot, so all of it can be seen', () => {
    // 700 tall in 600: at -100 its foot is at 600.
    expect([lag(0, 0, 700, 600), lag(-100, 0, 700, 600)]).toEqual([0, 0])
    expect(seen(-200, 0, 700, 600)).toBeCloseTo(-165, 10)
    // Under a header that stays, a row as tall as the window is taller than the room there is.
    expect([lag(0, 57, 600, 600), lag(57, 57, 600, 600)]).toEqual([0, 0])
    expect(lag(-100, 57, 600, 600)).toBeCloseTo(35, 10)
  })
})
