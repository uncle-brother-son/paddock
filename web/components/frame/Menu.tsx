'use client'

import { useLenis } from 'lenis/react'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Icon } from '@/components/brand/Icon'
import { Grid } from '@/components/layout/Grid'
import { Overlay } from '@/components/ui/media/Overlay'
import { SiteLink } from '@/components/ui/SiteLink'
import type { FrameMenuLink } from '@/lib/frame/content'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'
import { DURATION_LONG, EASE_SMOOTH_CSS } from '@/lib/motion/tokens'

import { FRAME_BUTTON, FrameButtonLabel } from './FrameButton'

type MenuProps = {
  id: string
  open: boolean
  links: FrameMenuLink[]
  onClose: () => void
  /** The button that opened it: focus goes back there when it closes. */
  returnFocusTo: RefObject<HTMLButtonElement | null>
  /** For Storybook and tests: reduced motion on or off, whatever the visitor's own setting. */
  reducedMotion?: boolean | undefined
}

/** W88 (WQ127): a thumbnail's mask in its three places: waiting below (nothing shown), shown, and gone above. */
export const MENU_MASK = { below: 'inset(100% 0px 0px)', shown: 'inset(0px)', above: 'inset(0px 0px 100%)' } as const

/**
 * W88 (WQ127; Figma 04 Animations, Menu Hover 833:13484 to 833:13507): a link's thumbnail is masked, and the picture
 * itself stays still beneath the mask. Pointed at, it is revealed from its bottom edge up; left, it is masked out
 * upwards, its bottom edge rising to the top. Each over the long duration with the smooth curve (the prototype's hover
 * runs Figma's Slow spring for 667 ms; the nearest of the two durations is 640). From one link to the next the old one
 * masks out as the new one is revealed, at once. Left half-way, it goes from where it is. With reduced motion it is
 * just shown or hidden.
 */
function MenuThumbnail({ shown, reducedMotion, kind, children }: { shown: boolean; reducedMotion: boolean; kind: 'video' | 'image'; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const wasShown = useRef(false)

  useEffect(() => {
    const element = box.current
    if (!element || shown === wasShown.current) return
    wasShown.current = shown
    // Where the mask is now (part way, if it is still moving), read before its movement is stopped.
    const from = shown ? MENU_MASK.below : getComputedStyle(element).clipPath
    const to = shown ? MENU_MASK.shown : MENU_MASK.above
    for (const moving of element.getAnimations()) moving.cancel()
    element.style.clipPath = to
    if (!reducedMotion) element.animate([{ clipPath: from }, { clipPath: to }], { duration: DURATION_LONG * 1000, easing: EASE_SMOOTH_CSS })
  }, [shown, reducedMotion])

  return (
    <div ref={box} data-menu-thumbnail={kind} data-shown={shown ? '' : undefined} style={{ clipPath: MENU_MASK.above }} className="absolute inset-0">
      {children}
    </div>
  )
}

/**
 * W82 (WQ90): a menu thumbnail's video, over its poster: muted, looped and inline, playing only while its link is
 * pointed at (hovered or focused) and the menu is open, paused when it is left. Nothing of it is fetched until then:
 * it is given its address the first time it is wanted, and only where its place is shown (from 768px: a phone never
 * fetches it). It is seen once it shows a frame, so the poster shows first. With reduced motion there is none.
 */
function MenuVideo({ url, playing }: { url: string; playing: boolean }) {
  const player = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    const element = player.current
    if (!element) return
    if (!playing) {
      element.pause()
      return
    }
    if (element.getClientRects().length === 0) return
    // React leaves `muted` out of the page's HTML, so the element is told here, before it is asked to play.
    element.muted = true
    if (!element.getAttribute('src')) element.src = url
    // A browser that refuses to start it (a data saver, autoplay switched off) leaves the poster.
    element.play().catch(() => undefined)
  }, [playing, url])

  return (
    <video
      ref={player}
      muted
      loop
      playsInline
      preload="none"
      onPlaying={() => setStarted(true)}
      className={`absolute inset-0 size-full rounded-s object-cover ${started ? '' : 'invisible'}`}
    />
  )
}

/**
 * The menu (W73; Figma "Menu Open" 833:13153 and 1213:32139, "Menu Hover" 833:13176). A Light panel that opens down
 * from the top of the window over a shade, with the smooth curve, as the prototype's wrapper grows over it; with
 * reduced motion on it is just shown or hidden (the stylesheet's reduced-motion rule).
 *
 * A popup by the build standards: focus moves in (to Close), the page behind is inert and does not scroll (Lenis
 * stopped, `data-lenis-prevent` here), Esc, Close and the shade close it, and focus goes back to the Menu button.
 * It is always in the page's HTML (hidden while shut), so its links are there for a reader that runs no script.
 *
 * Desktop: while a link is hovered or has keyboard focus the other links fade to Text/Muted Primary and that link's
 * page thumbnail is revealed on the left, from its bottom edge up (W88, WQ127: MenuThumbnail). A phone has neither: its
 * links stay dark (Wayne, 24 Nov).
 *
 * W88 (WQ126): it opens and closes over the long duration, as its shade does, and the hover's fade and mask take the
 * long one too: Figma's prototype runs each (Homepage to Menu Hover and back, a link pointed at) on its Slow spring for
 * 667 ms, and 640 is the nearer of the site's two durations.
 * W82 (WQ90): a thumbnail that is a video opens out as its poster and plays while the link is pointed at
 * (MenuVideo); with reduced motion it is the poster only.
 * W84 (WQ92): a link to the shop and a link to the gift card have thumbnails too (Shop Settings' Thumbnail, the gift
 * card's Menu Thumbnail), which arrive as a page's does (lib/frame/content.ts) and are drawn no differently.
 */
