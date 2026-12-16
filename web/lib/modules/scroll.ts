// W98: what AddOnFeature and BackgroundScroll show, (W107) how far Facilities' rows are held back and (W108) how far
// BackgroundScroll's pictures have floated, from where the page is scrolled to. Plain sums: the components measure the page and write what these answer.

/** WQ292: how much scrolling each Add-on is held for, in windows: half a window each, the last one too. */
export const HOLD_PER_ITEM = 0.5

/**
 * The item AddOnFeature shows. `scrolled`: how far the page has gone since the module took the window; `step`: how far it
 * goes for each item (0 while nothing is held). Before the module has the window it is the first, after it the last.
 */
export function currentItem(scrolled: number, step: number, count: number): number {
  if (step <= 0 || count <= 0) return 0
  return Math.min(Math.max(Math.floor(scrolled / step), 0), count - 1)
}

/** How far the page is scrolled when an item has been shown for half of its stretch: where a press on its name goes. */
export const middleOfItem = (index: number, step: number): number => (index + 0.5) * step

/** WQ293, measured on Figma's The Experience: the background's fade runs from 584 to 1428 down a picture 1800 tall. */
const FADE_FROM = 584 / 1800
const FADE_TO = 1428 / 1800

/**
 * How much of BackgroundScroll's background is left, 1 to 0, in a straight line, as malvah.co/studio's goes. It starts to
 * go when Figma's start of the fade, so far down the module, reaches the middle of the window, and is gone at Figma's end
 * of it; or sooner, when the module's foot reaches the window's, where the background would otherwise leave with the page.
 * `top`: the module's, down the window; `windowHeight`: how tall the background is held.
 */
export function backgroundOpacity({ top, height, windowHeight }: { top: number; height: number; windowHeight: number }): number {
  const reached = windowHeight / 2 - top
  const from = height * FADE_FROM
  const to = Math.min(height * FADE_TO, height - windowHeight / 2)
  if (reached <= from) return 1
  if (reached >= to) return 0
  return (to - reached) / (to - from)
}

/**
 * W108 (WQ336): how fast each of BackgroundScroll's pictures goes, beside the page, over and over in this order as their
 * places are. `wide`, from 768px: the two sides are apart, so a picture has only the one two on from it to keep clear of.
 * `narrow`: they are in one column, 64px apart, so each goes nearly as the next does, and two never meet on any phone.
 */
export const PICTURE_SPEEDS = { wide: [0.85, 1.1, 1, 1.2], narrow: [0.95, 1.05, 1.15, 1.05] } as const

/**
 * How far down a picture of BackgroundScroll is moved from where it stands, so that it goes at `speed`. In the middle of
 * the window it is where it stands; off either edge of the window it is moved no further, so however long the module, a
 * picture is never far from its place. `top`: where it would be, down the window, with nothing moving it.
 */
export function floatOffset({ top, height, windowHeight, speed }: { top: number; height: number; windowHeight: number; speed: number }): number {
  const below = top + height / 2 - windowHeight / 2
  const gone = (windowHeight + height) / 2 / speed
  return (speed - 1) * Math.min(Math.max(below, -gone), gone)
}

/** W107 (WQ328): how fast a Facilities row that has reached the top goes, beside the page: oddritualgolf.com's. */
export const ROW_SPEED = 0.65

/**
 * How far down a row of Facilities is held from where it would be, so that it goes at `ROW_SPEED` and the next row, still at
 * the page's own speed, slides over its lower part. It starts as the row's top reaches `edge` (the top of the window, or the
 * foot of a header that stays); a row taller than the room under that starts later, as its foot reaches the window's, so
 * every part of it can be seen. It ends as the row's foot goes off the top of the window: the row is then held back no
 * further. `top`: where the row would be, down the window, with nothing holding it.
 */
export function rowLag({ top, height, edge, windowHeight }: { top: number; height: number; edge: number; windowHeight: number }): number {
  const from = Math.min(edge, windowHeight - height)
  const passed = from - top
  if (passed <= 0) return 0
  const gone = (from + height) / ROW_SPEED
  return (1 - ROW_SPEED) * Math.min(passed, gone)
}
