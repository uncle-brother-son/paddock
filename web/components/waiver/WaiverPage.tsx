'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'

import { BeforeYouArrive, FindUs, SaveYourDetails, SectionTitle } from '@/components/checkout/confirmation-parts'
import { useAccount } from '@/components/frame/useAccount'
import { Grid } from '@/components/layout/Grid'
import { useGridColumns } from '@/components/layout/useGridColumns'
import { InlineLinkButton, LinkButton } from '@/components/modules/checkout/parts'
import { WaiverBookingDetails, WaiverSummary } from '@/components/modules/waiver/WaiverSummary'
import { BigButton, ButtonLabel, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { Accordion } from '@/components/ui/navigation/Accordion'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import type { WaiverViewOutput } from '@/contracts/order-view'
import type { CalendarFacts } from '@/lib/calendar/ics'
import { askWaiver, signWaiver, type AskWaiver, type SignWaiver } from '@/lib/confirmation/api'
import { saveCalendarFile } from '@/lib/confirmation/calendar'
import { takeWaiverLink } from '@/lib/confirmation/link'
import { CONFIRMATION_COPY, WAIVER_COPY as COPY } from '@/lib/confirmation/words'
import { signIn } from '@/lib/frame/sign-in'
import type { CardPicture } from '@/lib/shop/cards'
import { accountOffer, confirmWords, logInOffer, pictureEventOf, pictureSessionOf, signVersions, visitDay, waiverBooking, waiverParagraphs, waiversAsked, type ReadEventPicture } from '@/lib/waiver/view'

/**
 * The header lies over the top of the page (fixed, see-through): its own height first, 57px on a phone and 73 from
 * 768px, then Figma's 80px above the page's words (as the checkout leaves it, components/checkout/Checkout.tsx).
 */
export const DESKTOP_TOP = 'pt-[calc(73px_+_var(--spacing-80))]'
export const PHONE_TOP = 'pt-[calc(57px_+_var(--spacing-80))]'

/** The Health & Safety info page as Sanity holds it now, drawn on the server (app/waiver/page.tsx). */
export type WaiverText = {
  /** The page's title ("Health & Safety"): the waiver's name for a screen reader. Figma draws no title over the words. */
  title: string
  /** W90c2 (WQ157): the page's Last updated date ("2026-10-20"), of the same read as the words: the version Sign sends (W89f). */
  version: string
  /**
   * W90c2 (WQ156): its parts as the info page has them (components/info/InfoParts.tsx): the sub-heading, "Last
   * updated", the intro, the sections (all shut, as Figma's Sign frame draws them) and the closing line.
   */
  text: ReactNode
}

export type WaiverPageProps = {
  /** Null: the page couldn't be read from Sanity (or isn't published), so a place asked for it has nothing to sign (W90d4: an event that asks only its own waiver is not asked for it). */
  safety: WaiverText | null
  /** Events settings' terms, drawn on the server: the first part of an event's own waiver. Null with none. */
  eventTerms?: ReactNode
  /**
   * An event's extra waiver, asked for once the read says the event has one (app/waiver/actions.ts: by the event's
   * Sanity id alone, never the link). Null: there is none to read.
   */
  readEventWaiver: (sanityEventId: string) => Promise<{ extraWaiver: string | null }>
  /**
   * W90d3 (WQ180): an event's picture for the booking's card, asked for once the read says which event it is
   * (app/waiver/actions.ts: by the event's Sanity id alone, never the link). Null: the plain box.
   */
  readEventPicture: ReadEventPicture
  /**
   * W90d4 (WQ183): a session's picture for the booking's card, its session type's first Sanity image, asked for once
   * the read says which session type it is (app/waiver/actions.ts: by its Sanity id alone, never the link). Left out
   * (a story's), or none: the plain box.
   */
  readSessionPicture?: ReadEventPicture
  /** The Worker's two waiver routes (lib/confirmation/api.ts), or a story's own answers. */
  ask?: AskWaiver
  sign?: SignWaiver
  /** The link the page was opened with (lib/confirmation/link.ts: read after `#`, taken off the address, kept in the tab), or a story's own. */
  link?: () => string | null
  /** Hands the visitor the booking's .ics file (lib/confirmation/calendar.ts), or a story's own. */
  saveCalendar?: (facts: CalendarFacts) => boolean
  /** The phone's bar open from the start (a story of Open=yes). */
  summaryOpen?: boolean
}

type PageState =
  /** Not read yet. */
  | { status: 'loading' }
  /** No answer the page can read, or the waiver's own words couldn't be read. */
  | { status: 'fault' }
  /** The Worker's answer. `eventWaiver`: the event's extra waiver, when the event has one of its own. */
  | { status: 'read'; view: WaiverViewOutput; eventWaiver: string | null }

/** What every dead link answers (the Worker's own, server/rules/waivers/guest-waiver.ts): also a page opened with no link at all. */
const NO_LONGER_VALID: WaiverViewOutput = { state: 'no_longer_valid', guest: null, bookedBy: null, booking: null, waivers: null }

/**
 * The eyebrow, the title (the page's h1) and the muted line under it, 24px apart (Figma "PageIntro"). `children`: a
 * line more under the note, in the intro's own rhythm (W90d4: the signed page's Log in line, which Figma doesn't draw).
 */
export function PageIntro({ eyebrow, title, note, heading, children }: { eyebrow: string; title: string; /** The muted line; empty, it is not drawn. */ note: string; heading: Ref<HTMLHeadingElement>; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-24">
      <p className="text-label-12 text-text-primary">{eyebrow}</p>
      {/* Focus comes here when the page changes under the guest (signed), so a screen reader starts at the new words. */}
      <h1 ref={heading} tabIndex={-1} className="text-h1 text-text-primary outline-none">
        {title}
      </h1>
      {note ? <p className="text-copy-12 text-text-muted-primary">{note}</p> : null}
      {children}
    </div>
  )
}

/**
 * W90d4 (WQ184), not drawn: "Have an account? Log in to see your bookings.", the line under the thanks for a guest
 * whose email already has an account (the signed page offers them no Save your details, WQ179, and until now no way
 * in at all). In the note's own style, Copy 12 and muted; "Log in" is a press inside the words, drawn as TextLink is
 * (the checkout's InlineLinkButton), that opens the sign-in popup with their email filled in and its code sent, as
 * Save your details' button does for a guest with none (WQ132: lib/frame/sign-in.ts).
 *
 * W90d5 (brief item 5; W90d4 noticed 3): the keyboard's focus ring (2px, 2px out: app/globals.css) is wider than this
 * size's space, so round Log in it touched "account?" and "to". The press stands 2px further from each, so the ring
 * clears them. Only here: the checkout's own presses are as they were.
 */
function LogInLine({ email }: { email: string }) {
  return (
    <p data-waiver-log-in="" className="text-copy-12 text-text-muted-primary">
      {COPY.haveAnAccount}
      <span className="mx-2">
        <InlineLinkButton onClick={() => signIn({ email })}>{COPY.logIn}</InlineLinkButton>
      </span>
      {COPY.toSeeYourBookings}
    </p>
  )
}

/** "Visit The Paddock": the small secondary button, as a link to the home page (Figma draws no destination). */
export function VisitThePaddock() {
  return (
    <SiteLink href="/" className={`${SMALL_SECONDARY_LINK} self-start`}>
      <ButtonLabel>{COPY.visit}</ButtonLabel>
    </SiteLink>
  )
}

/**
 * "Need help?" (Link no longer valid): a card with the club's address as a mail link, underlined in the sentence's own
 * type. W92p: also the reminders page's (components/reminders/StopRemindersPage.tsx), with the intro and Visit The Paddock.
 */
export function NeedHelp() {
  return (
    <section aria-labelledby="waiver-need-help" data-waiver-help="" className="flex flex-col gap-16 rounded-s bg-surface-card p-16">
      <SectionTitle id="waiver-need-help">{COPY.needHelp}</SectionTitle>
      <p className="text-copy-14 text-text-muted-primary">
        {COPY.contactBefore}
        <a href={`mailto:${COPY.helpEmail}`} className="underline transition-colors duration-short ease-smooth hover:text-text-primary">
          {COPY.helpEmail}
        </a>
        {COPY.contactAfter}
      </p>
    </section>
  )
}

/**
 * A guest's waiver page, `/waiver#<link>` (W90c; W89a plan 6.3; Figma 02 Designs - Stage 1: "Guest waiver — Sign"
 * 989:5376 / 1031:10759, "Signed" 989:5803 / 1177:19553, "Link no longer valid" 989:6191 / 1031:11942). One Dark
 * section under the site's own header and footer.
 *
 * The link is what follows `#`, so no server has it: the page reads it once it is drawn, takes it off the address, and
 * sends it only in the body of the Worker's two waiver routes (W89e). What the Worker answers is the page:
 * - `sign`: "Hi Jim, Bob Test has booked you in.", the waiver's text, the tick and Sign waiver, with the booking
 *   beside it (from 768px a card in the right column; on a phone the WaiverSummary bar under the header);
 * - `signed` (by this link, at checkout or by staff; also what Sign answers): "Thanks Jim, you're all set.", Before
 *   you arrive, Find us, Save your details (a guest with an email, while nobody is signed in and, W90d3 WQ179, no
 *   account has that email already: the Worker's read says, `guest.hasAccount`) and Visit The Paddock;
 * - `no_longer_valid` (a booking that has been or was cancelled, a link that fits nothing, no link at all): the one
 *   message, Visit The Paddock and Need help?, with nothing of any booking.
 *
 * The booking's card shows an event's picture where it has one (W90d3, WQ180: its gallery's first, the picture the
 * checkout shows for it), asked of the site's server by the event's Sanity id alone, as its waiver is. W90d4 (WQ183):
 * a session's shows its session type's first Sanity image, asked the same way by the session type's id
 * (`readSessionPicture`); with none in Sanity the box is plain, as Figma draws it.
 *
 * The waiver's text is Sanity's Health & Safety info page (W90c2, WQ156: its own parts, as the info page draws them,
 * every section shut), drawn on the server with its Last updated date (WQ157), which Sign sends as the version the
 * guest read (W89f): the Worker signs nothing for a version that is no longer the page's (`waiver_changed`: its words
 * are shown, the text is read again and the box unticked). An event with a waiver of its own has it under the text
 * (Events settings' terms, then the event's extra waiver, as the Event page draws them), signed with the same tick at
 * the version the read gave. Until the text is there nothing can be signed: a page with no Last updated date is no
 * waiver, and the page shows its fault words (`COPY.fault`) with Try again.
 *
 * W90d4 (WQ178), not drawn: an event can be set not to ask for the Sauna & Cold Plunge Disclaimer (its own switch in
 * Sanity). The Worker's read then holds no Health & Safety waiver (`waivers.healthAndSafety` is null), and the page to
 * sign shows the event's own waiver alone: none of the club's words, the tick naming the event's waiver only, and Sign
 * sending no Health & Safety version (`version: null`; lib/waiver/view.ts: `waiversAsked`, `signVersions`,
 * `confirmWords`). Whether Sanity's Health & Safety page can be read no longer matters to such a place. An event that
 * asks neither has no page: the Worker answers its link as no longer valid.
 *
 * W90d4 (WQ184), not drawn: the signed page of a guest whose email already has an account has one line more under
 * the thanks, "Have an account? Log in to see your bookings.", whose Log in opens the sign-in popup with their email
 * filled in (`logInOffer`: the mirror of Save your details, so a guest with an email is offered one or the other).
 */
export function WaiverPage({ safety, eventTerms = null, readEventWaiver, readEventPicture, readSessionPicture, ask = askWaiver, sign = signWaiver, link: takeLink = takeWaiverLink, saveCalendar = saveCalendarFile, summaryOpen = false }: WaiverPageProps) {
  const router = useRouter()
  const account = useAccount()
  const wide = useGridColumns() >= 24
  const [state, setState] = useState<PageState>({ status: 'loading' })
  /** Counts the times the page is asked for again (Try again, another link in the address, a waiver that changed). */
  const [turn, setTurn] = useState(0)
  /** The link, kept for the page's life: once it is off the address only the tab's storage has it. */
  const held = useRef<string | null>(null)
  const [ticked, setTicked] = useState(false)
  const [tickError, setTickError] = useState<string | null>(null)
  /** What the last Sign came to, when it didn't sign: the Worker's words, or the page's own for no answer. */
  const [signWords, setSignWords] = useState<string | null>(null)
  const [signing, setSigning] = useState(false)
  /** Asked first, so two presses quicker than a redraw can't both go. */
  const onItsWay = useRef(false)
  const [open, setOpen] = useState(summaryOpen)
  const heading = useRef<HTMLHeadingElement>(null)
  /** Whether the page has changed under the guest (a Sign that signed): focus then goes to the new heading. */
  const moved = useRef(false)

  // The page is read once it is drawn, and again when asked (`turn`) or given another link (a second link opened in
  // the same tab changes only what follows `#`, which draws nothing again by itself).
  useEffect(() => {
    let stopped = false
    const read = async () => {
      held.current = takeLink() ?? held.current
      const link = held.current
      // No link at all: nothing to open, as any link that fits nothing.
      if (!link) return { status: 'read', view: NO_LONGER_VALID, eventWaiver: null } satisfies PageState
      const answer = await ask(link)
      if (answer.kind === 'fault') return { status: 'fault' } satisfies PageState
      const event = answer.view.state === 'sign' ? (answer.view.waivers?.event ?? null) : null
      if (!event) return { status: 'read', view: answer.view, eventWaiver: null } satisfies PageState
      // The event has a waiver of its own, to be signed with this one: its words, by the event's Sanity id alone.
      const extra = event.sanityEventId ? await readEventWaiver(event.sanityEventId).catch(() => ({ extraWaiver: null })) : { extraWaiver: null }
      // Words the guest can't be shown can't be signed.
      return extra.extraWaiver ? ({ status: 'read', view: answer.view, eventWaiver: extra.extraWaiver } satisfies PageState) : ({ status: 'fault' } satisfies PageState)
    }
    void read().then((next) => {
      if (!stopped) setState(next)
    })
    const again = () => setTurn((now) => now + 1)
    window.addEventListener('hashchange', again)
    return () => {
      stopped = true
      window.removeEventListener('hashchange', again)
    }
    // The seams are the page's own for its whole life (a story's are made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn])

  const viewState = state.status === 'read' ? state.view.state : null
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    heading.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0 })
  }, [viewState])

  // W90d3 (WQ180): the booking's picture. The read says which event it is; the site's server is then asked for that
  // event's picture, by its Sanity id alone. Kept with the id it was asked by, so another link's booking never shows
  // this one's. No answer, or none, is the plain box: the picture never fails the page.
  const pictureEvent = state.status === 'read' ? pictureEventOf(state.view) : null
  const [pictured, setPictured] = useState<{ event: string; picture: CardPicture | null } | null>(null)
  useEffect(() => {
    if (!pictureEvent) return
    let stopped = false
    readEventPicture(pictureEvent)
      .then((answer) => {
        if (!stopped) setPictured({ event: pictureEvent, picture: answer.picture })
      })
      .catch(() => undefined)
    return () => {
      stopped = true
    }
    // The seam is the page's own for its whole life (a story's is made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pictureEvent])
  // W90d4 (WQ183): a session's is asked the same way, by its session type's Sanity id alone, and kept with that id.
  const pictureSession = state.status === 'read' ? pictureSessionOf(state.view) : null
  const [sessionPictured, setSessionPictured] = useState<{ session: string; picture: CardPicture | null } | null>(null)
  useEffect(() => {
    if (!pictureSession || !readSessionPicture) return
    let stopped = false
    readSessionPicture(pictureSession)
      .then((answer) => {
        if (!stopped) setSessionPictured({ session: pictureSession, picture: answer.picture })
      })
      .catch(() => undefined)
    return () => {
      stopped = true
    }
    // The seam is the page's own for its whole life (a story's is made once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pictureSession])
  const picture =
    pictured && pictured.event === pictureEvent ? pictured.picture : sessionPictured && sessionPictured.session === pictureSession ? sessionPictured.picture : null

  const tryAgain = () => {
    setState({ status: 'loading' })
    // The waiver's own words too, as Sanity holds them now.
    router.refresh()
    setTurn((now) => now + 1)
  }

  if (state.status === 'loading') {
    return (
      <div data-theme="dark" data-waiver="loading" className="flex-1 bg-surface-primary">
        <BusyNote busy words={COPY.loading} />
      </div>
    )
  }

  const view = state.status === 'read' ? state.view : null
  // W90d4 (WQ178): what the page to sign asks, as the Worker's read says it: the club's own waiver (Health & Safety),
  // an event's own, or both. An event whose disclaimer switch is off asks only its own.
  const asked = view ? waiversAsked(view) : { healthAndSafety: false, event: false }
  // To sign, the words of what is asked must be on the page: with the Health & Safety waiver asked and none read from
  // Sanity there is nothing to agree to. It is not asked of an event that asks only its own waiver, whose words the
  // page already holds (an event's that can't be read is a fault before this). A read to sign that asks for nothing
  // has nothing to show either.
  if (!view || (view.state === 'sign' && (asked.healthAndSafety ? !safety : !asked.event))) {
    return (
      <div data-theme="dark" data-waiver="fault" className="flex-1 bg-surface-primary">
        <h1 className="sr-only">{COPY.pageTitle}</h1>
        <Grid className={`items-start pb-120 ${wide ? '' : PHONE_TOP}`}>
          <div className={`col-span-6 flex flex-col items-start gap-16 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
            <p role="alert" className="text-copy-12 text-text-muted-primary">
              {COPY.fault}
            </p>
            <LinkButton onClick={tryAgain}>{COPY.tryAgain}</LinkButton>
          </div>
        </Grid>
      </div>
    )
  }

  if (view.state === 'no_longer_valid' || !view.guest) {
    return (
      <div data-theme="dark" data-waiver="no_longer_valid" className="flex-1 bg-surface-primary">
        <Grid className={`items-start pb-120 ${wide ? '' : PHONE_TOP}`}>
          <div className={`col-span-6 flex flex-col gap-64 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
            <PageIntro eyebrow={COPY.waiver} title={COPY.noLongerValid} note={COPY.noLongerValidBody} heading={heading} />
            <VisitThePaddock />
            {/* On a phone the help comes last, under the button; from 768px it is the right column. */}
            {wide ? null : <NeedHelp />}
          </div>
          {wide ? (
            <div className={`md:col-span-8 md:col-start-15 ${DESKTOP_TOP}`}>
              <NeedHelp />
            </div>
          ) : null}
        </Grid>
      </div>
    )
  }

  const { guest } = view
  const booking = waiverBooking(view, COPY)
  const calendar = booking?.calendar ?? null
  const addToCalendar = calendar ? () => void saveCalendar(calendar) : undefined
  const event = view.waivers?.event ?? null
  const eventWords = state.status === 'read' ? waiverParagraphs(state.eventWaiver) : []

  const onSign = async () => {
    if (onItsWay.current) return
    setSignWords(null)
    if (!ticked) return setTickError(COPY.tickFirst)
    const link = held.current
    // Nothing is signed that wasn't shown: the Health & Safety words are on the page whenever the read asks for them.
    if (!link || (asked.healthAndSafety && !safety)) return
    onItsWay.current = true
    setSigning(true)
    try {
      // The versions of what this page showed, and of nothing it didn't (W90d4, WQ178): the Health & Safety page's as
      // it was drawn, only when the read asks for that waiver (null for an event that asks only its own); the event's
      // as the read gave it.
      const result = await sign({ link, ...signVersions(view, safety ? safety.version : null) })
      if (result.kind === 'answer') {
        moved.current = result.view.state !== 'sign'
        setState({ status: 'read', view: result.view, eventWaiver: state.status === 'read' ? state.eventWaiver : null })
        return
      }
      if (result.kind === 'fault') return setSignWords(COPY.signFault)
      setSignWords(result.message)
      if (result.reason === 'waiver_changed') {
        // The waiver was updated since this page drew it: nothing was signed. Its words are read again (the server
        // reads Sanity afresh), the page is asked again, and the box is unticked: what was agreed to is not what is
        // there now.
        setTicked(false)
        router.refresh()
        setTurn((now) => now + 1)
      }
    } finally {
      onItsWay.current = false
      setSigning(false)
    }
  }

  // W90d3 (WQ179): the email Save your details is offered for; null when there is no account to make.
  const offer = accountOffer(view, account.state.status === 'signed_in')
  // W90d4 (WQ184): the email the Log in line is for: a guest whose email has an account already; null otherwise.
  const logIn = logInOffer(view, account.state.status === 'signed_in')
  const day = visitDay(view)

  return (
    <div data-theme="dark" data-waiver={view.state} className="flex-1 bg-surface-primary">
      {/* On a phone the booking is the bar straight under the header, closed at first. */}
      {!wide && booking ? (
        <div className="pt-[57px]">
          <WaiverSummary booking={booking} picture={picture} open={open} onToggle={() => setOpen((now) => !now)} onAddToCalendar={addToCalendar} />
        </div>
      ) : null}
      <Grid className={`items-start pb-120 ${wide ? '' : booking ? 'pt-32' : PHONE_TOP}`}>
        <div className={`col-span-6 flex flex-col gap-64 md:col-span-11 md:col-start-3 ${wide ? DESKTOP_TOP : ''}`}>
          {view.state === 'sign' ? (
            <>
              <PageIntro eyebrow={COPY.consent} title={view.bookedBy ? COPY.bookedYouIn(guest.firstName, view.bookedBy) : COPY.youAreBookedIn(guest.firstName)} note={COPY.pleaseSign} heading={heading} />
              {/* W90c2: the Health & Safety page's own parts (Figma 1303:43617), 64px under the intro and 64px above the tick.
                  W90d4 (WQ178), not drawn: an event that asks only its own waiver has that waiver's words alone here,
                  with none of the club's (the fault above has seen to it that what is asked is on the page). */}
              <section aria-label={asked.healthAndSafety && safety ? safety.title : COPY.eventWaiver} data-waiver-text="" className="flex flex-col gap-32 text-text-primary">
                {asked.healthAndSafety && safety ? safety.text : null}
                {event ? (
                  <Accordion label={COPY.eventWaiver} defaultOpen>
                    <div data-waiver-event="" className="flex flex-col gap-32">
                      {eventTerms}
                      {eventWords.map((paragraph, index) => (
                        <p key={index} className="text-copy-14 whitespace-pre-line">
                          {paragraph}
                        </p>
                      ))}
                    </div>
                  </Accordion>
                ) : null}
              </section>
              <div className="flex flex-col gap-32">
                <Checkbox
                  wrapped
                  checked={ticked}
                  onChange={(now) => {
                    setTicked(now)
                    setTickError(null)
                  }}
                  error={tickError}
                >
                  {confirmWords(view, COPY)}
                </Checkbox>
                {/* What the last press came to, when it signed nothing: read out as it arrives. */}
                <div role="alert" className="empty:hidden">
                  {signWords ? <p className="text-copy-12 text-text-error">{signWords}</p> : null}
                </div>
                <BigButton onClick={() => void onSign()} loading={signing} ring>
                  {COPY.signWaiver}
                </BigButton>
                <BusyNote busy={signing} words={COPY.signing} />
              </div>
            </>
          ) : (
            <>
              <PageIntro
                eyebrow={COPY.signed}
                title={COPY.allSet(guest.firstName)}
                note={[guest.email ? COPY.emailedCopy(guest.email) : null, day ? COPY.seeYouOn(day) : null].filter((part) => part !== null).join(' ')}
                heading={heading}
              >
                {/* W90d4 (WQ184): a guest whose email already has an account: the way in, where one with none is offered Save your details below. */}
                {logIn ? <LogInLine email={logIn} /> : null}
              </PageIntro>
              <div className="flex flex-col gap-32">
                <BeforeYouArrive points={view.booking?.kind === 'event' ? CONFIRMATION_COPY.eventPoints : CONFIRMATION_COPY.sessionPoints} />
                <FindUs />
              </div>
              {/* A guest with no account only: someone signed in has theirs already, and so (WQ179) has a guest whose email the Worker says has one. */}
              {offer ? <SaveYourDetails email={offer} body={COPY.saveYourDetailsBody(offer)} /> : null}
              <VisitThePaddock />
            </>
          )}
        </div>
        {wide && booking ? (
          <section aria-labelledby="waiver-your-booking" className={`flex flex-col gap-16 md:col-span-8 md:col-start-15 ${DESKTOP_TOP}`}>
            <SectionTitle id="waiver-your-booking">{COPY.yourBooking}</SectionTitle>
            <div data-waiver-card="" className="rounded-s bg-surface-card p-16">
              <WaiverBookingDetails booking={booking} picture={picture} onAddToCalendar={addToCalendar} />
            </div>
          </section>
        ) : null}
      </Grid>
    </div>
  )
}
