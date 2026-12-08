/** The id the stylesheet's `overlay-shade` points its backdrop filter at (app/globals.css). One per page. */
export const OVERLAY_TEXTURE_ID = 'overlay-texture'

/**
 * How far the texture pushes the blurred page about (the filter's displacement scale). Figma's radius of 8 would be
 * 16 here, but this noise keeps nearer its middle than Figma's does and 16 came out finer than the design. W73b:
 * tuned by measurement against Figma's Menu Open (833:13153), in the strip below the menu over Figma's own Homepage
 * picture, by the average step between neighbouring pixels (out of 255): Figma 0.89; 16 gave 0.73, 19 gave 0.86,
 * 20 gives 0.90 and 21 gave 0.94.
 */
export const OVERLAY_TEXTURE_SCALE = 20

/**
 * The Overlay's texture as an SVG filter (Figma's Texture effect: noise size 2, radius 8): fine noise that pushes
 * each pixel of the blurred page a few pixels about. Drawn once, by the root layout; it takes no room and a screen
 * reader never meets it. Only Chromium can use a filter like this on what lies behind an element; other browsers
 * get the grain layer below instead.
 */
export function OverlayTexture() {
  return (
    <svg aria-hidden="true" focusable="false" width="0" height="0" className="absolute">
      <filter id={OVERLAY_TEXTURE_ID} x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.5" numOctaves="1" seed="2" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale={OVERLAY_TEXTURE_SCALE} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  )
}

type OverlayProps = {
  open: boolean
  /** A click on the shade: a popup closes itself with it. */
  onClick?: () => void
  /**
   * W88 (WQ126): the time it fades in, then out, as the popup above it moves (the two move as one): the duration
   * utilities, with a breakpoint where the prototype has one. Left out, the short duration both ways (the info panels).
   */
  opening?: string
  closing?: string
  /**
   * W92y (WQ220): it fades out on the smooth curve played backwards (`ease-smooth-reverse`), in step with a popup whose
   * closing is its opening in reverse (the booking panel). Left out, the smooth curve both ways.
   */
  reverse?: boolean
  /**
   * W88 (WQ124): shown or hidden at once, with no fade: one popup handing the page to the next (the booking panel to
   * the bag), so the shade stays where it is while the popups change.
   */
  still?: boolean
}

/**
 * Wayne's Overlay (Figma "Overlay", 136:1054 on 06 System): the shade over the page behind a popup. The menu and the
 * Product Info Panel use it, and the Book, Bag and Sign-in panels will. The whole window, no corners: Object/Dark
 * Shade (WQ48; it was Light Shade) over the page blurred (Figma's 24 background blur is CSS's 12px) and textured. It
 * fades in and out with the smooth curve in the time its popup takes, so the two move as one (W88, WQ126: the long
 * duration for the menu, the booking panel, the bag and sign-in, as Figma's prototype has them; the short one for the
 * info panels; W92y, WQ220: the booking panel's shade the long one both ways, fading out on the curve's reverse); with
 * reduced motion on it is just there or not.
 *
 * Two layers, because the texture has two ways of being drawn (the `overlay-shade` and `overlay-grain` utilities
 * in app/globals.css). Chromium displaces the blurred page with OverlayTexture, as Figma does, and has no grain
 * layer. Safari and Firefox can't, so they get the blur and the fill with fine grain blended over them. The grain is
 * a layer of its own, not a `::before`: the shade is a layer apart from the page, and nothing inside it can blend
 * with the page behind (measured: inside, the same grain greys the picture; beside, it matches Figma's colour).
 *
 * Popups sit above it (z-30); it sits above the header (z-20).
 */
export function Overlay({ open, onClick, opening = 'duration-short', closing = opening, reverse = false, still = false }: OverlayProps) {
  // Shown at once on opening; hidden only when the fade out has finished. Still: no fade either way.
  const shown = open ? 'visible opacity-100' : 'invisible opacity-0'
  const moves = open ? `transition-opacity ${opening} ease-smooth` : `transition-[opacity,visibility] ${closing} ${reverse ? 'ease-smooth-reverse' : 'ease-smooth'}`
  const state = still ? `${shown} transition-none` : `${shown} ${moves}`
  return (
    <>
      <div aria-hidden="true" data-overlay="shade" data-frame-popup="" onClick={onClick} className={`overlay-shade fixed inset-0 z-20 ${state}`} />
      <div aria-hidden="true" data-overlay="grain" data-frame-popup="" className={`overlay-grain fixed inset-0 z-20 ${state}`} />
    </>
  )
}
