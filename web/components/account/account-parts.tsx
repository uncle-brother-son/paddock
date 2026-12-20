'use client'

import { Component, Fragment, useRef, type ReactNode, type RefObject } from 'react'

import { SecondaryButton, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote, Spinner, SpinnerOver } from '@/components/ui/Spinner'
import { TextLink, type TextLinkRoom } from '@/components/ui/TextLink'
import { useWordsOnceThere } from '@/components/ui/useWordsOnceThere'
import type { NoteView } from '@/lib/account/cancel'
import { ACCOUNT_BOOKINGS_COPY as COPY } from '@/lib/account/words'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { saveCalendarFile } from '@/lib/confirmation/calendar'

// W92a: the parts the account's Bookings and Events pages share.

/**
 * W92fg2 (WQ218): the note's words, the note's own text as before, a part with an address a link in running text (Link
 * 12 in the note's Copy 12: "contact us"), with its keyboard ring 1px out as RichText's links have (WQ189). W92y
 * (WQ218): the link reads as running text, single spaces either side ("Please contact us if"): room is added only where
 * a letter touches it (2px either side; a full stop or comma sits straight after it, inside the ring: W134), never beside a space, which
 * already keeps the ring off the letters. W92j2: moved here unchanged from AccountBookingDetail.tsx, for Personal info's
 * note on a stuck email change too (AccountDetails.tsx).
 */
export function NoteWords({ note }: { note: NoteView }) {
  return note.map((part, index) =>
    part.href ? (
      <TextLink key={`${index}:${part.words}`} href={part.href} size={12} room={noteLinkRoom(note[index - 1]?.words, note[index + 1]?.words)}>
        {part.words}
      </TextLink>
    ) : (
      <Fragment key={`${index}:${part.words}`}>{part.words}</Fragment>
    )
  )
}

/** The room beside a note's link, from the words before and after it (none at the start or end, or beside a space). */
function noteLinkRoom(before = '', after = ''): TextLinkRoom {
  const letterBefore = /\S$/.test(before)
  const letterAfter = /^\S/.test(after)
  return { before: letterBefore ? 2 : 0, after: !letterAfter ? 0 : /^[.,]/.test(after) ? 'stop' : 2 }
}

/**
 * Button Type=secondary, Big=No, with its hover (as SMALL_SECONDARY_LINK; these are never disabled), which keeps to
 * what holds it. Not drawn: Figma's phone is 390 wide, where every button fits; on a narrower phone (the site works from
 * 320 with no sideways scroll, docs/build-standards.md) a card's text column can be narrower than "View event booking"
 * (201) or "Add to calendar" (181), and there the button keeps to the column and its words wrap, centred. At Figma's
 * widths nothing wraps and the button is as drawn.
 */
const KEPT_IN = `${SMALL_SECONDARY_LINK} max-w-full`

/** Label 12 as ButtonLabel draws it, but free to wrap when the button is held narrower than its words. */
function KeptInLabel({ children }: { children: ReactNode }) {
  return <span className="text-center text-label-12">{children}</span>
}

/**
 * W92z2 (the W92z audit's N-screens 6): a press's words as written are its name for a screen reader. Label 12 is drawn
 * in capitals by the stylesheet, and a screen reader given only those reads "CANCEL BOOKING" as capitals (some spell a
 * short word out letter by letter).
 */
const namedAsWritten = (children: ReactNode): { 'aria-label'?: string } => (typeof children === 'string' ? { 'aria-label': children } : {})

/**
 * A button drawn as a link: "View booking", "View Order", "Book a session", "New Booking". W92b: `onPress`, something
 * done as it is pressed before the link is followed (Download receipt marks the tab: lib/account/receipt.ts).
 */
export function SecondaryLink({ href, onPress, children }: { href: string; onPress?: () => void; children: ReactNode }) {
  return (
    <SiteLink href={href} className={KEPT_IN} {...namedAsWritten(children)} {...(onPress ? { onClick: onPress } : {})}>
      <KeptInLabel>{children}</KeptInLabel>
    </SiteLink>
  )
}

/** Add to calendar: the booking's .ics file, made in the browser (the confirmation's; lib/confirmation/calendar.ts). */
export function AddToCalendar({ facts }: { facts: CalendarFacts }) {
  return <PagePress onPress={() => saveCalendarFile(facts)}>{COPY.addToCalendar}</PagePress>
}

/** W92f: a press among a card's buttons, drawn as they are (Cancel Booking, which opens its popup). */
export function PagePress({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <button type="button" className={KEPT_IN} onClick={onPress} {...namedAsWritten(children)}>
      <KeptInLabel>{children}</KeptInLabel>
    </button>
  )
}

/**
 * W92e: a press drawn as a link, in Link 12 ("Resend waiver email", "Resend gift card"): Text/Muted Primary, underlined,
 * Text/Primary under a mouse, its press reaching 8px round it (as the checkout's LinkButton). While its press is on its
 * way (WQ109), the loading ring over its words, which keep their place, and `busyWords` for a screen reader; a press
 * then does nothing. W92e2: `unavailable` while another of the page's presses is on its way: no ring, but it can't be
 * pressed (a screen reader hears it as unavailable) and a mouse changes nothing, until that one is done. W92i (the
 * W92h report's noticed 10): a press that is never on its way (it opens a popup: Replace card, Add card) gives neither
 * `busy` nor `busyWords`. W92o: `plain`, in Copy 12 with no line under it, as Close your account draws its Resend code
 * (1086:13970).
 */
