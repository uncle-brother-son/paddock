'use client'

import { Fragment, useState } from 'react'

import { Grid } from '@/components/layout/Grid'
import { galleryColumns, type GalleryScrollContent, type GalleryScrollItem } from '@/lib/modules/content'

import { ModuleMedia } from './ModuleMedia'
import { ModuleSection } from './ModuleSection'

type GalleryScrollProps = GalleryScrollContent & {
  /** For Storybook and tests: reduced motion on or off for its videos, whatever the visitor's own setting. */
  reducedMotion?: boolean
}

/** Each of its two columns from 768px, the left one 80px lower than the right. Below, the left's pictures and then the right's. */
const COLUMN = ['md:col-start-9 md:pt-80', 'md:col-start-17'] as const

/**
 * GalleryScroll (W95, WQ271; Figma 1648:14992): pictures and videos, each with its own note, with 120px above and below
 * (80px below 768px).
 *
 * From 768px they are in two columns of eight, 8px apart. Their notes are one paragraph in Copy 14, Text/Muted Primary,
 * with commas between them, at the foot of a box 800px tall (or the window's height, when that is less) that stays in
 * place at the left until the pictures have passed. Pointing at a picture turns its own note Text/Primary, the others
 * staying muted; moving on to a picture with the Tab key does the same.
 *
 * Below 768px it is one column, four of the six, in the pictures' own order, each with its note 8px under it and 32px
 * between them. A visitor who asked for less motion gets the same from 768px: each note under its picture, and nothing
 * that sticks or answers to a pointer.
 *
 * A screen reader hears each note as its picture's caption on every screen, never the paragraph too.
 */
export function GalleryScroll({ items, theme, sectionId, reducedMotion }: GalleryScrollProps) {
  const [pointed, setPointed] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const active = pointed ?? focused
  const noted = items.filter((item) => item.note !== null)

  const figure = (item: GalleryScrollItem) => (
    <li key={item.key}>
      <figure
        data-gallery-item={item.key}
        // A stop for the Tab key, so its note can be turned black without a mouse.
        tabIndex={0}
        onPointerEnter={() => setPointed(item.key)}
        // A finger lifting is not a pointer leaving: its note stays black until another picture is touched.
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') setPointed(null)
        }}
        onFocus={(event) => {
          if (event.target.matches(':focus-visible')) setFocused(item.key)
        }}
        onBlur={() => setFocused(null)}
        className="flex flex-col gap-8"
      >
        <ModuleMedia
          picture={item.picture}
          video={item.video}
          desktopSizes="33vw"
          mobileSizes="66vw"
          className={`w-full ${item.shape === 'landscape' ? 'aspect-5/4' : 'aspect-4/5'}`}
          {...(reducedMotion === undefined ? {} : { reducedMotion })}
        />
        {item.note ? <figcaption className="text-copy-14 text-text-muted-primary md:motion-safe:sr-only">{item.note}</figcaption> : null}
      </figure>
    </li>
  )

  return (
    <ModuleSection module="gallery-scroll" theme={theme} sectionId={sectionId} className="py-80 md:py-120">
      <Grid className="gap-y-32">
        {noted.length > 0 ? (
          <div aria-hidden="true" className="hidden md:col-span-4 md:col-start-1 md:row-start-1 md:motion-safe:block">
            {/* Figma's box is 800 tall in a window of 900: in a shorter one it is the window's height (less a header that stays, W107), so the notes are always in sight. */}
            <p data-gallery-notes="" className="flex h-[min(800px,calc(100vh-var(--header-room)))] flex-col justify-end pb-32 md:motion-safe:sticky md:top-(--header-room)">
              <span className="text-copy-14 text-text-muted-primary">
                {noted.map((item, index) => (
                  <Fragment key={item.key}>
                    {index > 0 ? ', ' : null}
                    <span data-gallery-note={item.key} className={`transition-colors duration-long ease-smooth ${item.key === active ? 'text-text-primary' : ''}`}>
                      {item.note}
                    </span>
                  </Fragment>
                ))}
              </span>
            </p>
          </div>
        ) : null}
        {galleryColumns(items).map((column, index) =>
          column.length > 0 ? (
            <ul key={COLUMN[index]} className={`col-span-4 col-start-2 flex flex-col gap-32 md:col-span-8 md:row-start-1 md:gap-8 ${COLUMN[index]}`}>
              {column.map(figure)}
            </ul>
          ) : null,
        )}
      </Grid>
    </ModuleSection>
  )
}
