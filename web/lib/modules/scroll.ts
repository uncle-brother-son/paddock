// W98: what AddOnFeature and BackgroundScroll show, from where the page is scrolled to. Plain sums: the components measure
// the page and write what these answer.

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
