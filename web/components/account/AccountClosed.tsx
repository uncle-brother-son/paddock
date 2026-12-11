'use client'

import { useEffect, useRef } from 'react'

import { ButtonLabel, SMALL_PRIMARY_BUTTON } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import type { ClosedView, ClosePart } from '@/lib/account/close'
import { ACCOUNT_CLOSE_COPY as COPY } from '@/lib/account/words'

import { usePageTop } from './usePageTop'

/**
 * The Close pages' panel (Figma 1067:8152, 1067:8369): Surface/Card, 4px corners, 16px all round; each title in Label 12
 * with its sentence 16px under it in Copy 12, Text/Muted Primary, and 32px to the next.
 */
export function CloseParts({ parts }: { parts: readonly ClosePart[] }) {
  return (
    <div data-close-panel="" className="flex w-full flex-col gap-32 rounded-s bg-surface-card p-16">
      {parts.map((part) => (
        <div key={part.key} className="flex flex-col gap-16">
          <h2 className="text-label-12 text-text-primary">{part.title}</h2>
          <p className="text-copy-12 text-text-muted-primary">{part.body}</p>
        </div>
      ))}
    </div>
  )
}

/**
 * The account's last page (W92o; Figma "Your account is closed", 1067:8329, on a phone 1086:14302), drawn by AccountShell
 * in the account's place once it has closed: no menu, its column from the grid's 6th to the 20th; the title and where the
 * confirmation went, how to come back on the panel, and Back to home (Button Type=primary), 32px apart. Figma's part about a
 * membership is left out: it had to have ended first (WQ253). It comes with no change of address, so it starts as a page's
 * arrival does: from the top, its heading focused.
 */
export function AccountClosed({ view }: { view: ClosedView }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const toTop = usePageTop()
  useEffect(() => toTop(heading.current), [toTop])
  return (
    <div data-account="closed" className="col-span-full flex flex-col items-start gap-32 md:col-span-15 md:col-start-6">
      <div data-page-intro="" className="flex w-full flex-col gap-16">
        <h1 ref={heading} className="text-label-12 text-text-primary">
          {COPY.closedTitle}
        </h1>
        <p className="text-copy-12 [overflow-wrap:anywhere] text-text-muted-primary">{view.intro}</p>
      </div>
      <CloseParts parts={view.parts} />
      <SiteLink href="/" className={SMALL_PRIMARY_BUTTON}>
        <ButtonLabel>{COPY.backToHome}</ButtonLabel>
      </SiteLink>
    </div>
  )
}
