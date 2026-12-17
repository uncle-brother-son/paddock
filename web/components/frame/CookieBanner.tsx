'use client'

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { useStore } from 'zustand'

import { Button, SecondaryButton } from '@/components/ui/buttons/Button'
import { IconButton } from '@/components/ui/buttons/IconButton'
import { ToggleSimple } from '@/components/ui/form-controls/ToggleSimple'
import { SiteLink } from '@/components/ui/SiteLink'
import { EVERYTHING_ALLOWED, hasAdvertising, NOTHING_ALLOWED, type CookieCategories } from '@/lib/consent/choice'
import { afterIntro, askIfNeeded, choose, consentStore, leavePreferences, managePreferences, readChoice } from '@/lib/consent/consent'
import { leavePanels } from '@/lib/frame/leave-panels'
import type { SectionTheme } from '@/lib/modules/section'

/** The Cookie policy's page: the info page Sanity calls Manage Cookies, whose own "Cookie settings" link opens the preferences. */
export const COOKIE_POLICY_ADDRESS = '/info/manage-cookies'

/** Figma draws this panel's buttons 48 tall (the site's small button is 33), in three equal columns, or one under another on a phone. */
const PRESS = 'h-[48px] w-full min-w-0'
const PRESSES = 'grid shrink-0 grid-cols-1 gap-8 md:grid-cols-3'

/** A press drawn as a link (Link 12), in the middle of its column: "Manage preferences", and the manage view's "Reject all cookies". */
function LinkPress({ onPress, children, ref }: { onPress: () => void; children: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" onClick={onPress} className={`flex items-center justify-center rounded-s text-text-primary ${PRESS}`}>
      <span className="text-link-12">{children}</span>
    </button>
  )
}

/** A link in the default view's words: Link 12 in the words' own colour, as drawn. Followed over an open panel, the panel shuts. */
function PolicyLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <SiteLink href={href} onClick={leavePanels} className="text-link-12 text-text-primary">
      {children}
    </SiteLink>
  )
}

/** One kind of cookie in the manage view: its name, what it is for, and its switch (or "Always on") at the right. */
function Category({ name, words, children }: { name: string; words: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-16">
      <div className="flex min-w-0 flex-1 flex-col gap-8">
        <h3 className="text-label-12">{name}</h3>
        <p className="text-copy-12">{words}</p>
      </div>
      {children}
    </div>
  )
}

const PERFORMANCE = 'Performance cookies'
const ADVERTISING = 'Advertising cookies'

/** The manage view. Made afresh each time it opens, so its switches start from the choice that stands, or all off. */
function Manage({ headingId, advertising, closeRef }: { headingId: string; advertising: boolean; closeRef: Ref<HTMLButtonElement> }) {
  const [on, setOn] = useState<CookieCategories>(() => {
    const { choice } = consentStore.getState()
    return choice ? { performance: choice.performance, advertising: choice.advertising } : NOTHING_ALLOWED
  })
  return (
    <>
      <div className="flex shrink-0 items-start justify-between gap-16">
        <h2 id={headingId} className="text-h2">
          Cookie preferences
        </h2>
        {/* The icon stands where Figma draws it (9px, at the corner); what is pressed reaches 8px round it. */}
        <IconButton ref={closeRef} icon="close" label="Close" onClick={leavePreferences} className="-m-8" />
      </div>
      {/* On a phone the words take what room is left, and scroll by themselves when the window is too short. The 4px round them is for the switches' focus ring, which the scroller would cut off. */}
      <div data-lenis-prevent="" className="-m-4 flex min-h-0 flex-1 flex-col gap-24 overflow-y-auto p-4">
        <p className="text-copy-12">Choose which cookies we can use. You can change your mind at any time from Manage Cookies at the bottom of every page.</p>
        <Category name="Strictly necessary cookies" words="Needed for the website to work, such as signing in, your bag, checkout and protecting against fraud.">
          <p className="shrink-0 text-copy-12">Always on</p>
        </Category>
        <Category name={PERFORMANCE} words="Help us understand how people use the website, so we can improve it. We use Google Analytics.">
          <ToggleSimple label={PERFORMANCE} on={on.performance} onChange={(performance) => setOn((now) => ({ ...now, performance }))} />
        </Category>
        {advertising ? (
          <Category name={ADVERTISING} words="Help us measure our ads on Meta (Facebook and Instagram) and show them to people likely to be interested.">
            <ToggleSimple label={ADVERTISING} on={on.advertising} onChange={(allowed) => setOn((now) => ({ ...now, advertising: allowed }))} />
          </Category>
        ) : null}
      </div>
      <div className={PRESSES}>
        <LinkPress onPress={() => choose(NOTHING_ALLOWED)}>Reject all cookies</LinkPress>
        <Button className={PRESS} onClick={() => choose(on)}>
          Save my preferences
        </Button>
        <Button className={PRESS} onClick={() => choose(EVERYTHING_ALLOWED)}>
          Accept all cookies
        </Button>
      </div>
    </>
  )
}

type CookieBannerProps = {
  /** The Privacy policy's address (Site settings' page); null while it isn't published: its words then have no link. */
  privacyHref: string | null
  /** Whether the Advertising row is shown: while the site has a Meta Pixel (lib/site.ts). Stories and tests say. */
  advertising?: boolean
  /** Site settings' Cookie banner colour (W111, item 9): everything in the panel takes this theme's own colours. Figma draws it Fjord. */
  theme?: SectionTheme
}

