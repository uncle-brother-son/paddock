// Where a strip of pictures that is dragged sideways settles, and when a press on it becomes a drag (W80, WQ93, WQ97;
// W100). Plain numbers: GalleryCarousel and FeatureGallery both move by them (components/modules/content/
// useDraggedStrip.ts). `stops` are the places a strip can rest at, left to right, the first at 0.

/** How far a pressed mouse moves sideways before it is a drag and no longer a press (of a link, or a video's button). Pixels. */
export const DRAG_STARTS_AT = 4

export const isDrag = (moved: number): boolean => Math.abs(moved) >= DRAG_STARTS_AT

/** WQ93: the place a strip settles at, nearest to `to`. */
export const nearestStop = (stops: readonly number[], to: number): number => stops.reduce((best, place) => (Math.abs(place - to) < Math.abs(best - to) ? place : best), 0)

/**
 * WQ97 (Wayne, 27 Nov; as wild.as): the next place a strip settles at from `from`, the way it is going: the first
 * place ahead of it, or the strip's `end` (its start, going back) when there is none. Never behind `from`.
 */
export const nextStop = (stops: readonly number[], from: number, onwards: boolean, end: number): number =>
  onwards ? (stops.find((place) => place > from + 1) ?? end) : ([...stops].reverse().find((place) => place < from - 1) ?? 0)
