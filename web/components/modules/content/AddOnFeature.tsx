'use client'

import { useLenis } from 'lenis/react'
import { useCallback, useId, useRef, useState, type CSSProperties } from 'react'

import { headerRoom } from '@/lib/frame/header-room'
import type { AddOnFeatureContent } from '@/lib/modules/content'
import { currentItem, HOLD_PER_ITEM, middleOfItem } from '@/lib/modules/scroll'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'
import { DURATION_LONG, EASE_SMOOTH } from '@/lib/motion/tokens'

import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'
import { useWhereScrolled } from './useWhereScrolled'

type AddOnFeatureProps = AddOnFeatureContent & {
  /** For Storybook and tests: reduced motion on (every Add-on in order), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * How it is held, only for a visitor who has not asked for less motion: the track is a window tall and half a window more
 * for each Add-on, and the stage stays in the window while the track passes. Under a header that stays (W107) the window is
 * what is left beneath it, and a phone's 64px over the label, which are there for the header, are not left twice.
 */
const HELD = {
  track: 'motion-safe:h-[calc(100svh*(1+var(--held))-var(--header-room))]',
  stage: 'motion-safe:sticky motion-safe:top-(--header-room) motion-safe:h-[calc(100svh-var(--header-room))] motion-safe:overflow-clip motion-safe:py-0 motion-safe:pt-[max(0px,calc(64px-var(--header-room)))] motion-safe:pb-40 md:motion-safe:py-0',
  pictures: 'motion-safe:relative motion-safe:block motion-safe:aspect-4/5 motion-safe:min-h-0 motion-safe:overflow-clip motion-safe:rounded-s md:motion-safe:max-h-[calc(100svh-var(--header-room)-var(--spacing-64))]',
  picture: 'motion-safe:absolute motion-safe:inset-0 motion-safe:transition-opacity motion-safe:duration-short motion-safe:ease-smooth',
  shape: 'motion-safe:aspect-auto motion-safe:h-full',
  caption: 'motion-safe:hidden',
  label: 'md:motion-reduce:self-start',
  names: 'motion-reduce:hidden',
} as const

/** Under reduced motion by a story's word: none of it, and no second list of names. */
const NOT_HELD = { track: '', stage: '', pictures: '', picture: '', shape: '', caption: '', label: 'md:self-start', names: 'hidden' } as const

/**
 * AddOnFeature (W98, WQ292; Figma 1993:9066): a label in Label 12, a picture, 4 by 5, and the Add-ons' names in H1, all
 * centred in the window. The module fills the window and stays there while the page scrolls: each name has half a window
 * of scrolling, and while it is the current one it is Text/Primary, the rest are muted, and the picture is its own. Only
 * those two change. After the last the module scrolls on.
 *
 * A name is a button: pressed, it goes to the middle of its stretch, at once while the module is held (nothing but the
 * name and the picture is seen to change), or by the site's smooth scroll when it is still on its way in or out.
 *
 * From 768px the label is at the second column, the picture on ten from the sixth (W116: Figma's larger picture, 1993:9064;
 * it was six from the eighth) and the names on the last seven. A window too short for the picture's own height cuts it to
 * what is left under the header, less 32px above and below. Below 768px they are one under the other, 40px apart; a phone too
 * short for all of it cuts the picture's height, never the names.
 *
 * A screen reader hears every name, the current one marked, and only the current picture. With reduced motion nothing is
 * held or changes: each Add-on's picture, with its name under it, in order.
 */
export function AddOnFeature({ heading, items, theme, sectionId, reducedMotion: reducedMotionSet }: AddOnFeatureProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const held = reducedMotionSet === true ? NOT_HELD : HELD
  const headingId = useId()
  const lenis = useLenis()
  const track = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState(0)

  /** The track's top, down from where the stage is held, and how far the page scrolls for one Add-on. */
  const measure = useCallback(() => {
    const top = (track.current?.getBoundingClientRect().top ?? 0) - headerRoom()
    const room = (track.current?.offsetHeight ?? 0) - (stage.current?.offsetHeight ?? 0)
    return { top, room, step: room / items.length }
  }, [items.length])

  const look = useCallback(() => {
    const { top, step } = measure()
    setCurrent(currentItem(-top, step, items.length))
  }, [measure, items.length])
  useWhereScrolled(track, look)

  const show = (index: number) => {
    const { top, room, step } = measure()
    const to = window.scrollY + top + middleOfItem(index, step)
    const isHeld = top <= 0 && -top <= room
    if (!lenis) window.scrollTo(0, to)
    else if (isHeld) lenis.scrollTo(to, { immediate: true, force: true })
    else lenis.scrollTo(to, { duration: DURATION_LONG, easing: EASE_SMOOTH })
  }

  return (
    <ModuleSection module="add-on-feature" theme={theme} sectionId={sectionId} {...(heading ? { 'aria-labelledby': headingId } : {})}>
      <div ref={track} data-add-on-feature="track" className={held.track} style={{ '--held': items.length * HOLD_PER_ITEM } as CSSProperties}>
        <div
          ref={stage}
          data-add-on-feature="stage"
          className={`flex flex-col justify-center gap-40 px-16 py-120 md:page-grid md:content-center md:items-center md:gap-y-0 md:py-160 ${held.stage}`}
        >
          {heading ? (
            <h2 id={headingId} className={`text-label-12 text-text-primary md:col-span-4 md:col-start-2 ${held.label}`}>
              {heading}
            </h2>
          ) : null}
          <ul data-add-on-feature="pictures" className={`flex w-full flex-col gap-64 md:col-span-10 md:col-start-6 ${held.pictures}`}>
            {items.map((item, index) => {
              const shown = reducedMotion || index === current
              return (
                <li
                  key={item.key}
                  data-add-on-picture={item.key}
                  {...(shown ? {} : { 'aria-hidden': true })}
                  // The ones before the current stay as they are beneath it, so one gives way to the next with nothing showing between.
                  className={`flex flex-col gap-16 ${held.picture} ${index <= current || reducedMotionSet === true ? '' : 'motion-safe:opacity-0'}`}
                >
                  {item.picture ? (
                    <ModuleMedia picture={item.picture} video={null} desktopSizes="42vw" className={`aspect-4/5 w-full ${held.shape}`} />
                  ) : (
                    <div className={`bg-object-product-bg motion-reduce:hidden ${reducedMotionSet === true ? 'hidden' : 'h-full'}`} />
                  )}
                  <p className={`text-h1 text-text-primary ${held.caption}`}>{item.name}</p>
                </li>
              )
            })}
          </ul>
          <ul data-add-on-feature="names" className={`flex flex-col items-start gap-24 md:col-span-7 md:col-start-18 ${held.names}`}>
            {items.map((item, index) => (
              <li key={item.key}>
                <button
                  type="button"
                  data-add-on-name={item.key}
                  {...(index === current ? { 'aria-current': true } : {})}
                  onClick={() => show(index)}
                  className={`block text-left text-h1 transition-colors duration-short ease-smooth ${index === current ? 'text-text-primary' : 'text-text-muted-primary'}`}
                >
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </ModuleSection>
  )
}
