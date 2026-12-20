'use client'

import { useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { SiteLink } from '@/components/ui/SiteLink'
import { MAP_CREDIT } from '@/lib/map/place'

import type { MapStart } from './address-map-start'

/** Brings the part that draws the map, with the map library. For Storybook and tests: one that fails, or never answers. */
export type MapLoader = () => Promise<{ startMap: MapStart }>

const loadMap: MapLoader = () => import('./address-map-start')

/** How near the window the module is before the map library is asked for: about a window away. */
const NEAR = '800px 0px'

/** The pin: a dot in Surface/Secondary with a white edge (Figma draws no pin; the brief asks for one on The Paddock). */
const PIN = 'size-16 rounded-full border-2 border-white bg-surface-secondary'

/** What the card that stands in for the map says. */
export const DIRECTIONS_WORDS = 'Get directions on Google Maps'

/**
 * How long the message on the map stays after the last finger or wheel turn that called it up, in milliseconds, before
 * it fades: as long as MapLibre's own stays (W140).
 */
const MESSAGE_STAYS = 1000

type AddressMapProps = {
  /** The pin's name for a screen reader: the club's. */
  place: string
  /** Directions to the club on Google Maps: where the card goes when the map cannot be drawn. */
  directions: string
  loader?: MapLoader
  /** Its size and place in the module. */
  className?: string
}

/**
 * The Address module's map (W116, WQ393; Figma 2296:40667): the site's own map of Hebden Bridge and Old Town, with a
 * pin on The Paddock. Nothing is asked of another company and nothing is stored, so it needs no cookie choice and is
 * simply there. One finger and the mouse's wheel scroll the page, past the map as anywhere else (W140): two fingers
 * move and pinch it, ctrl (cmd on a Mac) and the wheel zoom it, and a message over the map says so when one finger or
 * the wheel alone is used on it.
 *
 * The map library is a large file, so it is asked for only when the module is within about a window of being seen;
 * until then, and while it draws, the box is the map's own ground at its full size, so nothing moves when it comes.
 *
 * If the map cannot be drawn (no WebGL, a file that would not load), a card in the site's colours takes its place,
 * which goes to the same directions on Google Maps as the address beside it, in a new tab.
 *
 * It is always drawn in the Light mode's colours, as Figma draws it, whatever the section's theme.
 */
export function AddressMap({ place, directions, loader = loadMap, className }: AddressMapProps) {
  const frame = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'waiting' | 'drawing' | 'ready' | 'failed'>('waiting')
  // The words stay when the message fades, so they don't go before it has.
  const [message, setMessage] = useState<{ words: string; shown: boolean } | null>(null)

  useEffect(() => {
    const element = frame.current
    if (!element) return
    let gone = false
    let stop: (() => void) | null = null
    let fade: number | undefined
    const end = () => {
      window.clearTimeout(fade)
      stop?.()
      stop = null
    }
    const pageGesture = (words: string) => {
      if (gone) return
      setMessage({ words, shown: true })
      window.clearTimeout(fade)
      fade = window.setTimeout(() => setMessage((now) => (now ? { ...now, shown: false } : now)), MESSAGE_STAYS)
    }
    const fail = () => {
      if (gone) return
      end()
      setState('failed')
    }
    const begin = () => {
      setState('drawing')
      loader()
        .then(({ startMap }) => {
          if (gone) return
          stop = startMap({ frame: element, pin: { name: place, className: PIN }, onReady: () => (gone ? undefined : setState('ready')), onFail: fail, onPageGesture: pageGesture })
        })
        .catch(fail)
    }
    const seen: IntersectionObserverCallback = (entries, watch) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      watch.disconnect()
      begin()
    }
    // The page itself is named as what the box is near to: inside a frame (Storybook's) the room round the window
    // counts only then. A browser that will not take a page there is given none, which is the window all the same.
    let near: IntersectionObserver
    try {
      near = new IntersectionObserver(seen, { root: element.ownerDocument, rootMargin: NEAR })
    } catch {
      near = new IntersectionObserver(seen, { rootMargin: NEAR })
    }
    near.observe(element)
    return () => {
      gone = true
      near.disconnect()
      end()
    }
  }, [loader, place])

  if (state === 'failed') {
    return (
      <SiteLink
        href={directions}
        data-address="map-card"
        className={`flex items-center justify-center gap-4 rounded-s bg-surface-card text-text-primary transition-colors duration-long ease-smooth hover:bg-surface-card-selected ${className ?? ''}`}
      >
        <span className="text-label-12">{DIRECTIONS_WORDS}</span>
        <Icon name="arrow" className="-rotate-45" />
      </SiteLink>
    )
  }
  return (
    <div data-address="map" data-map={state} data-theme="light" className={`relative grid overflow-clip rounded-s bg-white ${className ?? ''}`}>
      {/*
        The map library fills this box itself: nothing is drawn into it from here. Its text style is the labels'. It is
        the one cell of a grid, and so the size of the box round it: the library's stylesheet gives it a position of its
        own, which would undo one given here.
      */}
      <div ref={frame} className="min-h-0 min-w-0 text-label-12" />
      {state === 'ready' ? (
        <SiteLink
          href={MAP_CREDIT.href}
          data-address="map-credit"
          className="absolute right-8 bottom-8 rounded-s bg-white p-4 text-copy-12 text-text-muted-primary transition-colors duration-long ease-smooth hover:text-text-primary"
        >
          {MAP_CREDIT.words}
        </SiteLink>
      ) : null}
      {/*
        W140: what the map says when one finger or the wheel alone is used on it, over the whole map in the popups' own
        shade, the words on a card as the credit's. It fades in and out over the long duration, as every fade a mouse
        calls up does (WQ307). A screen reader is told nothing:
        it moves the map by the keyboard, not by fingers or the wheel (MapLibre's own message is hidden from it too).
      */}
      {message ? (
        <div
          aria-hidden="true"
          data-address="map-message"
          data-shown={message.shown}
          className={`pointer-events-none absolute inset-0 grid place-items-center p-16 overlay-shade transition-opacity duration-long ease-smooth ${message.shown ? 'opacity-100' : 'opacity-0'}`}
        >
          <span className="rounded-s bg-white p-12 text-center text-copy-14 text-text-primary">{message.words}</span>
        </div>
      ) : null}
    </div>
  )
}
