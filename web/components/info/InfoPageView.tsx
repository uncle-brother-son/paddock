import { Grid } from '@/components/layout/Grid'
import { StickyColumn } from '@/components/layout/StickyColumn'
import type { InfoMenuEntry } from '@/lib/info/view'

import { InfoMenu } from './InfoMenu'
import { InfoParts, type InfoPartsOf } from './InfoParts'

type InfoPageViewProps = {
  page: InfoPartsOf & { title: string }
  /** Every info page, the one being read marked (lib/info/view.ts: `infoMenuEntries`). */
  menu: readonly InfoMenuEntry[]
}

/**
 * W90c2 (WQ157, WQ158): an info page as Figma draws it, on Fjord (03 Designs - Stage 2: Health & Safety 2031:46578 /
 * 2031:46661, Terms & Conditions 1283:28697 / 1287:38288, Privacy 1291:38717 / 1291:38816, Lost & Found 1291:39151 /
 * 1291:39233, Manage Cookies 1292:39962 / 1292:40019). One layout for them all; each page shows the parts Sanity
 * holds for it (components/info/InfoParts.tsx).
 *
 * From 768px: the title (H1) on the grid's columns 7 to 21, 80px under the header and 80px above the row beneath; in
 * that row, 64px down, the menu in columns 1 to 5 and the page's parts in columns 7 to 21, each with 24px above it; the
 * menu stays in the window as the page scrolls (Figma: sticky, top 0); 120px above the footer. Figma draws the menu
 * 284px wide and the parts 3px left of the title; both are on the grid here, as the account's layout is
 * (components/account/AccountShell.tsx).
 *
 * On a phone: the menu's Select 16px under the header, the title 112px under the header with 32px beneath it, then
 * the parts 32px on.
 *
 * The header lies over the top of every page: its own height (57px, 73 from 768px) comes first. In the page's HTML the
 * menu comes before the title, as it does on a phone; from 768px the title is placed above it.
 */
export function InfoPageView({ page, menu }: InfoPageViewProps) {
  return (
    <Grid as="article" data-theme="fjord" data-info="page" className="flex-1 content-start items-start bg-surface-primary pt-[calc(57px_+_var(--spacing-80))] pb-120 md:pt-[73px]">
      {/* A phone: the Select lies over the top of the 80px above the title, 16px under the header (Figma "Menu", 74px high). */}
      <StickyColumn place="col-span-full -mt-64 h-64 md:col-span-5 md:col-start-1 md:row-start-2 md:mt-64 md:h-auto" className="md:pt-24">
        <InfoMenu entries={menu} />
      </StickyColumn>
      {/* The room above and below the title is its cell's, so the heading is as tall as its words. */}
      <div className="col-span-full py-32 md:col-span-15 md:col-start-7 md:row-start-1 md:py-80">
        <h1 className="text-h1 text-text-primary">{page.title}</h1>
      </div>
      <div className="col-span-full pt-32 md:col-span-15 md:col-start-7 md:row-start-2 md:mt-64 md:pt-24">
        <InfoParts page={page} firstOpen outline="page" />
      </div>
    </Grid>
  )
}
