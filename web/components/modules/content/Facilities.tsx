'use client'

import { useLenis } from 'lenis/react'
import { useLayoutEffect, useRef, type FocusEvent } from 'react'

import type { FacilitiesContent } from '@/lib/modules/content'

import { ModuleMedia } from './ModuleMedia'
import { ParagraphWords } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

type FacilitiesProps = FacilitiesContent & {
  /** For Storybook and tests: reduced motion on (the rows simply one under the other), whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/**
 * What makes the rows a stack, only for a visitor who has not asked for less motion. Each row is as tall as the tallest
 * (`--row`, below), so it covers the one before it whole and they all leave together. It holds 120px under the window's
 * top, or higher when it is taller than the room under that: its foot is then at the window's foot, so all of it has been
 * seen before the next comes over it. Below 768px it holds at the window's top, and the 64px over its title are its own.
 */
const STACKED = 'motion-safe:sticky motion-safe:top-[min(0px,calc(100svh-var(--row,0px)))] motion-safe:min-h-(--row) md:motion-safe:top-[min(120px,calc(100svh-var(--row,0px)))]'

/**
 * Facilities (W98, WQ291; Figma 1899:9112): rows of a title in H2, text in Copy 14 and a picture or video of their own,
 * 5 by 4, which stack like cards as the page scrolls: each row holds near the window's top and the next slides up over it
 * until it is covered. After the last the whole stack scrolls away as any module does.
 *
 * From 768px a row is the title on five of the 24 columns, the text on six and the picture on the right-hand twelve, with
 * a hairline over the words. Below, the title, the text and the picture are one under the other, the picture the window's
 * whole width, with 64px over each title: part of the row, so a title sliding up over the row before is clear of its words. The picture has square corners.
 *
 * It is the browser's own sticking, so it works with no script; the script only makes the rows equally tall, and brings a
 * row back when the keyboard reaches a link or a video's button in it while another row covers it. With reduced motion
 * nothing sticks: the rows are one under the other.
 */
export function Facilities({ rows, theme, sectionId, reducedMotion }: FacilitiesProps) {
  const lenis = useLenis()
  const list = useRef<HTMLUListElement>(null)

  useLayoutEffect(() => {
    const stack = list.current
    if (!stack) return
    // Each row's own height, whatever height the stack has given it.
    const insides = [...stack.querySelectorAll<HTMLElement>('[data-facility-inside]')]
    const measure = () => stack.style.setProperty('--row', `${Math.ceil(Math.max(...insides.map((one) => one.getBoundingClientRect().height)))}px`)
    measure()
    const sizes = new ResizeObserver(measure)
    for (const one of insides) sizes.observe(one)
    return () => sizes.disconnect()
  }, [rows])

  /** The keyboard has reached something in a row that a later row covers: the page goes back, at once, to where the row is whole. */
  const uncover = (event: FocusEvent<HTMLLIElement>) => {
    const row = event.currentTarget
    const next = row.nextElementSibling
    const stack = list.current
    if (!stack || !next || next.getBoundingClientRect().top >= event.target.getBoundingClientRect().bottom) return
    // Where the row would be with nothing holding it, less where it holds: the page as it is when the row has just arrived.
    const resting = stack.getBoundingClientRect().top + [...stack.children].indexOf(row) * row.offsetHeight
    const top = window.scrollY + resting - (Number.parseInt(getComputedStyle(row).top, 10) || 0)
    if (lenis) lenis.scrollTo(top, { immediate: true, force: true })
    else window.scrollTo(0, top)
  }

  return (
    <ModuleSection module="facilities" theme={theme} sectionId={sectionId} className="py-80 md:pt-[200px]">
      <ul ref={list}>
        {rows.map((row) => (
          <li key={row.key} data-facility={row.key} onFocus={uncover} className={`bg-surface-primary ${reducedMotion === true ? '' : STACKED}`}>
            <div data-facility-inside="" className="pt-64 md:page-grid md:pt-0">
              <div className="relative flex flex-col gap-32 px-16 pb-32 md:col-span-12 md:grid md:grid-cols-12 md:content-start md:gap-x-8 md:gap-y-0 md:px-0 md:pt-32">
                {/* Figma's hairline, half a pixel, lies inside the box: it takes no room from the words. */}
                <div data-facility-line="" className="absolute inset-x-0 top-0 hidden border-t-[0.5px] border-text-muted-primary md:block" />
                {row.title ? <h2 className="text-h2 text-text-primary md:col-span-5">{row.title}</h2> : null}
                {row.text.length > 0 ? (
                  <div data-facility-text="" className="text-copy-14 text-text-primary md:col-span-6 md:col-start-6 [&>p+p]:mt-8">
                    {row.text.map((paragraph) => (
                      <p key={paragraph.key}>
                        <ParagraphWords paragraph={paragraph} />
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
              {row.media ? (
                <div className="md:col-span-12">
                  <ModuleMedia {...row.media} desktopSizes="50vw" square className="aspect-5/4 w-full" {...(reducedMotion === undefined ? {} : { reducedMotion })} />
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </ModuleSection>
  )
}
