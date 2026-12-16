// W90a (WQ4; W89a plan L4, L20; W89c2 S7): Cloudflare Turnstile in the browser, for the checks the Worker gates with
// it: Pay (`pay`), the email check (`email`), (W102) the Contact page's form (`contact`) and (W106) the footer's
// newsletter sign-up (`newsletter`). Each check has a widget of its own with its own `action`, since a
// token made for one is refused on the other, and a token can be redeemed once: each press asks for a fresh one.
//
// The site key is a build variable (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, W89a plan 10.4: Wayne sets the widget up in
// Cloudflare with the preview's host and the live domain). Unset while not in production (`next dev`, Storybook,
// tests), a stand-in hands out a token that only says so, which the Worker refuses unless it is set up to accept it:
// it never passes anything on a built site. Unset in production, there is no token, and the page says the check
// couldn't run.
//
// The widget is drawn only when Cloudflare needs the visitor to do something (`appearance: 'interaction-only'`), so
// the checkout looks as Figma draws it unless a check is asked for.

export type TurnstileAction = 'pay' | 'email' | 'contact' | 'newsletter'

/** The build variable's value (Next writes it in at build time). */
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ''

/** The dev stand-in's token: plainly not Cloudflare's. */
export const STAND_IN_TOKEN = 'turnstile-stand-in-dev-only'

/** Where Cloudflare serves its script; explicit rendering, so the page decides where and when. */
export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** How long a press waits for a token before it gives up (a check the visitor never finishes). */
export const TOKEN_WAIT_MS = 60_000

/** How long a token asked for ahead of its press is still handed to it. Cloudflare keeps a token for 5 minutes: 4 leaves room. */
export const EARLY_TOKEN_FOR_MS = 4 * 60 * 1_000

/**
 * W90b: a token asked for ahead of its press (as a wallet's sheet opens, so it is there once the customer has agreed).
 * What it gives back is the press's way of asking: the early token the first time, while it is young and one came;
 * a fresh one otherwise, since a token is spent once and an old one is refused.
 */
export function tokenAhead(ask: () => Promise<string | null>, now: () => number = Date.now): () => Promise<string | null> {
  const early = ask()
  const at = now()
  let used = false
  return async () => {
    const first = !used
    used = true
    if (first && now() - at < EARLY_TOKEN_FOR_MS) {
      const token = await early
      if (token !== null) return token
    }
    return ask()
  }
}

/** Whether the stand-in is used: no site key, and not a production build. */
export function usesStandIn(siteKey: string = TURNSTILE_SITE_KEY, mode: string | undefined = process.env.NODE_ENV): boolean {
  return siteKey === '' && mode !== 'production'
}

type RenderOptions = {
  sitekey: string
  action: TurnstileAction
  appearance: 'interaction-only'
  execution: 'execute'
  callback: (token: string) => void
  'error-callback': () => void
  'expired-callback': () => void
  'timeout-callback': () => void
}

/** The part of Cloudflare's `window.turnstile` the page uses. */
type TurnstileApi = {
  render: (container: HTMLElement, options: RenderOptions) => string | undefined
  execute: (widget: string) => void
  reset: (widget: string) => void
  remove: (widget: string) => void
}

const apiOf = (): TurnstileApi | null => {
  const found = (window as Window & { turnstile?: TurnstileApi }).turnstile
  return found ?? null
}

let loading: Promise<TurnstileApi | null> | null = null

/** Cloudflare's script, once for the page; null when it can't be loaded (blocked, offline). */
export function loadTurnstile(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  const ready = apiOf()
  if (ready) return Promise.resolve(ready)
  if (loading) return loading
  loading = new Promise((resolve) => {
    // An external script added by the DOM, not written into the page: the site's own inline scripts stay InlineScript's.
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT
    script.async = true
    script.onload = () => resolve(apiOf())
    script.onerror = () => {
      loading = null
      resolve(null)
    }
    document.head.appendChild(script)
  })
  return loading
}

/** A widget drawn in `container`: a fresh token on each ask, null when none came (refused, timed out, no script). */
export type TurnstileWidget = { token: () => Promise<string | null>; remove: () => void }

/** Draws the widget for `action` in `container`, ready to be asked. */
export async function turnstileWidget(container: HTMLElement, action: TurnstileAction, siteKey: string = TURNSTILE_SITE_KEY): Promise<TurnstileWidget> {
  if (usesStandIn(siteKey)) return { token: async () => STAND_IN_TOKEN, remove: () => {} }
  if (siteKey === '') return { token: async () => null, remove: () => {} }
  const api = await loadTurnstile()
  if (!api) return { token: async () => null, remove: () => {} }

  let waiting: ((token: string | null) => void) | null = null
  const answer = (token: string | null) => {
    const done = waiting
    waiting = null
    done?.(token)
  }
  const id = api.render(container, {
    sitekey: siteKey,
    action,
    appearance: 'interaction-only',
    execution: 'execute',
    callback: (token) => answer(token),
    'error-callback': () => answer(null),
    'expired-callback': () => answer(null),
    'timeout-callback': () => answer(null),
  })
  if (!id) return { token: async () => null, remove: () => {} }

  return {
    token: () =>
      new Promise((resolve) => {
        // One ask at a time: an earlier one still waiting is answered "none" first.
        answer(null)
        const timer = window.setTimeout(() => answer(null), TOKEN_WAIT_MS)
        waiting = (token) => {
          window.clearTimeout(timer)
          resolve(token)
        }
        // A token is spent once: the widget starts afresh before each ask.
        api.reset(id)
        api.execute(id)
      }),
    remove: () => {
      answer(null)
      api.remove(id)
    },
  }
}
