'use client'

import { useCallback, useRef } from 'react'

import { Grid } from '@/components/layout/Grid'
import type { BackgroundScrollContent } from '@/lib/modules/content'
import { backgroundOpacity } from '@/lib/modules/scroll'
import { usePrefersReducedMotion } from '@/lib/motion/reduced-motion'

import { HeroMediaFill } from './HeroMedia'
import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'
import { useWhereScrolled } from './useWhereScrolled'

type BackgroundScrollProps = BackgroundScrollContent & {
  /** For Storybook and tests: reduced motion on (the background, then the pictures under it), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * Where each picture stands, the four places Figma draws over and over: from 768px on six of the 24 columns, at the left
 * and the right in turn, the right one 240px lower than the left; below, on four of the six, at each side in turn.
 */
const PLACE = [
  'col-start-1 md:col-start-2',
  'col-start-3 md:col-start-19 md:mt-240',
  'col-start-1 md:col-start-3',
  'col-start-3 md:col-start-16 md:mt-240',
] as const

/** How it moves, only for a visitor who has not asked for less motion: the background stays, and the pictures start over it. */
const HELD = {
  section: 'motion-safe:min-h-[200lvh]',
  background: 'motion-safe:sticky motion-safe:top-0',
  pictures: 'motion-safe:-mt-[100lvh] motion-safe:pt-[370px]',
} as const
const NOT_HELD = { section: '', background: '', pictures: '' } as const

/**
 * BackgroundScroll (W98, WQ293; Figma's The Experience, 1340:43824): a picture or video that fills the window, with
 * Object/Dark Shade over it and a short line in Label 12 on it, centred, 320px down. It stays in the window while the
 * line scrolls off and pictures, 4 by 5 with square corners, scroll up over it. As they pass it fades to nothing, in step
 * with the scrolling and in a straight line (lib/modules/scroll.ts says from where to where), and what is left is the
 * section's own colour: its theme's.
 *
 * The background and the line are in the Dark mode whatever the section's theme, so the line and the header over it are
 * light on the picture. Once it has gone it is not there at all, and the header takes the section's mode. Under a header
 * that stays (W107) it still fills the window, behind the header, as HeroMedia does (Wayne, 16 Dec).
 *
 * With reduced motion nothing stays, fades or passes over anything: the background with its line, then the pictures.
 */
export function BackgroundScroll({ background, line, pictures, theme, sectionId, reducedMotion: reducedMotionSet }: BackgroundScrollProps) {
  const visitorReducedMotion = usePrefersReducedMotion()
  const reducedMotion = reducedMotionSet ?? visitorReducedMotion
  const held = reducedMotionSet === true ? NOT_HELD : HELD
  const track = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)

  const look = useCallback(() => {
    const whole = track.current
    const picture = layer.current
    if (!whole || !picture) return
    const left = reducedMotion ? 1 : backgroundOpacity({ top: whole.getBoundingClientRect().top, height: whole.offsetHeight, windowHeight: picture.offsetHeight })
    picture.style.opacity = String(left)
    picture.style.visibility = left === 0 ? 'hidden' : ''
  }, [reducedMotion])
  useWhereScrolled(track, look)

  return (
    <ModuleSection module="background-scroll" theme={theme} sectionId={sectionId}>
      <div ref={track} className={`relative ${held.section}`}>
        <div ref={layer} data-background-scroll="background" data-theme="dark" className={`relative h-lvh overflow-clip ${held.background}`}>
          <HeroMediaFill picture={background.picture} video={background.video} priority={false} reducedMotion={reducedMotion} />
          <div className="pointer-events-none absolute inset-0 bg-object-dark-shade" />
        </div>
        {line ? (
          <p data-background-scroll="line" data-theme="dark" className="pointer-events-none absolute inset-x-16 top-[min(320px,40lvh)] text-center text-label-12 text-text-primary">
            {line}
          </p>
        ) : null}
        {/* The page is under the pointer between the pictures, as it is seen: the background, with its video's buttons. */}
        <Grid as="ul" data-background-scroll="pictures" className={`pointer-events-none relative gap-y-64 pt-80 pb-160 ${held.pictures}`}>
          {pictures.map(({ key, ...media }, index) => (
            <li key={key} className={`pointer-events-auto col-span-4 md:col-span-6 ${PLACE[index % PLACE.length]}`}>
              <ModuleMedia {...media} desktopSizes="25vw" mobileSizes="66vw" square className="aspect-4/5 w-full" {...(reducedMotionSet === undefined ? {} : { reducedMotion: reducedMotionSet })} />
            </li>
          ))}
        </Grid>
      </div>
    </ModuleSection>
  )
}
