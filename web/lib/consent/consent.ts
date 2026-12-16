import { createStore } from 'zustand/vanilla'

import { COOKIE_CHOICE, choiceCookie, choiceOf, cookieValue, stillStands, standingChoice, type CookieCategories, type CookieChoice } from './choice'

// W106: the visitor's cookie choice in the browser, and the cookie banner's state (components/frame/CookieBanner.tsx).
// Whatever needs a visitor's yes (Google Analytics in lib/analytics; the Meta Pixel when there is one) asks `allows`
// here and nowhere else. Until the cookie has been read, and with no choice that stands, the answer is no.

/** What the banner shows: nothing, its default view, or Manage preferences. */
export type BannerView = 'shut' | 'ask' | 'manage'

type ConsentState = {
  /** The choice that stands; null: none made, one too old, or one for other categories. */
  choice: CookieChoice | null
  view: BannerView
  /** Where Manage preferences was opened from: the banner's own link, or a "Cookie settings" link of the page's. */
  from: 'banner' | 'link'
}

export const consentStore = createStore<ConsentState>()(() => ({ choice: null, view: 'shut', from: 'banner' }))

/** Reads the choice out of the browser's cookies, as they are now. */
export function readChoice(): void {
  const choice = standingChoice(cookieValue(document.cookie, COOKIE_CHOICE), Date.now())
  const known = consentStore.getState().choice
  if (choice?.at === known?.at && choice?.version === known?.version) return
  consentStore.setState({ choice })
}

/** Whether the visitor has allowed a category, by a choice that stands now (a page can be open when its 12 months end). */
export function allows(category: keyof CookieCategories): boolean {
  const { choice } = consentStore.getState()
  return choice !== null && stillStands(choice, Date.now()) && choice[category]
}

/** Shows the banner to a visitor with no choice that stands, unless it is up already. */
export function askIfNeeded(): void {
  if (consentStore.getState().choice === null && consentStore.getState().view === 'shut') consentStore.setState({ view: 'ask', from: 'banner' })
}

/** The banner's own "Manage preferences". */
export const managePreferences = (): void => consentStore.setState({ view: 'manage', from: 'banner' })

/** W106: what a "Cookie settings" link does (linkTo's destination): Manage preferences, with the visitor's choice as it is. */
export const openCookieSettings = (): void => consentStore.setState({ view: 'manage', from: 'link' })

/** The manage view's close icon, and Escape: back to the default view, or away when a link opened it. Nothing is saved. */
export const leavePreferences = (): void => consentStore.setState((now) => (now.view === 'manage' ? { view: now.from === 'link' ? 'shut' : 'ask' } : now))

/** Saves a choice for 12 months and puts the banner away. */
export function choose(categories: CookieCategories): void {
  const now = Date.now()
  const choice = choiceOf(categories, now)
  document.cookie = choiceCookie(choice, now, window.location.protocol === 'https:')
  consentStore.setState({ choice, view: 'shut' })
}

/**
 * Calls `then` once the site's intro is over (components/frame/Intro.tsx: `data-intro` is `play` while it runs), at once
 * when it isn't running. What it returns stops the wait.
 */
export function afterIntro(then: () => void): () => void {
  const intro = document.querySelector('[data-frame-intro]')
  const running = () => intro?.getAttribute('data-intro') === 'play'
  if (!intro || !running()) {
    then()
    return () => undefined
  }
  const watch = new MutationObserver(() => {
    if (running()) return
    watch.disconnect()
    then()
  })
  watch.observe(intro, { attributes: true, attributeFilter: ['data-intro'] })
  return () => watch.disconnect()
}