/**
 * W106: the cookie banner and its preferences (Figma "CookieBanner", 04 Components, 2262:9597): a Fjord panel at the
 * middle of the window's foot, 16px up, 640 wide; on a phone the window's width less 16px each side. It slides up from
 * below the window and away again as the booking panel does (components/modules/booking/BookingPanel.tsx): the long
 * duration, the smooth curve; with reduced motion it is just there or not (the stylesheet's own rule).
 *
 * It comes up for a visitor with no choice that stands (lib/consent/choice.ts), once the intro is over, and covers
 * nothing: no shade, the page scrolls and can be used, focus is neither taken nor held. "Manage preferences" changes what
 * the same panel shows, and moves focus to that view's Close; a "Cookie settings" link opens it there (SiteLink).
 *
 * Where it lies: over everything (W111, item 8; Wayne, 17 Dec): the page, its header and its videos' controls, and every
 * panel and popup with its shade (the booking panel, the menu, the bag, sign-in...), so a panel opens beneath it. Its
 * z-index, 50, is the site's highest, and nothing else is on it (lib/design/layers.test.ts); only Stripe's own windows (3D
 * Secure, the wallets' sheets) are over it. It can be used whatever is open: a popup makes the rest of the page inert, not
 * this (`data-over-popups`; usePopup). It is drawn straight after "Skip to content": the second thing Tab reaches.
 */
export function CookieBanner({ privacyHref, advertising = hasAdvertising(), theme = 'fjord' }: CookieBannerProps) {
  const { view, from } = useStore(consentStore)
  const headingId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const manage = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  // What it last showed stays drawn while it slides away; each opening of the preferences is a visit of its own.
  const [shown, setShown] = useState<'ask' | 'manage'>('ask')
  const [wasView, setWasView] = useState(view)
  const [visit, setVisit] = useState(0)
  if (view !== wasView) {
    setWasView(view)
    if (view !== 'shut') setShown(view)
    if (view === 'manage') setVisit(visit + 1)
  }

  useEffect(() => {
    readChoice()
    // Changed in another tab, or its 12 months over while this one was out of sight.
    const look = () => {
      if (document.visibilityState !== 'visible') return
      const stood = consentStore.getState().choice !== null
      readChoice()
      if (stood) askIfNeeded()
    }
    document.addEventListener('visibilitychange', look)
    const stop = afterIntro(askIfNeeded)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', look)
    }
  }, [])

  // Focus: into the preferences as they open; back to what opened them as they close.
  const before = useRef(view)
  useEffect(() => {
    const was = before.current
    before.current = view
    if (view === was) return
    if (view === 'manage') {
      opener.current = from === 'link' && document.activeElement instanceof HTMLElement ? document.activeElement : null
      close.current?.focus({ preventScroll: true })
    } else if (was === 'manage') {
      if (view === 'ask') manage.current?.focus({ preventScroll: true })
      else opener.current?.focus({ preventScroll: true })
    }
  }, [view, from])

  useEffect(() => {
    if (view !== 'manage') return
    // Heard before a popup beneath it hears the key (theirs is the document's), and kept from it: this is the topmost.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      leavePreferences()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [view])

  const open = view !== 'shut'
  // Figma draws the phone's preferences at 608; without the Advertising row they are that row (60) and its gap (24) shorter.
  const height = shown === 'manage' ? (advertising ? 'h-[608px] md:h-auto' : 'h-[524px] md:h-auto') : ''
  return (
    <div
      ref={panel}
      role="dialog"
      aria-modal="false"
      {...(shown === 'manage' ? { 'aria-labelledby': headingId } : { 'aria-label': 'Cookies' })}
      tabIndex={-1}
      data-theme={theme}
      data-cookies={open ? view : 'shut'}
      data-over-popups=""
      className={`frame-fixed-cookies fixed inset-x-16 bottom-16 z-50 flex max-h-[calc(100dvh_-_var(--spacing-32))] flex-col gap-24 rounded-s bg-surface-primary p-16 text-text-primary outline-none duration-long ease-smooth md:inset-x-auto md:left-1/2 md:w-[640px] md:-translate-x-1/2 print:hidden ${height} ${
        open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[calc(100%_+_var(--spacing-16))] transition-[translate,visibility]'
      }`}
    >
      {shown === 'manage' ? (
        <Manage key={visit} headingId={headingId} advertising={advertising} closeRef={close} />
      ) : (
        <>
          <p className="text-copy-12">
            We use cookies to make our website work. With your permission, we’d also like to use them to understand how it’s used and to measure and personalise our ads.{' '}
            {privacyHref ? <PolicyLink href={privacyHref}>Privacy policy</PolicyLink> : 'Privacy policy'} &amp; <PolicyLink href={COOKIE_POLICY_ADDRESS}>Cookie policy</PolicyLink>
          </p>
          <div className={PRESSES}>
            <LinkPress ref={manage} onPress={managePreferences}>
              Manage preferences
            </LinkPress>
            <SecondaryButton className={PRESS} onClick={() => choose(NOTHING_ALLOWED)}>
              Reject all cookies
            </SecondaryButton>
            <Button className={PRESS} onClick={() => choose(EVERYTHING_ALLOWED)}>
              Accept all cookies
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
