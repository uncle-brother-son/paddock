'use client'

import { useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { SUMMARY_CARD, SummaryRow } from '@/components/components/booking/BookingSummary'
import { SummarySession } from '@/components/components/booking/SummarySession'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { useAccount } from '@/components/frame/useAccount'
import { AddOnCards } from '@/components/modules/booking/AddOnCards'
import { FREE_ONE, FREE_TWO, PANEL_BELOW, PANEL_INSET, SEVEN_COLUMNS, STEP_ROW } from '@/components/modules/booking/columns'
import { Button } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { BusyNote } from '@/components/ui/Spinner'
import { usePopup } from '@/components/ui/usePopup'
import type { BookingAddOnChoice, BookingAddOnsQuote } from '@/contracts/booking-changes'
import { addOnLines, chosenAddOns, MOST_OF_ONE_ADD_ON, type AddOnsView } from '@/lib/account/booking-changes'
import { someMoney } from '@/lib/account/bookings'
import { CHANGE_QUOTE_PAUSE_MS, NOTHING_CHOSEN } from '@/lib/account/change-pay'
import { ACCOUNT_BOOKING_CHANGE_COPY as WORDS } from '@/lib/account/words'
import type { AccountWrites } from '@/lib/account/writes'
import type { BookAddOn } from '@/lib/book/book'
import { pounds } from '@/lib/shop/money'

type ChoiceProps = {
  view: AddOnsView
  /** The add-ons on sale, with their pictures (lib/book/read.ts): what the booking panel sells. */
  addOns: readonly BookAddOn[]
  /** How many of each are chosen, by Sanity id: held above the panel, so Back from paying finds them as they were. */
  quantities: Readonly<Record<string, number>>
  onQuantities: (quantities: Readonly<Record<string, number>>) => void
  writes: AccountWrites
  token: () => Promise<string | null>
  onContinue: () => void
  onClose: () => void
  /** The booking may not be as the page shows it (the Worker refused): the page reads it again. */
  onStale: () => void
}

/**
 * What the panel holds while it is open: the cards, and what the choice comes to. The Worker says what that is, at this
 * customer's own prices (a member's, a sale's, an add-on credit), each time the choice changes: at once when an add-on
 * is added, and once the stepper has stopped. Meanwhile the last figures stay, with the button showing the loading ring;
 * it can only be pressed on figures for the choice as it stands. A refusal is in the Worker's words, under the button.
 */
function AddOnsChoice({ view, addOns, quantities, onQuantities, writes, token, onContinue, onClose, onStale }: ChoiceProps) {
  const account = useAccount()
  const [quote, setQuote] = useState<BookingAddOnsQuote | null>(null)
  // Come back to from paying, it opens with a choice already made, and asks for it.
  const [asking, setAsking] = useState(() => chosenAddOns(addOns, quantities).length > 0)
  const [problem, setProblem] = useState<{ words: string; again: boolean } | null>(null)
  /** Only the newest ask's answer is gone by (and none once the panel has gone). */
  const asks = useRef(0)
  const pause = useRef<number | undefined>(undefined)

  const ask = async (chosen: readonly BookingAddOnChoice[], mine: number) => {
    const login = await token().catch(() => null)
    const result = login ? await writes.bookingAddOnsQuote(login, view.bookingId, { addOns: [...chosen], pay: NOTHING_CHOSEN }) : ({ kind: 'signed_out' } as const)
    if (asks.current !== mine) return
    setAsking(false)
    if (result.kind === 'done') return setQuote(result.answer)
    if (result.kind === 'signed_out') {
      // The frame asks again who is signed in, as a read does.
      void account.check()
      return onClose()
    }
    if (result.kind === 'refused') {
      setProblem({ words: result.message, again: false })
      return onStale()
    }
    setProblem({ words: WORDS.noPrice, again: true })
  }
  const askFor = (next: Readonly<Record<string, number>>, pauseMs: number) => {
    const chosen = chosenAddOns(addOns, next)
    const mine = (asks.current += 1)
    window.clearTimeout(pause.current)
    setProblem(null)
    setAsking(chosen.length > 0)
    if (chosen.length === 0) return setQuote(null)
    pause.current = window.setTimeout(() => void ask(chosen, mine), pauseMs)
  }
  useEffect(() => {
    const chosen = chosenAddOns(addOns, quantities)
    const mine = (asks.current += 1)
    if (chosen.length > 0) void ask(chosen, mine)
    return () => {
      asks.current += 1
      window.clearTimeout(pause.current)
    }
    // Each opening is made afresh; the changes after it are asked for as they are made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const choose = (addOn: string, quantity: number) => {
    const added = (quantities[addOn] ?? 0) === 0
    const next = { ...quantities, [addOn]: quantity }
    onQuantities(next)
    askFor(next, added ? 0 : CHANGE_QUOTE_PAUSE_MS)
  }

  const lines = quote ? addOnLines(quote) : []
  const total = quote ? quote.pay.toPay : '0.00'
  const nothingToPay = quote !== null && !someMoney(total)

  return (
    // The booking panel's add-ons step (components/modules/booking/BookAddOns.tsx): from 768px one row as tall as the
    // panel, each side scrolling by itself; on a phone one column, the cards first, that scrolls as a whole.
    <div data-add-ons="choice" data-lenis-prevent="" className={`page-grid min-h-0 flex-1 content-start gap-y-32 overflow-y-auto pb-32 ${STEP_ROW}`}>
      <div aria-hidden="true" className={FREE_ONE} />
      <AddOnCards addOns={addOns} quantities={quantities} onQuantity={choose} most={MOST_OF_ONE_ADD_ON} />
      <div aria-hidden="true" className={FREE_TWO} />
      <section data-add-ons="summary" aria-label={WORDS.yourBooking} className={`col-span-6 flex flex-col gap-12 ${SEVEN_COLUMNS}`}>
        <div className={`${SUMMARY_CARD} py-16`}>
          <h2 className="text-label-12 text-text-primary">{WORDS.yourBooking}</h2>
          <SummarySession summary={view.session} />
          <dl className="flex flex-col gap-8">
            {view.people.map((row) => (
              <SummaryRow key={row.key} line={row} />
            ))}
          </dl>
        </div>

        {lines.length > 0 ? (
          <div className={`${SUMMARY_CARD} py-16`}>
            <h2 className="text-label-12 text-text-primary">{WORDS.toAdd}</h2>
            <dl className="flex flex-col gap-8">
              {lines.map((line) => (
                <SummaryRow key={line.key} line={{ label: line.label, value: line.value ?? '' }} />
              ))}
            </dl>
          </div>
        ) : null}

        <div className={`${SUMMARY_CARD} pt-16 pb-12`}>
          {/* The total follows the add-ons chosen: said to a screen reader as it changes. */}
          <dl aria-live="polite">
            <SummaryRow line={{ label: WORDS.totalToPay, value: pounds(total) }} total />
          </dl>
          <Button onClick={() => (problem?.again ? askFor(quantities, 0) : onContinue())} loading={asking} ring disabled={!asking && (problem ? !problem.again : quote === null)} className="w-full">
            {problem?.again ? WORDS.tryAgain : nothingToPay ? WORDS.carryOn : WORDS.continueToPayment}
          </Button>
          <BusyNote busy={asking} words={WORDS.checking} />
          {problem ? (
            <p role="alert" data-add-ons="problem" className="text-copy-12 text-text-error">
              {problem.words}
            </p>
          ) : null}
        </div>

        <p className="px-12 text-copy-12 text-text-muted-primary">{view.note}</p>
      </section>
    </div>
  )
}

/**
 * W92l: Figma's Add add-ons panel over a booking's own page (02 Designs - Stage 1: 1399:34483, its panel 1399:34494,
 * "BookingPanel" Step=add-ons): the booking panel's, with the add-ons on sale as its cards, and "Your booking" with who
 * is on it already, the add-ons to add, the total and Continue to payment, which opens the pay popup
 * (components/account/AddOnsChange.tsx). Drawn at 1440 only; on a phone it is the booking panel's own phone layout.
 *
 * It opens and closes as the booking panel does (components/modules/booking/BookingPanel.tsx: as far inside the
 * window's edges, 12px or from 1280px 24 (PANEL_INSET, W120), up from below over the long duration, its shade with it), but as a layer of its own inside the page, as the
 * account's popups are, so its shade covers the header too. By the build standards (usePopup): focus moves to Close, the
 * page behind is inert and doesn't scroll; Esc, Close and the shade close it; focus goes back to what opened it.
 *
 * The cards show what a visitor pays, as everywhere add-ons are sold; the lines and the total are the customer's own
 * price (the Worker's quote), which a member's or a sale's price, or an add-on credit, can make less.
 */
export function AddOnsPanel({ open, ...choice }: ChoiceProps & { open: boolean }) {
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  usePopup({ open, onClose: choice.onClose, popup: panel, firstFocus: close })

  // Each opening asks afresh, and what it held stays while it slides away (state adjusted as it is drawn, as the booking panel's).
  const [visit, setVisit] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setVisit(visit + 1)
  }

  return (
    <div data-frame-popup="" data-add-ons="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the panel as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      <div data-add-ons="layer" className={`absolute inset-0 z-30 overflow-hidden ${open ? 'pointer-events-auto' : ''}`} onClick={(event) => event.target === event.currentTarget && choice.onClose()}>
        <div
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-label={WORDS.panel}
          data-theme="dark"
          data-add-ons="panel"
          // Shut, it waits just below the window; shown at once on opening, so Close can take the focus, and hidden once it has slid away.
          className={`absolute ${PANEL_INSET} flex flex-col overflow-clip rounded-s bg-surface-primary pt-64 duration-long ease-smooth md:pt-80 ${open ? 'visible translate-y-0 transition-[translate]' : `invisible ${PANEL_BELOW} transition-[translate,visibility]`}`}
        >
          {/* Its words are its name: "Close". Outside what scrolls, so it stays put. W92z2 (the W92z audit's M-a11y 7): the
              first thing in the panel, as it is the first to have the focus: Tab then goes on into the panel (it was the
              last, so Tab left the page), and a screen reader reads it first. Placed by itself, it stands where it stood. */}
          <button ref={close} type="button" onClick={choice.onClose} className={`absolute top-24 right-16 md:top-12 md:right-12 ${FRAME_BUTTON}`}>
            <Icon name="close" />
            <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
          </button>
          {visit > 0 ? <AddOnsChoice key={visit} {...choice} /> : null}
        </div>
      </div>
    </div>
  )
}
