import type { ReactNode } from 'react'

import { SiteLink } from './SiteLink'

type TextLinkProps = {
  href: string
  /**
   * Figma "Link 14" or "Link 12". A link in a paragraph takes its paragraph's size: Copy 14 has Link 14, Copy 12 Link 12.
   * `text`: a link in a text style that has no link style of its own (a module's large text in H1 or H2, WQ89): it
   * keeps its paragraph's type and is underlined, with the same colours.
   */
  size?: 14 | 12 | 'text'
  /** Opens in a new tab. WQ232 (W93a): a link to another site always does (SiteLink); this is for a page of the site that should. */
  newTab?: boolean
  /**
   * W91b (WQ189's treatment, as Confirm's presses have it): a link inside Sanity's running text. The keyboard's ring
   * stands 1px out, not the site's 2px, and the link has room either side so the ring runs over no letter: `before`
   * and `after` in px (RichText's `linkRoom` works them out). Left out, the site's ring with no room.
   */
  room?: TextLinkRoom
  className?: string
  /** W94a: something done as it is pressed, before the link is followed (an order's receipt marks the tab, lib/account/receipt.ts), as the account's SecondaryLink has. */
  onPress?: () => void
  children: ReactNode
}

export type TextLinkRoom = { before: 0 | 2; after: 0 | 2 | 4 }

// Whole class names, so Tailwind finds them.
const ROOM_BEFORE = { 0: '', 2: 'ml-2' } as const
const ROOM_AFTER = { 0: '', 2: 'mr-2', 4: 'mr-4' } as const

/**
 * A link in running text (WQ28): underlined always, Text/Muted Primary, turning Text/Primary on hover and on
 * keyboard focus (with the focus ring) over the short duration and the smooth curve. Cards, the menu, buttons and
 * the logo are links with designs of their own and do not use this.
 */
export function TextLink({ href, size = 14, newTab = false, room, className, onPress, children }: TextLinkProps) {
  const style = size === 'text' ? 'underline' : size === 12 ? 'text-link-12' : 'text-link-14'
  const roomed = room ? ` ${ROOM_BEFORE[room.before]} ${ROOM_AFTER[room.after]} focus-visible:outline-offset-1` : ''
  return (
    <SiteLink
      href={href}
      newTab={newTab}
      className={`${style} text-text-muted-primary transition-colors duration-short ease-smooth hover:text-text-primary focus-visible:text-text-primary${roomed} ${className ?? ''}`}
      {...(onPress ? { onClick: onPress } : {})}
    >
      {children}
    </SiteLink>
  )
}
