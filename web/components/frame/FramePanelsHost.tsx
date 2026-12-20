'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { useStore } from 'zustand'

import { useTrackOnce } from '@/components/analytics/useTracked'
import { BookingPanel, type BookEdit } from '@/components/modules/booking/BookingPanel'
import { ACCOUNT_ADDRESS } from '@/lib/account/sections'
import { pressedFrom } from '@/lib/analytics/cta'
import { track } from '@/lib/analytics/ga'
import type { BookAddOn, BookView, SessionPictures } from '@/lib/book/book'
import { londonDay } from '@/lib/dates'
import { onLeavingPanels } from '@/lib/frame/leave-panels'
import { signIn } from '@/lib/frame/sign-in'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { BOOK_ADDRESS, BOOK_VIEW_PARAM, bookViewFrom } from '@/lib/sanity/links'
import { BAG_STORAGE_KEY, bagCount, bagStore, bookingDaysInBag } from '@/lib/shop/bag'

import { BagPanel } from './BagPanel'
import { useAccount } from './useAccount'
import { FramePanelsContext, type FramePanel, type FramePanels } from './useFramePanels'

/**
 * The mark on the history step that opening the booking panel adds (WQ64). The step has the address of the page the
 * visitor is on: only this mark tells it from the step before.
 */
export const BOOK_STEP = 'paddockBookingPanel'

/** W132 (WQ481): on that step, the view the panel was opened on, so that Forward opens it there again. */
export const BOOK_STEP_VIEW = 'paddockBookingView'

const isBookStep = (state: unknown): boolean => typeof state === 'object' && state !== null && (state as Record<string, unknown>)[BOOK_STEP] === true

// The history step the visitor is on says whether the panel is open. Back and Forward tell of a change themselves
// (`popstate`); adding the step does not, so whoever adds it tells these.
const watching = new Set<() => void>()
const watchStep = (changed: () => void): (() => void) => {
  watching.add(changed)
  window.addEventListener('popstate', changed)
  return () => {
    watching.delete(changed)
    window.removeEventListener('popstate', changed)
  }
}
const onBookStep = (): boolean => isBookStep(window.history.state)
/** While the page is drawn on the server there is no history: the panel is shut unless the address is /book. */
const noStep = (): boolean => false
/** The view the step the visitor is on opens the panel on. */
const bookStepView = (): BookView => (onBookStep() ? bookViewFrom((window.history.state as Record<string, unknown>)[BOOK_STEP_VIEW]) : 'public')
const noStepView = (): BookView => 'public'

/** W90d2: the booking panel's own seams, for a story of the frame (its three reads, Book now's token, quote and press, the day): the site's routes and clock when left out. */
type BookSeams = Pick<ComponentProps<typeof BookingPanel>, 'reads' | 'bookNow' | 'today'>

/**
 * The frame's panels (W77): gives everything inside the frame `useFramePanels()`, and draws the booking panel over the
 * page. W85: Account, while no one is signed in, opens the sign-in popup (components/frame/SignInHost.tsx, round this),
 * going on to /account once signed in. W87: Bag opens the bag (BagPanel) over the page, and its count is the header's.
 * W88 (WQ124, replacing WQ111): anything added to the bag, from any page, opens the bag showing that line; a session
 * added from the booking panel opens it once the panel has gone (the AddedToBagToast is no longer shown).
 *
 * The booking panel opens over the page the visitor is on, and closing it leaves them there (WQ64):
 * - opening it (every link to /book asks, in SiteLink) adds a history step for the same address and opens the panel.
 *   Back takes that step away, which closes the panel and leaves the page; Forward opens it again. Close, Esc and
 *   the shade go back that one step themselves, so the history is as it was before the panel opened;
 * - /book itself (a link from an email, a new tab) is the home page with the panel open, because that is its
 *   address: closing it there changes the address to / where the page stands, with no navigation, so the home page
 *   is not drawn again (components/frame/PageTransition.tsx counts /book as the home page's own address).
 * W132 (WQ481): it opens on the Public view unless the link asked for Private (/book?view=private): the step keeps the
 * view of the link it was opened by, and at /book the address says it.
 *
 * W87: the bag has no address (docs/url-map.md). From the bag a session's "Edit add-ons" and "Choose another time"
 * open the booking panel over it for that line, and what the panel saves goes back to the same line. W88: the bag
 * from the booking panel (a session added, or "View your bag") opens only once the panel has slid away, and the shade
 * stays all the while: the panel's own is kept up until then, and the bag's takes its place at once, with no fade
 * (`handOver`), so nothing overlaps and the page beneath is never seen between the two.
 *
 * W90d4 (WQ183): `bookPictures` are the session types' pictures, read with the frame (lib/book/read.ts): the panel
 * keeps a session's with the line it adds to the bag. Left out (a story of the frame), a session's line has none.
 */
