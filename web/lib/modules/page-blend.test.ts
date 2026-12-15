import { describe, expect, it } from 'vitest'

import { readGlobalsCss, ruleNamed } from '@/lib/design/read-stylesheet'

import { amountFor, blendAt, mixOf, PAGE_BLENDING, THEME_COLOURS, themePlan, type ThemedBox } from './page-blend'

// Brief W99 (WQ299, Wayne, 15 Dec): the page's colour follows the scroll. How far the page has gone from one theme to
// the next, from where it is scrolled to. Plain numbers in and out: nothing here reads a page.

// A window 1000 tall, so 75% down it is 750, the middle 500 and 25% is 250; and a page long enough to scroll 9000.
const WINDOW = 1000
const planOf = (sections: ThemedBox[], lastScroll = 9000) => themePlan({ sections, windowHeight: WINDOW, lastScroll })
/** How far the change is when a place on the page has come to `down` in the window. */
const placeAt = (plan: ReturnType<typeof planOf>, place: number, down: number) => blendAt(plan, place - down)

describe("how far the page has gone from one theme to the next (WQ299)", () => {
  // Light down to 3000, Dark from there to 6000, then Light again.
  const plan = planOf([{ top: 3000, bottom: 6000, theme: 'dark' }])

  it("0 as the next section's top edge is 75% down the window, half at the middle, 1 at 25%", () => {
    expect(placeAt(plan, 3000, 750)).toMatchObject({ from: 'light', to: 'dark', amount: 0 })
    expect(placeAt(plan, 3000, 625).amount).toBeCloseTo(0.25, 6)
    expect(placeAt(plan, 3000, 500)).toMatchObject({ from: 'light', to: 'dark', amount: 0.5 })
    expect(placeAt(plan, 3000, 375).amount).toBeCloseTo(0.75, 6)
    expect(placeAt(plan, 3000, 250)).toMatchObject({ from: 'light', to: 'dark', amount: 1 })
  })

  it('never less than 0 nor more than 1: whole before it and after it', () => {
    expect(blendAt(plan, 0)).toEqual({ from: 'light', to: 'light', amount: 1, theme: 'light' })
    expect(placeAt(plan, 3000, 751)).toEqual({ from: 'light', to: 'light', amount: 1, theme: 'light' })
    expect(placeAt(plan, 3000, 249)).toMatchObject({ to: 'dark', amount: 1 })
    expect(placeAt(plan, 3000, -2000)).toMatchObject({ to: 'dark', amount: 1 })
  })

  it("and the same as the section's foot passes: back to the page's own Light", () => {
    expect(placeAt(plan, 6000, 750)).toMatchObject({ from: 'dark', to: 'light', amount: 0 })
    expect(placeAt(plan, 6000, 500)).toMatchObject({ from: 'dark', to: 'light', amount: 0.5 })
    expect(placeAt(plan, 6000, 250)).toMatchObject({ from: 'dark', to: 'light', amount: 1 })
  })

  it('it is the place alone that says: the same down the page and back up it', () => {
    const down = [2200, 2300, 2400, 2500, 2600, 2700, 2800].map((scroll) => blendAt(plan, scroll))
    const up = [2800, 2700, 2600, 2500, 2400, 2300, 2200].map((scroll) => blendAt(plan, scroll))
    expect(up.reverse()).toEqual(down)
  })

  it("the theme the page is said to be in is the one of the section at the middle of the window, as before (WQ87)", () => {
    expect([501, 500, 499].map((down) => placeAt(plan, 3000, down).theme)).toEqual(['light', 'dark', 'dark'])
  })

  it('reduced motion: nothing between the two, the whole theme changes at the middle', () => {
    for (const down of [750, 600, 501]) expect(blendAt(plan, 3000 - down, true), String(down)).toEqual({ from: 'light', to: 'light', amount: 1, theme: 'light' })
    for (const down of [500, 400, 250]) expect(blendAt(plan, 3000 - down, true), String(down)).toEqual({ from: 'dark', to: 'dark', amount: 1, theme: 'dark' })
  })
})

