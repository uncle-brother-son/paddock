'use client'

import { useEffect, useRef } from 'react'

import { Icon } from '@/components/brand/Icon'
import { BagItem } from '@/components/components/cards/BagItem'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { Button } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import { bagCount, type BagItem as BagItemData } from '@/lib/shop/bag'
import { bagLines, bagTotals, canCheckOut, type BagLineView, type BagQuote } from '@/lib/shop/bag-quote'

/** Figma "Bag — Empty" (1175:16312). */
export const BAG_EMPTY = 'Your bag is empty'

/** Not drawn: the Worker could not be asked for the bag's figures (listed in the W87 report). */
export const BAG_NOT_QUOTED = 'We couldn’t load the latest prices. Please try again.'

/** The bag's figures: still being asked, the Worker's answer, or not to be had (the last answer kept). */
export type BagQuoteState = { status: 'loading' | 'ready' | 'failed'; quote: BagQuote | null }

/** A product the Worker lowered to what is left: its words stay, and its stepper's limit, after the bag's quantity follows. */
export type KeptReduction = { message: string; most: number }

type BagDrawerProps = {
  open: boolean
  onClose: () => void
  items: readonly BagItemData[]
  quote: BagQuoteState
  /** Products lowered to what is left, by line: their note and limit stay though the next answer no longer flags them. */
  reductions?: Readonly<Record<string, KeptReduction>>
  onCount: (lineId: string, count: number) => void
  onRemove: (lineId: string) => void
  onEditAddOns: (lineId: string) => void
  onAnotherTime: (lineId: string) => void
  onCheckout: () => void
  /** W88 (WQ124): the line just added: the bag opens showing it (scrolled to, where the lines scroll). */
  shownLine?: string | null
  /** W88: its shade is there at once, with no fade, taking the booking panel's place. */
  shadeAtOnce?: boolean
}

/** A line with a reduction kept from an earlier answer, as the answer that lowered it drew it. */
function withReduction(line: BagLineView, kept: KeptReduction | undefined): BagLineView {
  if (!kept || line.kind !== 'product' || line.reduced || !line.stepper) return line
  return { ...line, reduced: kept.message, stepper: { ...line.stepper, max: Math.min(line.stepper.max, kept.most) } }
}

/** The membership or pass first, as drawn ("Bag - With Membership"); then every line as it was added. */
const inDrawnOrder = (lines: BagLineView[]): BagLineView[] => [...lines.filter((line) => line.kind === 'membership' || line.kind === 'session_pass'), ...lines.filter((line) => line.kind !== 'membership' && line.kind !== 'session_pass')]

/**
 * Figma "BagDrawer" (05 Modules > Bag, 1175:15590; over a page 1399:32506, on a phone 1399:32689): a Dark panel over
 * Wayne's Overlay, 12px in from the window's top, right and foot, 519px wide from 768px and the window's width less
 * 12px each side on a phone, 4px corners. 20px above, 16px each side, 24px below: "Bag (7)" (Label 12: the bag's count,
 * as the header's), the lines (BagItem, 24px apart), and the footer: the Worker's totals (12px apart) and Checkout
 * (Button Type=primary, Big=No, the whole width) 16px under them. Close at the top right (Figma's MenuButton, 12px in).
 * The lines scroll between the title and the footer, which stays at the foot (as "Items need attention" draws it).
 * Its states: State=member and non member (the Worker's rows say which), with membership, items need attention,
 * empty ("Your bag is empty", no footer).
 *
 * Every figure is the Worker's (lib/shop/bag-quote.ts). While it is asked, Checkout shows the loading ring (WQ109; Figma
 * draws no loading state) and the last figures stay; if it can't be asked, the last figures stay and a line says so
 * above Checkout, which waits (not drawn: listed in the W87 report). Checkout can't be pressed with an empty bag or
 * every line left out.
 *
 * It slides in from the right with its shade, as the Product Info Panel does (WQ49: "as the Bag is prototyped"), over
 * the long duration with the smooth curve, both ways and on every screen (W88, WQ126: Figma's prototype, Homepage to
 * Bag and back, runs its Slow spring for 667 ms; the nearest of the two durations is 640); with reduced motion on it is
 * just there or not. A popup by the build standards (components/ui/usePopup.ts): focus moves in, to Close; the page
 * behind is inert and does not scroll; Esc, Close and the shade close it; focus goes back to what opened it. It has no
 * address (docs/url-map.md). W88 (WQ124): an add opens it on the line added; (WQ125) a line's link closes it as the
 * page changes, and it goes on closing over the page transition (`frame-fixed-bag`).
 */