export function FramePanelsHost({ bookAddOns, bookPictures, book, children }: { bookAddOns: readonly BookAddOn[]; bookPictures?: SessionPictures; book?: BookSeams; children: ReactNode }) {
  const atBook = usePathname() === BOOK_ADDRESS
  const stepOpen = useSyncExternalStore(watchStep, onBookStep, noStep)
  const bookOpen = stepOpen || atBook
  const stepView = useSyncExternalStore(watchStep, bookStepView, noStepView)
  const addressView = bookViewFrom(useSearchParams().get(BOOK_VIEW_PARAM))
  const bookView = stepOpen ? stepView : addressView

  // W85: Account, signed out, is the sign-in popup over the page, going on to /account once signed in. Signed in, or
  // not known yet (the account's pages then ask for themselves), the link to /account is followed.
  const accountStatus = useAccount().state.status
  const signInFirst = accountStatus === 'signed_out' || accountStatus === 'needs_details'

  // W87: the bag, kept in this browser. It is read from storage once the page is drawn, so the server's page and the
  // first drawing agree (an empty bag), and the header's count follows.
  useEffect(() => {
    void bagStore.persist.rehydrate()
  }, [])
  // W90c (W90b2 needs-decision 2): the bag is the browser's, not the tab's. When another tab changes it (something
  // added or taken out, a paid order's lines gone), this tab reads it again, so the header's count and the drawer show
  // the bag as it is, and this tab's next change is made to that bag, not to the one it read when it opened.
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      // No key: the whole storage was cleared.
      if (event.key !== null && event.key !== BAG_STORAGE_KEY) return
      void bagStore.persist.rehydrate()
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  const items = useStore(bagStore, (state) => state.items)
  const [bagOpen, setBagOpen] = useState(false)
  // W88 (WQ124): the line the bag opens on, after an add.
  const [shownLine, setShownLine] = useState<string | null>(null)
  // W88: the booking panel handing the page to the bag. `waiting`: the panel is sliding away, its shade kept up;
  // `done`: the bag has opened with its shade there at once, and the panel's has gone at once.
  const [handOver, setHandOver] = useState<'waiting' | 'done' | null>(null)
  // A booking line the booking panel is opened for from the bag ("Edit add-ons", "Choose another time").
  const [editing, setEditing] = useState<{ lineId: string; start: 'add-ons' | 'sessions' } | null>(null)
  // Whether the bag opens once the booking panel has gone (its history step is taken back first).
  const [after, setAfter] = useState<'bag' | null>(null)
  const [bookWasOpen, setBookWasOpen] = useState(bookOpen)
  // W106: which opening of the booking panel this is, and what it was opened from, each told of once.
  const [bookOpening, setBookOpening] = useState(0)
  useTrackOnce(bookOpen ? `opening ${bookOpening}` : null, (to) => track('book_open', { opened_from: editing ? 'bag' : pressedFrom(), journey: 'session' }, to))
  if (bookOpen !== bookWasOpen) {
    setBookWasOpen(bookOpen)
    if (bookOpen) setBookOpening(bookOpening + 1)
    if (!bookOpen) {
      setEditing(null)
      if (after === 'bag') setHandOver('waiting')
      setAfter(null)
    } else setHandOver(null)
  }

  // W88 (WQ124): an add anywhere opens the bag on the line it went to. From the booking panel, the panel says so
  // itself (onAdded) and the bag waits for it to go.
  const added = useStore(bagStore, (state) => state.added)
  const [addedSeen, setAddedSeen] = useState(added)
  if (added !== addedSeen) {
    setAddedSeen(added)
    if (added) {
      setShownLine(added.lineId)
      if (!bookOpen) setBagOpen(true)
    }
  }

  const openBook = useCallback(
    (view: BookView = 'public') => {
      if (bookOpen) return
      // No address given: the step is this page's own, and Next's router has nothing to follow.
      window.history.pushState({ [BOOK_STEP]: true, [BOOK_STEP_VIEW]: view }, '')
      for (const changed of watching) changed()
    },
    [bookOpen],
  )

  const open = useCallback(
    (panel: FramePanel, view?: BookView): boolean => {
      if (panel === 'account') return signInFirst && signIn({ next: ACCOUNT_ADDRESS })
      if (panel === 'bag') {
        setBagOpen(true)
        return true
      }
      openBook(view)
      return true
    },
    [openBook, signInFirst],
  )

  const closeBook = useCallback(() => {
    // The step opening added: going back from it closes the panel.
    if (onBookStep()) window.history.back()
    // At /book the address is what holds it open: it becomes the home page's, where the visitor already is.
    else if (window.location.pathname === BOOK_ADDRESS) window.history.replaceState(null, '', '/')
  }, [])

  // The booking panel's way out to the bag: it closes first, and the bag opens once it has gone.
  const closeBookThen = useCallback(
    (next: 'bag' | null) => {
      setAfter(next)
      closeBook()
    },
    [closeBook],
  )

  // W90a2 (WQ149): Book now's way out to another page (the checkout, or the confirmation of the order it placed): the
  // panel shuts and the page goes there with the page transition, so Back from it is the page the panel was opened over.
  //
  // W90d2 (the W90d test run, test 7): never by going back the panel's history step first. Next restores a history
  // step as soon as the browser reports it, and gives it priority: a page asked for just before is thrown away
  // (next/dist/client/components/app-router-instance.js, `dispatchAction`). The frame hears of the step before Next
  // does, so the page it then asked for was always the one thrown away: the panel shut and the visitor was left where
  // they were, with their order placed. So:
  //  - opened over a page (its own history step): the step stays where it is and loses its mark, which shuts the
  //    panel, and the new page takes that step's place (`router.replace`). The history is the page, then the new page,
  //    as going back and on again would have left it;
  //  - at /book (no step: the address holds the panel open): the address becomes / where the page stands, which is no
  //    history step, and once the panel has shut the page goes on (`router.push`).
  const router = useRouter()
  const leavingTo = useRef<string | null>(null)
  useEffect(() => {
    const to = leavingTo.current
    if (bookOpen || !to) return
    leavingTo.current = null
    if (window.location.pathname !== to) router.push(to, { transitionTypes: PAGE_TRANSITION_TYPES })
  }, [bookOpen, router])
  const leaveBookFor = useCallback(
    (address: string) => {
      // The page it leads to is the one the panel is over: shutting the panel is all.
      if (window.location.pathname === address) return closeBookThen(null)
      if (!onBookStep()) {
        leavingTo.current = address
        return closeBookThen(null)
      }
      setAfter(null)
      // No address given: the step keeps its place and its address, and Next's router has nothing to follow.
      window.history.replaceState(null, '')
      for (const changed of watching) changed()
      router.replace(address, { transitionTypes: PAGE_TRANSITION_TYPES })
    },
    [closeBookThen, router],
  )

  // W88's closing of the bag, and (W111, item 8) the same when the cookie banner, over it, leads to another page.
  const closeBag = useCallback(() => {
    setBagOpen(false)
    setShownLine(null)
    setHandOver(null)
  }, [])
  useEffect(() => onLeavingPanels(closeBag), [closeBag])

  const editingItem = editing ? items.find((item) => item.lineId === editing.lineId) : undefined
  const bookEdit: BookEdit | null =
    editing && editingItem?.kind === 'booking' && editingItem.show.session
      ? { lineId: editing.lineId, start: editing.start, line: { session: editingItem.session, people: editingItem.people, addOns: editingItem.addOns }, session: editingItem.show.session }
      : null
  const daysInBag = bookingDaysInBag(items, londonDay, bookEdit?.lineId ?? null)

  const count = bagCount(items)
  const panels = useMemo<FramePanels>(() => ({ bagCount: count, open }), [count, open])

  return (
    <FramePanelsContext value={panels}>
      {children}
      <BagPanel
        open={bagOpen}
        onClose={closeBag}
        shownLine={shownLine}
        shadeAtOnce={handOver === 'done'}
        onEditBooking={(lineId, start) => {
          setEditing({ lineId, start })
          openBook()
        }}
      />
      <BookingPanel
        open={bookOpen}
        onClose={closeBook}
        addOns={bookAddOns}
        {...(bookPictures ? { sessionPictures: bookPictures } : {})}
        startView={bookView}
        editing={bookEdit}
        daysInBag={daysInBag}
        // WQ124: a session added to the bag opens the bag once the panel has gone; saved back from the bag, the bag is there beneath.
        onAdded={() => closeBookThen(bagOpen ? null : 'bag')}
        onSaved={() => closeBookThen(null)}
        onViewBag={() => closeBookThen(bagOpen ? null : 'bag')}
        // W90a2 (WQ149): Book now goes on to the checkout, or to the confirmation of the order it placed.
        onLeave={(address) => {
          setBagOpen(false)
          leaveBookFor(address)
        }}
        shadeHeld={handOver === 'waiting'}
        shadeAtOnce={handOver === 'done'}
        onGone={() => {
          if (handOver !== 'waiting') return
          setHandOver('done')
          setBagOpen(true)
        }}
        {...book}
      />
    </FramePanelsContext>
  )
}