describe('sections one after the other', () => {
  it('two in one theme are one stretch of colour, a sliver of a pixel between them or not', () => {
    const plan = planOf([
      { top: 2000, bottom: 2600.4, theme: 'mud' },
      { top: 2600.6, bottom: 4000, theme: 'mud' },
    ])
    expect(plan.changes.map(({ from, to, middle }) => [from, to, middle])).toEqual([['light', 'mud', 1500], ['mud', 'light', 3500]])
  })

  it('straight from one theme to another, not by way of Light', () => {
    const plan = planOf([
      { top: 2000, bottom: 4000, theme: 'mud' },
      { top: 4000, bottom: 6000, theme: 'fjord' },
    ])
    expect(plan.changes.map(({ from, to }) => `${from} ${to}`)).toEqual(['light mud', 'mud fjord', 'fjord light'])
  })
})

/** The share of each theme the page is drawn in. */
const shares = ({ from, to, amount }: ReturnType<typeof blendAt>) => {
  const of = { light: 0, dark: 0, fjord: 0, mud: 0 }
  of[from] += 1 - amount
  of[to] += amount
  return of
}

describe('two changes close together: a section shorter than half a screen', () => {
  // Mud for 200 of the page, between Light and Dark: both changes would be under way at once at the brief's distances.
  const plan = planOf([
    { top: 3000, bottom: 3200, theme: 'mud' },
    { top: 3200, bottom: 6000, theme: 'dark' },
  ])

  it('the first has ended as the second begins, with the middle of the short section at the middle of the window', () => {
    const [first, second] = plan.changes
    expect([first!.start, first!.end]).toEqual([2250, 2600])
    expect([second!.start, second!.end]).toEqual([2600, 2950])
    expect(shares(blendAt(plan, 2600))).toEqual({ light: 0, dark: 0, fjord: 0, mud: 1 })
  })

  it('it never jumps: a pixel of scrolling is a small step, all the way through', () => {
    for (const sections of [plan, planOf([{ top: 3000, bottom: 3040, theme: 'dark' }])]) {
      let before = shares(blendAt(sections, 2000))
      for (let scroll = 2001; scroll <= 3600; scroll += 1) {
        const now = shares(blendAt(sections, scroll))
        for (const theme of ['light', 'dark', 'fjord', 'mud'] as const) expect(Math.abs(now[theme] - before[theme]), `${theme} at ${scroll}`).toBeLessThan(0.005)
        before = now
      }
    }
  })

  it('and lands whole on the theme that follows', () => {
    expect(blendAt(plan, 2250)).toMatchObject({ from: 'light', amount: 0 })
    expect(blendAt(plan, 2950)).toMatchObject({ to: 'dark', amount: 1 })
  })

  it('a section of exactly half a screen has both changes at the full distance, one straight after the other', () => {
    const half = planOf([{ top: 3000, bottom: 3500, theme: 'mud' }])
    expect(half.changes.map(({ start, end }) => [start, end])).toEqual([[2250, 2750], [2750, 3250]])
  })
})

