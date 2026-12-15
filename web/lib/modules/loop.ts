// FeatureGallery's endless row (W100, WQ302). The strip is a long run of empty places, all one card apart, and each
// card is there once: it stands at whichever of its own places is nearest the middle of the window, and moves to the
// other side of the row while it is out of sight. Nothing is drawn twice, so a screen reader meets each card once and a
// video plays on. Plain numbers: a `slot` is a place's number in the strip, a `card` its number in the editor's list.

/** With fewer cards there is none for both sides of the middle one: the row then has two ends, as a GalleryCarousel has. */
const CARDS_TO_LOOP = 3

/** The fewest cards of room on each side of where the row rests: more than one swipe, however hard, goes past. */
const ROOM = 48

/** The card that belongs at a place. */
export const cardAt = (slot: number, count: number): number => ((slot % count) + count) % count

/** The one of a card's places nearest the middle of the window, which is `middle` places along (a part of one, mid-drag). */
export const slotNearest = (card: number, middle: number, count: number): number => card + count * Math.round((middle - card) / count)

/** How many places a row of `count` cards has, and the one it starts on, with the first card in the middle. */
export function loopOf(count: number): { slots: number; first: number; endless: boolean } {
  if (count < CARDS_TO_LOOP) return { slots: count, first: 0, endless: false }
  const first = count * Math.ceil(ROOM / count)
  return { slots: first * 2 + count, first, endless: true }
}

/** The place nearest the row's start where the same card is in the middle: the row goes back there unseen, at rest, so it has no end. */
export const sameCardAtHome = (slot: number, count: number): number => loopOf(count).first + cardAt(slot, count)