export function BagDrawer({ open, onClose, items, quote, reductions = {}, onCount, onRemove, onEditAddOns, onAnotherTime, onCheckout, shownLine = null, shadeAtOnce = false }: BagDrawerProps) {
  const drawer = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  usePopup({ open, onClose, popup: drawer, firstFocus: close })

  // The line just added is brought into view where the lines scroll (the newest is the last), without moving focus.
  // Only the lines' own box is scrolled: never the page beneath, which stays where it was.
  useEffect(() => {
    const list = drawer.current?.querySelector<HTMLElement>('[data-bag="lines"]')
    const line = shownLine ? list?.querySelector<HTMLElement>(`[data-line-id="${CSS.escape(shownLine)}"]`) : null
    if (!open || !list || !line) return
    const top = line.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
    const bottom = top + line.offsetHeight
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
    else if (top < list.scrollTop) list.scrollTop = top
  }, [open, shownLine])

  const count = bagCount(items)
  const lines = inDrawnOrder(bagLines(items, quote.quote).map((line) => withReduction(line, reductions[line.lineId])))
  const pictures = new Map(items.map((item) => [item.lineId, item.show.picture]))
  const totals = quote.quote && items.length > 0 ? bagTotals(quote.quote) : null
  const loading = quote.status === 'loading'
  const failed = quote.status === 'failed'

  return (
    <>
      <Overlay open={open} onClick={onClose} opening="duration-long" still={shadeAtOnce} />
      <div
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bag-title"
        data-theme="dark"
        data-bag="drawer"
        data-frame-popup=""
        data-lenis-prevent=""
        className={`frame-fixed-bag fixed inset-12 z-30 flex flex-col gap-24 overflow-clip rounded-s bg-surface-primary px-16 pt-20 pb-24 duration-long ease-smooth md:left-auto md:w-[519px] ${open ? 'visible translate-x-0 transition-[translate]' : 'invisible translate-x-[calc(100%_+_var(--spacing-12))] transition-[translate,visibility]'}`}
      >
        <h2 id="bag-title" className="shrink-0 text-label-12 text-text-primary">
          Bag ({count})
        </h2>

        {items.length === 0 ? (
          <p className="text-copy-12 text-text-primary">{BAG_EMPTY}</p>
        ) : (
          <>
            {/* What scrolls; it reaches 8px past its column each side so a focus ring at its edge is whole. */}
            <div data-bag="lines" className="-mx-8 min-h-0 flex-1 overflow-y-auto px-8 py-8 -my-8">
              <ul aria-label="Items in your bag" aria-busy={loading} className="flex flex-col gap-24">
                {lines.map((line) => (
                  <BagItem
                    key={line.lineId}
                    line={line}
                    picture={pictures.get(line.lineId) ?? null}
                    onCount={(to) => onCount(line.lineId, to)}
                    onRemove={() => onRemove(line.lineId)}
                    onFollow={onClose}
                    {...(line.kind === 'booking' ? { onEditAddOns: () => onEditAddOns(line.lineId), onAnotherTime: () => onAnotherTime(line.lineId) } : {})}
                  />
                ))}
              </ul>
            </div>

            <div data-bag="footer" className="flex shrink-0 flex-col gap-16">
              {totals ? (
                <div data-bag="totals" className="flex flex-col gap-12">
                  {totals.rows.map((row) => (
                    <p key={row.key} className="flex items-start justify-between gap-12">
                      <span className="text-copy-12 text-text-primary">{row.label}</span>
                      <span className="text-label-12 text-text-primary">{row.value}</span>
                    </p>
                  ))}
                  {totals.freeOver ? <p className="text-copy-12 text-text-muted-primary">{totals.freeOver}</p> : null}
                  <p className="flex items-start justify-between gap-12">
                    <span className="text-label-12 text-text-primary">{totals.total.label}</span>
                    <span className="text-label-12 text-text-primary">{totals.total.value}</span>
                  </p>
                </div>
              ) : null}
              {failed && !loading ? (
                <p role="alert" className="text-copy-12 text-text-primary">
                  {BAG_NOT_QUOTED}
                </p>
              ) : null}
              <Button loading={loading} ring disabled={!loading && (failed || !canCheckOut(items, quote.quote))} onClick={onCheckout} className="w-full">
                Checkout
              </Button>
              <BusyNote busy={loading} words="Updating your bag" />
            </div>
          </>
        )}

        <button ref={close} type="button" onClick={onClose} className={`absolute top-12 right-12 ${FRAME_BUTTON}`}>
          <Icon name="close" />
          <FrameButtonLabel>Close</FrameButtonLabel>
        </button>
      </div>
    </>
  )
}
