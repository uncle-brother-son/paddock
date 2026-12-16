// W106: a visitor's cookie choice: what they allowed, when, and which set of categories they were asked about. It is kept
// in one first-party cookie (strictly necessary: it holds the answer itself), which the site reads in the browser and the
// Worker can read on any request. Only the site's own facts are imported here (lib/site.ts, which imports nothing), so
// middleware.ts stays light (lib/supabase/middleware.ts).
import { META_PIXEL_ID } from '@/lib/site'

/** The cookie's name, as the Manage Cookies page lists it. */
export const COOKIE_CHOICE = 'paddock-cookie-choice'

/**
 * The set of categories a visitor is asked about. Raise it when a category is added, taken away or comes to mean
 * something else: everyone whose choice was made for an older set is then asked again. 1: Performance alone was shown
 * (W106). 2: Advertising too, with the Meta Pixel (W109); an "Accept all" from before was never a yes to that.
 */
export const COOKIE_CHOICE_VERSION = 2

/** The categories a visitor chooses. Strictly necessary cookies are always on, so they are no choice. */
export type CookieCategories = {
  /** Performance: Google Analytics. */
  performance: boolean
  /** Advertising: the Meta Pixel. */
  advertising: boolean
}

export type CookieChoice = CookieCategories & {
  /** When it was made: an ISO moment. */
  at: string
  version: number
}

/** What a visitor who hasn't chosen has allowed, and what every toggle starts at: nothing. */
export const NOTHING_ALLOWED: CookieCategories = { performance: false, advertising: false }
export const EVERYTHING_ALLOWED: CookieCategories = { performance: true, advertising: true }

/** A choice holds for 12 months from when it was made; then the visitor is asked again. */
export function choiceEnds(choice: Pick<CookieChoice, 'at'>): number {
  const ends = new Date(choice.at)
  ends.setUTCFullYear(ends.getUTCFullYear() + 1)
  return ends.getTime()
}

/** Whether a choice still stands: made for today's categories, not in the future, and less than 12 months ago. */
export const stillStands = (choice: CookieChoice, now: number): boolean => choice.version === COOKIE_CHOICE_VERSION && Date.parse(choice.at) <= now + 86_400_000 && now < choiceEnds(choice)

/** The cookie's value: `v=2&at=2026-12-16T14:00:00.000Z&performance=1&advertising=0`. Plain to read, and nothing in it needs escaping. */
export const choiceValue = (choice: CookieChoice): string => `v=${choice.version}&at=${choice.at}&performance=${choice.performance ? 1 : 0}&advertising=${choice.advertising ? 1 : 0}`

const VALUE = /^v=(\d{1,6})&at=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)&performance=([01])&advertising=([01])$/

/** The choice a cookie's value holds, whatever its age; null for none, or for anything the site didn't write. */
export function choiceFrom(value: string | null | undefined): CookieChoice | null {
  const read = VALUE.exec(value ?? '')
  if (!read || Number.isNaN(Date.parse(read[2] ?? ''))) return null
  return { version: Number(read[1]), at: read[2] ?? '', performance: read[3] === '1', advertising: read[4] === '1' }
}

/** The choice that stands now, or null: none made, an old one, or one for other categories. Null is asked, and is "no" to everything. */
export function standingChoice(value: string | null | undefined, now: number): CookieChoice | null {
  const choice = choiceFrom(value)
  return choice && stillStands(choice, now) ? choice : null
}

/** A choice made now. */
export const choiceOf = (categories: CookieCategories, now: number): CookieChoice => ({ performance: categories.performance, advertising: categories.advertising, at: new Date(now).toISOString(), version: COOKIE_CHOICE_VERSION })

/** How long the cookie has left, in whole seconds: to the end of the choice's 12 months. */
export const secondsLeft = (choice: CookieChoice, now: number): number => Math.max(0, Math.floor((choiceEnds(choice) - now) / 1000))

/** What the browser is given to keep the choice (`document.cookie`). `secure` is left off only on a Mac's own http://localhost. */
export const choiceCookie = (choice: CookieChoice, now: number, secure: boolean): string =>
  `${COOKIE_CHOICE}=${choiceValue(choice)}; Path=/; Max-Age=${secondsLeft(choice, now)}; SameSite=Lax${secure ? '; Secure' : ''}`

/** One cookie's value out of a `document.cookie` or `Cookie` header, or null. */
export function cookieValue(cookies: string, name: string): string | null {
  for (const one of cookies.split(';')) {
    const at = one.indexOf('=')
    if (at > 0 && one.slice(0, at).trim() === name) return one.slice(at + 1).trim()
  }
  return null
}

/** Whether the Advertising row is shown: while the site has a Meta Pixel (lib/site.ts). */
export const hasAdvertising = (pixelId: string = META_PIXEL_ID): boolean => /^\d{5,}$/.test(pixelId)
