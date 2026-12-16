'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useStore } from 'zustand'

import { useTrackOnce } from '@/components/analytics/useTracked'
import { track } from '@/lib/analytics/ga'
import { bagItems, lineItems, withValue } from '@/lib/analytics/items'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'

import { BagDrawer, type BagQuoteState, type KeptReduction } from '@/components/modules/bag/BagDrawer'
import { bagStore, CHECKOUT_PAGE, quoteInput, removeFromBag, setCount } from '@/lib/shop/bag'
import { askBagQuote, reducedProducts, type AskBagQuote, type BagQuote } from '@/lib/shop/bag-quote'
import { signedInLogin } from '@/lib/sign-in/supabase'

import { useAccount } from './useAccount'

/** Where the bag's booking line goes back to the booking panel: its add-ons step, or its day's sessions. */
export type EditBooking = (lineId: string, start: 'add-ons' | 'sessions') => void

type BagPanelProps = {
  open: boolean
  onClose: () => void
  onEditBooking: EditBooking
  /** How the bag asks the Worker: W86e's routes unless a story gives its own. */
  ask?: AskBagQuote
  /** The signed-in login's token: Supabase's unless a story gives its own. */
  token?: () => Promise<string | null>
  /** W88 (WQ124): the line just added, which the bag opens showing. */
  shownLine?: string | null
  /** W88: its shade is there at once, taking the booking panel's place. */
  shadeAtOnce?: boolean
}

const loginToken = async (): Promise<string | null> => (await signedInLogin())?.token ?? null

/** The last answer, and which question it answered (the bag as asked, and whether someone was signed in). */
type Answered = { asked: string; quote: BagQuote | null; failed: boolean }

/**
 * W87: the frame's bag. It draws the BagDrawer over the page from the bag kept in this browser (lib/shop/bag.ts), and
 * asks the Worker's bag quote for its figures while it is open: when it opens, after any change to the bag, and when
 * someone signs in or out (the public route signed out, the customer route with the login's token signed in). A
 * product the Worker priced at fewer than the bag held (fewer are left) has the bag's own quantity lowered to match,
 * and keeps the Worker's words and that limit while the bag is open.
 */
export function BagPanel({ open, onClose, onEditBooking, ask = askBagQuote, token = loginToken, shownLine = null, shadeAtOnce = false }: BagPanelProps) {
  const items = useStore(bagStore, (state) => state.items)
  const router = useRouter()
  const signedIn = useAccount().state.status === 'signed_in'
  const asked = `${signedIn ? 'customer' : 'public'}:${JSON.stringify(quoteInput(items))}`

  const [answered, setAnswered] = useState<Answered>({ asked: '', quote: null, failed: false })
  const [reductions, setReductions] = useState<Readonly<Record<string, KeptReduction>>>({})
  // Each opening starts afresh: reductions kept from an earlier look are let go.
  const [wasOpen, setWasOpen] = useState(open)
  const [opening, setOpening] = useState(0)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setReductions({})
      setOpening(opening + 1)
    }
  }

  // `asked` is the bag and the sign-in as one question: each new question is asked, and an old answer is never taken
  // for a newer one (the older request is let go).
  const empty = items.length === 0
  useEffect(() => {
    if (!open || empty) return
    const stop = new AbortController()
    const bag = bagStore.getState().items
    void (async () => {
      const login = signedIn ? await token() : null
      const quote = await ask(quoteInput(bag), login, stop.signal)
      if (stop.signal.aborted) return
      setAnswered((last) => ({ asked, quote: quote ?? last.quote, failed: quote === null }))
      if (!quote) return
      const lowered = reducedProducts(bag, quote)
      if (lowered.length === 0) return
      const words = (lineId: string): string => quote.products.find((answer) => answer.lineId === lineId)?.problem?.message ?? ''
      setReductions((now) => ({ ...now, ...Object.fromEntries(lowered.map((one) => [one.lineId, { message: words(one.lineId), most: one.quantity }])) }))
      for (const one of lowered) setCount(one.lineId, one.quantity)
    })()
    return () => stop.abort()
  }, [open, empty, asked, signedIn, ask, token])

  const state: BagQuoteState = { status: answered.asked !== asked ? 'loading' : answered.failed ? 'failed' : 'ready', quote: answered.quote }

  // W106: the bag seen, once an opening, with the Worker's prices; and a line taken out of it.
  const priced = state.status === 'ready' ? state.quote : null
  useTrackOnce(open && !empty && priced ? `opening ${opening}` : null, (to) => priced !== null && track('view_cart', bagItems(items, priced), to))
  const remove = (lineId: string) => {
    const item = items.find((one) => one.lineId === lineId)
    if (item) track('remove_from_cart', withValue(lineItems(item, answered.quote)))
    removeFromBag(lineId)
  }

  return (
    <BagDrawer
      open={open}
      onClose={onClose}
      items={items}
      quote={state}
      reductions={reductions}
      onCount={setCount}
      onRemove={remove}
      onEditAddOns={(lineId) => onEditBooking(lineId, 'add-ons')}
      onAnotherTime={(lineId) => onEditBooking(lineId, 'sessions')}
      // W90a: the bag closes and the checkout comes in with the page transition (already there: the bag just closes).
      onCheckout={() => {
        onClose()
        if (window.location.pathname !== CHECKOUT_PAGE) router.push(CHECKOUT_PAGE, { transitionTypes: PAGE_TRANSITION_TYPES })
      }}
      shownLine={shownLine}
      shadeAtOnce={shadeAtOnce}
    />
  )
}