export function Menu({ id, open, links, onClose, returnFocusTo, reducedMotion: reducedMotionSet }: MenuProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const close = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  const lenis = useLenis()
  const [active, setActive] = useState<string | null>(null)
  // The thumbnails are fetched the first time the menu opens, not with every page.
  const [everOpen, setEverOpen] = useState(false)
  if (open && !everOpen) setEverOpen(true)

  useEffect(() => {
    if (open) close.current?.focus()
    else if (wasOpen.current) returnFocusTo.current?.focus()
    wasOpen.current = open
  }, [open, returnFocusTo])

  useEffect(() => {
    if (!open) return
    const behind = [...document.querySelectorAll<HTMLElement>('[data-behind-popups]')]
    for (const element of behind) element.inert = true
    document.documentElement.classList.add('overflow-hidden')
    lenis?.stop()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      for (const element of behind) element.inert = false
      document.documentElement.classList.remove('overflow-hidden')
      lenis?.start()
      document.removeEventListener('keydown', onKey)
    }
  }, [open, lenis, onClose])

  const shutAndForget = () => {
    setActive(null)
    onClose()
  }

  return (
    <>
      {/* The shade over the page (Wayne's Overlay: blurred, textured). A click on it closes the menu. */}
      <Overlay open={open} onClick={shutAndForget} opening="duration-long" />
      <div
        id={id}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        data-theme="light"
        data-frame-popup=""
        data-lenis-prevent=""
        // Shown at once on opening, so Close can take focus straight away; hidden only when the closing has finished.
        // W73b: a link pressed here shuts the menu as the page changes: it goes on shutting over the page transition (`frame-fixed-menu`).
        className={`frame-fixed-menu fixed inset-x-0 top-0 z-30 max-h-dvh overflow-y-auto bg-surface-primary duration-long ease-smooth ${open ? 'visible transition-[clip-path] [clip-path:inset(0)]' : 'invisible transition-[clip-path,visibility] [clip-path:inset(0_0_100%_0)]'}`}
      >
        <button ref={close} type="button" onClick={shutAndForget} className={`absolute top-16 right-16 md:top-24 ${FRAME_BUTTON}`}>
          <Icon name="close" />
          <FrameButtonLabel>Close</FrameButtonLabel>
        </button>
        <Grid className="pt-120 pb-160">
          {/* The picture's place is kept whether or not one is showing, so the panel is the same height throughout. */}
          <div aria-hidden="true" className="relative hidden aspect-4/5 md:col-span-4 md:block">
            {everOpen
              ? links.map((link) =>
                  link.thumbnail ? (
                    <MenuThumbnail key={link.key} shown={active === link.key} reducedMotion={reducedMotion} kind={link.thumbnail.videoUrl ? 'video' : 'image'}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- Next's image optimiser does not run on Workers: the address is Sanity's CDN, sized in lib/sanity/image.ts. */}
                      <img
                        src={link.thumbnail.picture.src}
                        srcSet={link.thumbnail.picture.srcSet}
                        sizes="(min-width: 768px) 17vw, 1px"
                        width={link.thumbnail.picture.width}
                        height={link.thumbnail.picture.height}
                        alt=""
                        decoding="async"
                        className="absolute inset-0 size-full rounded-s object-cover"
                      />
                      {link.thumbnail.videoUrl && !reducedMotion ? <MenuVideo url={link.thumbnail.videoUrl} playing={open && active === link.key} /> : null}
                    </MenuThumbnail>
                  ) : null,
                )
              : null}
          </div>
          <nav aria-label="Main" className="col-span-6 flex flex-col gap-80 md:col-span-15 md:col-start-10">
            <ul className="flex flex-col items-start gap-24" onMouseLeave={() => setActive(null)}>
              {links.map((link) => (
                <li key={link.key}>
                  <SiteLink
                    href={link.href}
                    onClick={shutAndForget}
                    onMouseEnter={() => setActive(link.key)}
                    onFocus={() => setActive(link.key)}
                    onBlur={() => setActive(null)}
                    className={`block text-hero-caps text-text-primary transition-colors duration-long ease-smooth ${active !== null && active !== link.key ? 'md:text-text-muted-primary' : ''}`}
                  >
                    {link.label}
                  </SiteLink>
                </li>
              ))}
            </ul>
            <ul className="flex flex-col items-start gap-12 md:hidden">
              <li>
                {/* A phone has no Account in its header: the menu holds the link. */}
                <SiteLink href="/account" onClick={shutAndForget} className="relative block text-label-12 text-text-primary after:absolute after:-inset-8">
                  Account
                </SiteLink>
              </li>
            </ul>
          </nav>
        </Grid>
      </div>
    </>
  )
}
