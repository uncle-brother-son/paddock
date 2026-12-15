'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { SiteLink } from '@/components/ui/SiteLink'
import { shareLinks } from '@/lib/blog/share'
import { SITE_URL } from '@/lib/site'

/**
 * Where the links are. From 768px in "Share"'s own place, in one cell with it against its right edge, so the room for
 * them is always kept and nothing moves. Below, that room would push the category and the date beside it on to a second
 * line, where Figma draws one: there they open 16px under "Share", in the 40px that is free above the title.
 */
const PLACE = 'absolute top-full right-0 pt-16 md:static md:col-start-1 md:row-start-1 md:pt-0'

/**
 * Figma "ShareButton" (03 UI, 2207:39251). State=default: the share icon and "Share", 6px apart, in Label 12.
 * State=hover: the places the page can be shared to in its place, 12px apart. Figma draws Instagram first; it has no
 * web address that shares a page, so it is not here (Wayne, 15 Dec), and the last is spelt WhatsApp.
 *
 * The three are always there as links, each opening in a new tab: a screen reader and the Tab key meet them without
 * "Share" being pressed, and they show while the keyboard is on one. "Share" itself is for a pointer: a mouse over it
 * shows them, and on a touch screen a tap does, until a tap anywhere else.
 */
export function ShareButton({ title }: { title: string | null }) {
  const path = usePathname()
  const group = useRef<HTMLDivElement>(null)
  const [tapped, setTapped] = useState(false)

  useEffect(() => {
    if (!tapped) return
    const elsewhere = (event: PointerEvent) => {
      if (!group.current?.contains(event.target as Node)) setTapped(false)
    }
    document.addEventListener('pointerdown', elsewhere)
    return () => document.removeEventListener('pointerdown', elsewhere)
  }, [tapped])

  return (
    <div ref={group} data-share="" {...(tapped ? { 'data-open': '' } : {})} className="group/share pointer-events-none relative grid shrink-0 items-center justify-items-end text-text-primary">
      <button
        type="button"
        // The links beside it say all it says: it is neither read out nor a stop for the Tab key.
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => setTapped(true)}
        className="pointer-events-auto relative col-start-1 row-start-1 flex items-center gap-6 after:absolute after:-inset-8 md:group-hover/share:opacity-0 md:group-has-focus-visible/share:opacity-0 md:group-data-open/share:opacity-0"
      >
        <Icon name="share" />
        <span className="text-label-12">Share</span>
      </button>
      <ul
        aria-label="Share"
        className={`${PLACE} flex items-center gap-12 opacity-0 group-hover/share:pointer-events-auto group-hover/share:opacity-100 group-has-focus-visible/share:pointer-events-auto group-has-focus-visible/share:opacity-100 group-data-open/share:pointer-events-auto group-data-open/share:opacity-100`}
      >
        {shareLinks({ url: new URL(path, SITE_URL).toString(), title }).map((link) => (
          <li key={link.name} className="flex">
            <SiteLink href={link.href} className="relative text-label-12 after:absolute after:-inset-x-4 after:-inset-y-8">
              {link.name}
            </SiteLink>
          </li>
        ))}
      </ul>
    </div>
  )
}
