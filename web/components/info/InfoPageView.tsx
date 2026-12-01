import { Grid } from '@/components/layout/Grid'
import type { InfoMenuEntry } from '@/lib/info/view'

import { InfoMenu } from './InfoMenu'
import { InfoParts, type InfoPartsOf } from './InfoParts'

type InfoPageViewProps = {
  page: InfoPartsOf & { title: string }
  /** Every info page, the one being read marked (lib/info/view.ts: `infoMenuEntries`). */
  menu: readonly InfoMenuEntry[]
}

/**
 * W90c2 (WQ157, WQ158), and W90c5 (WQ166: Wayne's redrawn desktop frames): an info page as Figma draws it, on Fjord
 * (03 Designs - Stage 2, desktop / phone: Terms & Conditions 2048:47335 / 1287:38288, Privacy 2048:47162 / 1291:38816,
 * Health & Safety 2048:47596 / 2031:46661, Lost & Found 2048:47803 / 1291:39233, Manage Cookies 2048:47957 /
 * 1292:40019). One layout for them all; each page shows the parts Sanity holds for it (components/info/InfoParts.tsx).
 *
 * From 768px (WQ166): the title (H1) on the grid's columns 7 to 21, 160px from the top of the page (the header's 73px
 * lie over the first of them), with 160px under it; then, in one row, the menu in columns 1 to 5 and the page's parts
 * in columns 7 to 21, so the menu's first line and the parts' first line are level; 160px above the footer. The menu
 * stays in the window as the page scrolls, 180px from the window's top: Figma's menu is a frame level with the title,
 * sticky at top 0, with 180px of padding above its first line (the title's 20 and the 160 under it), so at rest its
 * first line is level with the parts and, stuck, it is 180px down, 107px clear of the header when that comes back on
 * a scroll up. Here the menu is in the parts' row, which is what keeps the two level whatever the title's height, and
 * sticks at that same 180px. Figma draws the menu 284px wide and the parts 3px left of the title; both are on the
 * grid here, as the account's layout is (components/account/AccountShell.tsx).
 *
 * On a phone (unchanged by WQ166): the menu's Select 16px under the header, the title 112px under the header with
 * 32px beneath it, then the parts 32px on; 120px above the footer.
 *
 * The header lies over the top of every page: on a phone its own height (57px) comes first. In the page's HTML the
 * menu comes before the title, as it does on a phone; from 768px the title is placed above it.
 */
export function InfoPageView({ page, menu }: InfoPageViewProps) {
  return (
    <Grid as="article" data-theme="fjord" data-info="page" className="flex-1 content-start items-start bg-surface-primary pt-[calc(57px_+_var(--spacing-80))] pb-120 md:py-160">
      {/* A phone: the Select lies over the top of the 80px above the title, 16px under the header (Figma "Menu", 74px high). */}
      <div className="col-span-full -mt-64 h-64 md:sticky md:top-[180px] md:col-span-5 md:col-start-1 md:row-start-2 md:mt-0 md:h-auto">
        <InfoMenu entries={menu} />
      </div>
      {/* The room above and below the title is its cell's, so the heading is as tall as its words. */}
      <div className="col-span-full py-32 md:col-span-15 md:col-start-7 md:row-start-1 md:pt-0 md:pb-160">
        <h1 className="text-h1 text-text-primary">{page.title}</h1>
      </div>
      <div className="col-span-full pt-32 md:col-span-15 md:col-start-7 md:row-start-2 md:pt-0">
        <InfoParts page={page} outline="page" />
      </div>
    </Grid>
  )
}