export function PressLink({
  onPress,
  busy = false,
  unavailable = false,
  busyWords = '',
  plain = false,
  children,
}: {
  onPress: () => void
  busy?: boolean
  unavailable?: boolean
  busyWords?: string
  plain?: boolean
  children: ReactNode
}) {
  const still = busy || unavailable
  return (
    <>
      <button
        type="button"
        onClick={still ? undefined : onPress}
        {...(busy ? { 'aria-busy': true } : {})}
        {...(still ? { 'aria-disabled': true } : {})}
        className={`relative shrink-0 text-left ${plain ? 'text-copy-12' : 'text-link-12'} text-text-muted-primary transition-colors duration-long ease-smooth after:absolute after:-inset-8 ${still ? 'cursor-default' : 'hover:text-text-primary'}`}
      >
        {busy ? <SpinnerOver inline>{children}</SpinnerOver> : children}
      </button>
      <BusyNote busy={busy} words={busyWords} />
    </>
  )
}

/**
 * Not drawn: the page is being read. The loading ring (WQ109) in Text/Muted Primary, and the words for a screen reader.
 * W92z2 (the W92z audit's N-screens 5): the words are put into their element a moment after it is in the page
 * (useWordsOnceThere), so a screen reader reads them out; they used to come together with it, and were often skipped.
 */
export function Loading({ words }: { words: string }) {
  const said = useWordsOnceThere(words)
  return (
    <div data-account-read="loading" className="text-text-muted-primary">
      <Spinner />
      <BusyNote busy={said !== ''} words={said} />
    </div>
  )
}

/**
 * A page's heading focused as the page's arrival focuses it (PageTransition): by script only, never in the Tab order,
 * no ring. W92f: also a booking's page once its cancel has gone through (the Cancel button that opened the popup goes
 * with it).
 */
export function focusHeading(heading: HTMLElement): void {
  if (!heading.hasAttribute('tabindex')) {
    heading.tabIndex = -1
    heading.style.outline = 'none'
  }
  heading.focus({ preventScroll: true })
}

/**
 * W92i2 (the batch 3 review's S3): whether the press that opened a popup has gone from the page (`press`: what had the
 * focus as it was pressed). A popup the page keeps open while the page behind it is read again (the card popup) can
 * close with that press gone: the read failed, so nothing of the page is drawn, or what it drew again is not the button
 * that was pressed. The popup's own rules give the focus back to what opened it (usePopup), which then does nothing, so
 * the page gives the focus to a heading of its own rather than losing it. Never for the page itself (a browser that
 * doesn't focus a pressed button leaves the focus there): it is always there to go back to.
 */
export function pressHasGone(press: Element | null): boolean {
  return press instanceof HTMLElement && !press.isConnected
}

/**
 * W92e4 (the W92e3 report's noticed 5): the focus kept on a page's heading when the page shows another heading once it is
 * read (a booking's card, an order's PageIntro, Personal info's form) in place of the one it had while it was read. A
 * page arrives with its heading focused (PageTransition's arrival, for a screen reader), most often while it is still
 * being read; the heading that comes then takes the focus as the arrival gives it (by script only, never in the Tab
 * order, no ring). Only when the heading that went had it: focus the customer has moved on is never pulled back. `page`:
 * the page's own element, whose first heading is the one kept.
 *
 * A class for getSnapshotBeforeUpdate, the one moment React gives before it changes the document (as PageStage,
 * components/frame/PageTransition.tsx): the heading going is still there, and whether it has the focus can be asked.
 */
export class HeadingKeepsFocus extends Component<{ page: RefObject<HTMLElement | null> }, object, boolean> {
  private heading(): HTMLElement | null {
    return this.props.page.current?.querySelector('h1') ?? null
  }

  override getSnapshotBeforeUpdate(): boolean {
    const heading = this.heading()
    return heading !== null && heading === document.activeElement
  }

  override componentDidUpdate(_props: unknown, _state: unknown, hadFocus?: boolean): void {
    const heading = this.heading()
    if (!hadFocus || !heading || heading === document.activeElement) return
    focusHeading(heading)
  }

  override render(): null {
    return null
  }
}

/**
 * Not drawn: the page couldn't be read. Its words, and Try again. W92e4 follow-up (the W92e4 report's noticed 2): Try
 * again goes as the page reads again, taking the button with it, so it first gives the focus to the page's heading (the
 * first in AccountShell's page, the one the page's arrival focuses), as the arrival does; else the focus would be lost
 * to the document's body. A page that shows another heading once read then gives that one the focus (HeadingKeepsFocus).
 * W92z2 (the W92z audit's M-a11y 1): the words are an alert, which a screen reader reads out as it comes into the page.
 * They were a status, which is often skipped when it is made together with its words, as this one always is.
 */
export function Fault({ onRetry }: { onRetry: () => void }) {
  const fault = useRef<HTMLDivElement>(null)
  const retry = () => {
    const heading = fault.current?.closest('[data-account="page"]')?.querySelector('h1')
    if (heading) focusHeading(heading)
    onRetry()
  }
  return (
    <div ref={fault} data-account-read="fault" className="flex flex-col items-start gap-16">
      <p role="alert" className="text-copy-14 text-text-primary">
        {COPY.fault}
      </p>
      <SecondaryButton onClick={retry}>{COPY.tryAgain}</SecondaryButton>
    </div>
  )
}
