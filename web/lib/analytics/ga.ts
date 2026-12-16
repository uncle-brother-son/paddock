import { allows } from '@/lib/consent/consent'

import { deleteCookies } from './cookies'
import { cleanEvent, type AnalyticsEvents, type EventName, type Journey } from './events'
import { sendToMeta, viewMetaPage } from './meta'
import { pageLocation, referrerOf } from './page'

// Brief W106, part 2: Google Analytics in the browser. Nothing of Google's is loaded, and nothing is sent, until the
// visitor has allowed performance cookies (lib/consent/consent.ts); turned off again, it stops at once and its cookies
// are deleted. This file is the only one that speaks to it: everything else calls `track`.
//
// Brief W109: `track` and `viewPage` tell the Meta Pixel too (./meta.ts), of the events it has one for. Each service has
// the visitor's own yes, and neither waits for the other's.

type GoogleWindow = Window & { dataLayer?: unknown[] } & Record<`ga-disable-${string}`, boolean | undefined>
const googleWindow = (): GoogleWindow => window as unknown as GoogleWindow

/** The site's measurement ID (written in by a production build: next.config.ts), or null where there is none: then nothing here does anything. */
export function measurementId(): string | null {
  const id = process.env.NEXT_PUBLIC_GA_ID?.trim() ?? ''
  return /^G-[A-Z0-9]{6,20}$/.test(id) ? id : null
}

/** Google's cookies go with the visitor's yes, which is asked again after 12 months. */
const COOKIE_SECONDS = 365 * 86_400

type Listener = (name: EventName, params: Record<string, unknown>) => void
/** Stories' own listener: it takes every event in Google's place, and nothing of Google's is loaded (`hearAnalytics`). */
let heard: Listener | null = null

/** For stories: what the page sends goes to `listener`, under the same rules, until it is called again with null. */
export function hearAnalytics(listener: Listener | null): void {
  forgetAnalytics()
  heard = listener
}

let started = false
/** The page last told of: a page view is sent once for each page the visitor comes to. */
let viewed: string | null = null
/** The address of the page before this one, as it was sent. */
let cameFrom: string | null = null
/** This page's own address, as it was sent. */
let lastLocation: string | null = null
/** A page view waiting for its page's title, and how to send it without one. */
let untitled: (() => void) | null = null
/** How long one waits at most. */
const TITLE_WITHIN_MS = 1000

/** Google's own way in: it reads each call's `arguments` object, never an array; `typed` only types the calls. */
function gtag(...typed: unknown[]): void {
  void typed
  // eslint-disable-next-line prefer-rest-params
  ;(googleWindow().dataLayer ??= []).push(arguments)
}

const DENIED = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' } as const

const hereNow = () => ({ page_location: pageLocation(window.location), page_referrer: cameFrom ?? referrerOf(document.referrer, window.location.origin) })

/** Starts sending, or starts again: called whenever the visitor allows performance cookies. */
export function startAnalytics(): void {
  const id = measurementId()
  if (!id || heard || !allows('performance')) return
  googleWindow()[`ga-disable-${id}`] = false
  if (!started) {
    started = true
    // Everything is refused first, then the one kind the visitor has allowed. Nothing for advertising, ever, from here.
    gtag('consent', 'default', DENIED)
    gtag('consent', 'update', { analytics_storage: 'granted' })
    gtag('js', new Date())
    gtag('set', hereNow())
    gtag('config', id, {
      // `viewPage` sends them, with an address that says nothing personal.
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      allow_enhanced_conversions: false,
      cookie_expires: COOKIE_SECONDS,
      cookie_flags: 'SameSite=Lax;Secure',
      ...hereNow(),
    })
    const script = document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`
    document.head.append(script)
    return
  }
  gtag('consent', 'update', { analytics_storage: 'granted' })
}

/** Stops sending and deletes Google's cookies: called whenever performance cookies are not allowed. */
export function stopAnalytics(): void {
  const id = measurementId()
  if (id) googleWindow()[`ga-disable-${id}`] = true
  if (started) gtag('consent', 'update', { analytics_storage: 'denied' })
  deleteCookies(/^_ga(_|$)/)
}

/** Who an event is for: Google Analytics (performance cookies) or the Meta Pixel (advertising cookies). */
export type Service = 'google' | 'meta'
export const SERVICES: readonly Service[] = ['google', 'meta']

/**
 * Sends an event to each service the visitor allows, or to `to` alone: whether it went to any. Google Analytics is given
 * the address with each one, so an event sent as a page changes is never put down to the page before. `metaEventId`: an
 * order's number with its purchase, for Meta alone.
 */
export function track<Name extends EventName>(name: Name, params: AnalyticsEvents[Name] & { journey: Journey }, to?: Service, metaEventId?: string): boolean {
  const google = to !== 'meta' && sendFrom(typeof window === 'undefined' ? null : hereNow(), name, params)
  const meta = to !== 'google' && sendToMeta(name, cleanEvent(name, params), metaEventId)
  return google || meta
}

function sendFrom<Name extends EventName>(from: ReturnType<typeof hereNow> | null, name: Name, params: Partial<AnalyticsEvents[Name]> & { journey: Journey }): boolean {
  if (!from || !(heard || measurementId()) || !allows('performance')) return false
  if (heard) {
    heard(name, { ...cleanEvent(name, params), ...from })
    return true
  }
  startAnalytics()
  gtag('event', name, { ...cleanEvent(name, params), ...from })
  return true
}

/**
 * A page the visitor has come to (`page`: lib/motion/page-transition.ts, `pageOf`). Its view is sent once: not again for
 * the same page drawn twice, for its booking panel closing, or for the choice being changed on it. With nothing allowed
 * yet it is sent when it is. Next gives a new page its title a moment after the page: the view waits for it, a second at
 * most, and goes without one sooner only when the visitor has already moved on.
 */
export function viewPage(page: string, journey: Journey): void {
  viewMetaPage(page)
  if (viewed === page || !allows('performance')) return
  if (!heard && !measurementId()) return
  untitled?.()
  if (viewed !== null) cameFrom = lastLocation
  viewed = page
  lastLocation = pageLocation(window.location)
  const from = hereNow()
  if (!heard) {
    startAnalytics()
    gtag('set', from)
  }
  if (document.title.trim()) {
    sendFrom(from, 'page_view', { page_title: document.title, journey })
    return
  }
  const go = (title: string) => {
    watcher.disconnect()
    clearTimeout(timer)
    untitled = null
    // Not allowed any more: still to send, if it is allowed again on this page.
    if (!sendFrom(from, 'page_view', { ...(title ? { page_title: title } : {}), journey }) && viewed === page) viewed = null
  }
  const watcher = new MutationObserver(() => {
    if (document.title.trim()) go(document.title)
  })
  watcher.observe(document.head, { childList: true, subtree: true, characterData: true })
  const timer = setTimeout(() => go(document.title.trim()), TITLE_WITHIN_MS)
  untitled = () => go('')
}

/** For the tests: as a page freshly loaded. */
export function forgetAnalytics(): void {
  started = false
  viewed = null
  cameFrom = null
  lastLocation = null
  untitled = null
}