describe("the page's two ends: it opens on a whole theme and ends on one", () => {
  it('a section already past the middle as the page opens is the opening theme, with no blend', () => {
    const plan = planOf([{ top: 400, bottom: 3000, theme: 'mud' }])
    expect(blendAt(plan, 0)).toEqual({ from: 'mud', to: 'mud', amount: 1, theme: 'mud' })
    expect(plan.changes).toHaveLength(1)
  })

  it('one between 75% and the middle as the page opens: the page opens on its own theme, and the blend begins with the first scroll', () => {
    const plan = planOf([{ top: 600, bottom: 3000, theme: 'mud' }])
    expect(blendAt(plan, 0)).toMatchObject({ amount: 0, from: 'light', theme: 'light' })
    expect(blendAt(plan, 35).amount).toBeCloseTo(0.1, 6)
    expect(blendAt(plan, 350)).toMatchObject({ to: 'mud', amount: 1 })
  })

  it("a last change the page ends in the middle of is whole at the page's end", () => {
    // The footer's top can come no further up than 400 down the window.
    const plan = planOf([{ top: 3000, bottom: 6000, theme: 'dark' }], 5600)
    expect(blendAt(plan, 5250)).toMatchObject({ from: 'dark', amount: 0 })
    expect(blendAt(plan, 5600)).toMatchObject({ to: 'light', amount: 1 })
  })

  it('and one that never reaches the middle never begins', () => {
    const plan = planOf([{ top: 3000, bottom: 6000, theme: 'dark' }], 5400)
    expect(blendAt(plan, 5400)).toMatchObject({ to: 'dark', amount: 1, theme: 'dark' })
  })

  it('a page with nowhere to scroll is the theme at its middle; a window pulled past either end changes nothing', () => {
    expect(blendAt(planOf([{ top: 300, bottom: 900, theme: 'fjord' }], 0), 0)).toMatchObject({ to: 'fjord', amount: 1 })
    expect(blendAt(planOf([{ top: 700, bottom: 900, theme: 'fjord' }], 0), 0)).toMatchObject({ to: 'light', amount: 1 })
    const plan = planOf([{ top: 600, bottom: 3000, theme: 'mud' }])
    expect(blendAt(plan, -80)).toEqual({ from: 'light', to: 'light', amount: 1, theme: 'light' })
  })
})

describe('the colours', () => {
  it("a blend is the browser's own color-mix of the two themes' colours; a whole theme is its colour as it is", () => {
    expect(mixOf('rgb(241, 238, 227)', 'rgb(25, 48, 40)', 0)).toBe('rgb(241, 238, 227)')
    expect(mixOf('rgb(241, 238, 227)', 'rgb(25, 48, 40)', 1)).toBe('rgb(25, 48, 40)')
    expect(mixOf('rgb(241, 238, 227)', 'rgb(25, 48, 40)', 0.25)).toBe('color-mix(in srgb, rgb(25, 48, 40) 25%, rgb(241, 238, 227))')
    expect(mixOf('a', 'b', 1 / 3)).toBe('color-mix(in srgb, b 33.33%, a)')
  })

  it('the words change over the middle fifth of it, so they are the colour of what is behind them for as little of the scroll as can be (Wayne, 15 Dec)', () => {
    const words = (amount: number) => amountFor('--color-text-primary', amount)
    expect([0, 0.25, 0.4].map(words)).toEqual([0, 0, 0])
    expect([0.6, 0.75, 1].map(words)).toEqual([1, 1, 1])
    expect(words(0.45)).toBeCloseTo(0.25, 6)
    expect(words(0.5)).toBeCloseTo(0.5, 6)
    expect(words(0.55)).toBeCloseTo(0.75, 6)
  })

  it('every colour of words does, and everything behind words, or with none, goes evenly the whole way', () => {
    expect(THEME_COLOURS.filter((name) => amountFor(name, 0.25) === 0)).toEqual([
      '--color-text-primary',
      '--color-text-secondary',
      '--color-text-muted-primary',
      '--color-text-muted-secondary',
      '--color-text-error',
      '--color-selection-text',
    ])
    expect(new Set(THEME_COLOURS.filter((name) => !name.includes('text')).map((name) => amountFor(name, 0.25)))).toEqual(new Set([0.25]))
  })

  it('it is every colour a theme sets, by the names the stylesheet gives them', () => {
    const css = readGlobalsCss()
    expect([...THEME_COLOURS].sort()).toEqual(Object.keys(ruleNamed(css, '[data-theme="dark"], :root:has(#main > [data-theme="dark"]:first-child) [data-header-theme="page"]').declarations).sort())
  })

  it("nothing on the page trails behind the scroll: while the colours move, an element's own fade of its colours is off", () => {
    const still = ruleNamed(readGlobalsCss(), `[${PAGE_BLENDING}] :is(.transition-colors, [class*="background-color]"])`).declarations
    expect(still).toEqual({ 'transition-property': 'none' })
  })
})
