'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type KeyboardEvent } from 'react'

import { Select } from '@/components/ui/form-controls/Select'
import { SiteLink } from '@/components/ui/SiteLink'
import type { AccountSection } from '@/contracts/sign-in'
import { LOG_OUT, SECTION_PAGES } from '@/lib/account/sections'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

/** The phone's list: the value that is Log out rather than a section. */
export const LOG_OUT_CHOICE = 'log-out'

/**
 * W92z2 (the W92z audit's M-a11y 8; WCAG 3.2.2): the keys that change a closed list's choice by themselves. On Windows
 * an arrow does (on a Mac it opens the list instead), and a letter jumps to the choice that starts with it.
 */
const CHOOSING_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']
const choosesByItself = (key: string): boolean => CHOOSING_KEYS.includes(key) || (key.length === 1 && key !== ' ')

/**
 * How long after such a key a change of the list is taken to be that key's own, in thousandths of a second. The
 * browser makes that change as it handles the key; a choice made in the open list comes later, after another key
 * (Enter) or none (a pointer, a finger).
 */
const KEY_CHANGE_WITHIN = 300

type AccountNavProps = {
  /** The sections this customer sees, in the menu's order (W85a's who am I). */
  sections: readonly AccountSection[]
  /** The section the page belongs to (a detail page is its section's). */
  active: AccountSection
  onLogOut: () => void
}

/**
 * Figma "AccountNav" (05 Modules > Account, 1137:10804; on the Dashboard 1231:27378): the account's menu, only the
 * sections this customer sees (backend log 25). From 768px a list in Label 12, 16px apart, the page's own section in
 * Text/Primary and the rest in Text/Muted Primary, with Log out 32px under them in Copy 14, muted. On a phone it is
 * Figma's Select (1231:28748) showing the page's section, a choice of which goes to that section; Log out is its last
 * choice (Wayne, 30 Nov). W92z2 (M-a11y 8): a choice by pointer or touch, or made in the open list, goes at once; a
 * choice a key made by itself is held (shown in the list) and gone to only on Enter or when the focus leaves the menu,
 * and Log out only on Enter: an arrow key never changes the page or logs out. Escape puts the page's section back.
 * W92z2 (N-screens 6): each link's name for a screen reader is its words as written, not the capitals they are drawn in.
 *
 * W92e3 (WQ207): `data-account="nav"` is what the page transition knows the menu by. From one account page to another
 * it stays where it is while the rest of the page changes, as the info pages' menu does (MENU_PAGES in
 * lib/motion/page-transition.ts, and the `account-menu` rules in app/globals.css).
 */
export function AccountNav({ sections, active, onLogOut }: AccountNavProps) {
  const router = useRouter()
  const choices = [...sections.map((section) => ({ value: section, label: SECTION_PAGES[section].label })), { value: LOG_OUT_CHOICE, label: LOG_OUT }]

  /** A choice a key made by itself, waiting for Enter or for the focus to leave the menu. */
  const [held, setHeld] = useState<string | null>(null)
  /** The last key pressed on the list, and when. */
  const lastKey = useRef<{ key: string; at: number } | null>(null)

  const go = (value: string) => {
    if (value === LOG_OUT_CHOICE) return onLogOut()
    const page = sections.find((section) => section === value)
    if (page && page !== active) router.push(SECTION_PAGES[page].path, { transitionTypes: PAGE_TRANSITION_TYPES })
  }

  const choose = (value: string) => {
    const key = lastKey.current
    if (key && choosesByItself(key.key) && performance.now() - key.at < KEY_CHANGE_WITHIN) return setHeld(value)
    setHeld(null)
    go(value)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
    lastKey.current = { key: event.key, at: performance.now() }
    if (held === null) return
    if (event.key === 'Enter') {
      event.preventDefault()
      setHeld(null)
      go(held)
    } else if (event.key === 'Escape') {
      setHeld(null)
    }
  }

  /** The focus leaves the menu with a choice held: its section is gone to. Log out is not: that takes Enter. */
  const onBlur = () => {
    if (held === null) return
    setHeld(null)
    if (held !== LOG_OUT_CHOICE) go(held)
  }

  return (
    <nav aria-label="Account" data-account="nav">
      <Select className="md:hidden" label="Account section" value={held ?? active} options={choices} onValue={choose} onKeyDown={onKeyDown} onBlur={onBlur} />
      <div className="hidden flex-col gap-32 md:flex">
        <ul className="flex flex-col gap-16">
          {sections.map((section) => (
            <li key={section}>
              <SiteLink
                href={SECTION_PAGES[section].path}
                aria-label={SECTION_PAGES[section].label}
                {...(section === active ? { 'aria-current': 'page' as const } : {})}
                className={`relative block text-label-12 after:absolute after:-inset-y-4 after:inset-x-0 ${section === active ? 'text-text-primary' : 'text-text-muted-primary'}`}
              >
                {SECTION_PAGES[section].label}
              </SiteLink>
            </li>
          ))}
        </ul>
        <button type="button" onClick={onLogOut} className="self-start text-copy-14 text-text-muted-primary">
          {LOG_OUT}
        </button>
      </div>
    </nav>
  )
}
