'use client'

import { useRouter } from 'next/navigation'

import { Select } from '@/components/ui/form-controls/Select'
import { SiteLink } from '@/components/ui/SiteLink'
import type { InfoMenuEntry } from '@/lib/info/view'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

type InfoMenuProps = {
  /** Every info page in the menu's order, the one being read marked (lib/info/view.ts: `infoMenuEntries`). */
  entries: readonly InfoMenuEntry[]
}

/**
 * W90c2 (WQ158): the info pages' menu (Figma "AccountNav" on Terms & Conditions 2048:47337 and each other info frame;
 * on a phone "Menu" 1340:35220 with Figma's Select). It lists every info page. From 768px a list in Label 12, 16px
 * apart, the page being read in Text/Primary and the rest in Text/Muted Primary, with no other mark (as the account's
 * menu, components/modules/account/AccountNav.tsx, whose layer the frames copy). On a phone it is the Select showing
 * the page being read; a choice of another goes to it.
 *
 * Figma's redrawn frames (WQ166) list five pages (Terms & Conditions, Privacy Policy, Health & Safety, Lost & Found
 * Policy, Manage Cookies), each marking its own; Shipping & Returns has no frame. WQ158 is the rule: every info page,
 * the one being read marked.
 *
 * W90c5 (WQ167): `data-info="menu"` is what the page transition knows the menu by. From one info page to another
 * it stays where it is while the rest of the page changes (keepAcrossPages in lib/motion/page-transition.ts, and
 * the `info-menu` rules in app/globals.css), on a phone as from 768px: there the Select stays under the header,
 * showing the page chosen.
 */
export function InfoMenu({ entries }: InfoMenuProps) {
  const router = useRouter()
  const current = entries.find((entry) => entry.current)

  const choose = (slug: string) => {
    const page = entries.find((entry) => entry.slug === slug)
    if (page && !page.current) router.push(page.href, { transitionTypes: PAGE_TRANSITION_TYPES })
  }

  return (
    <nav aria-label="Information" data-info="menu">
      <Select className="md:hidden" label="Information page" value={current?.slug ?? ''} options={entries.map((entry) => ({ value: entry.slug, label: entry.title }))} onValue={choose} />
      <ul className="hidden flex-col gap-16 md:flex">
        {entries.map((entry) => (
          <li key={entry.slug}>
            <SiteLink
              href={entry.href}
              {...(entry.current ? { 'aria-current': 'page' as const } : {})}
              className={`relative block text-label-12 after:absolute after:-inset-y-4 after:inset-x-0 ${entry.current ? 'text-text-primary' : 'text-text-muted-primary'}`}
            >
              {entry.title}
            </SiteLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
