// W90c: the link a guest opens their order or their waiver with. It comes after `#` in the address (W90b2, the W90b
// review's S5), which a browser sends to nobody: not in a request line, not in a Referer, not in a log. These pages
// read it there once they are drawn, keep it in this tab for a reload (the tab's own storage, gone when the tab is
// closed), and take it off the address at once, so it is not left on screen, in a bookmark or in a copied address.
// From here it goes only into the body of a request to this site's own Worker (./api.ts). Never put it in a query, a
// path, a `router.push`, a log or analytics.

/** What the order's token follows in the address: `/checkout/confirmation/<order>#token=<token>` (lib/routes/checkout.ts). */
export const ORDER_TOKEN_MARK = '#token='

/** Where the tab keeps an order's token, by its order. */
export const orderTokenKey = (orderId: string): string => `paddock-order-token:${orderId}`
/** Where the tab keeps the waiver link it was opened with. */
export const WAIVER_LINK_KEY = 'paddock-waiver-link'

/** The Worker takes neither any longer (contracts/order-view.ts). */
const LONGEST = 200

type Tab = Pick<Storage, 'getItem' | 'setItem'>

/** The tab's own storage, or none where the browser refuses it (the link then lasts as long as the page). */
function tabStorage(): Tab | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function kept(key: string): string | null {
  try {
    return tabStorage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function keep(key: string, value: string): void {
  try {
    tabStorage()?.setItem(key, value)
  } catch {
    // Kept for this page only.
  }
}

/**
 * Takes what follows `#` off the address where the page stands: no navigation, no new history step, and the history
 * step's own state (Next's router's) left as it was.
 */
function clearHash(): void {
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`)
}

/**
 * The order's link token: read from the address (then taken off it and kept in the tab), or the one the tab kept for
 * this order on an earlier load. Null: the page was opened with none (a signed-in customer's own order, or a link whose
 * end a mail scanner dropped).
 */
export function takeOrderToken(orderId: string): string | null {
  const hash = window.location.hash
  if (hash.startsWith(ORDER_TOKEN_MARK)) {
    let token: string | null
    try {
      token = decodeURIComponent(hash.slice(ORDER_TOKEN_MARK.length))
    } catch {
      token = null
    }
    clearHash()
    if (token && token.length <= LONGEST) {
      keep(orderTokenKey(orderId), token)
      return token
    }
  }
  return kept(orderTokenKey(orderId))
}

/**
 * A waiver link's shape: whose place it is, the place, and its token (server/http/link-token.ts: `guest.<row id>.
 * <token>` or `attendee.<row id>.<token>`). The token has dots of its own (`v1.<the second it ends>.<signature>`), so a
 * link is five parts between dots. W90d1: this asked for three, so the page took no link the Worker ever signed and
 * showed "no longer valid" without asking it. Only what tells a link from anything else after `#` is looked for here
 * (the page's own "Skip to content" writes `#main` there, which is left alone): whether a link opens anything is the
 * Worker's to say, and a second copy of the token's own shape here could only fall out of step with it.
 * server/http/link-token.test.ts holds that a link the Worker signs is one this takes.
 */
const WAIVER_LINK = /^(guest|attendee)\.[^.\s]+\.\S+$/

/** A link of a place's shape the page was opened with: read from the address (then taken off it and kept in the tab under `key`), or the one the tab kept. */
function takePlaceLink(key: string): string | null {
  const link = window.location.hash.slice(1)
  if (link.length <= LONGEST && WAIVER_LINK.test(link)) {
    clearHash()
    keep(key, link)
    return link
  }
  return kept(key)
}

/** The waiver link the page was opened with: read from the address (then taken off it and kept in the tab), or the one the tab kept. */
export function takeWaiverLink(): string | null {
  return takePlaceLink(WAIVER_LINK_KEY)
}

/** W92p: where the tab keeps the reminders link it was opened with. */
export const REMINDERS_LINK_KEY = 'paddock-reminders-link'

/**
 * W92p (WQ261): a guest's "Don't send me reminders" link (`/reminders/stop#<guest|attendee>.<row id>.<token>`), which has
 * a waiver link's shape (server/http/link-token.ts, signRemindersLinkWith), kept apart from it in the tab.
 */
export function takeRemindersLink(): string | null {
  return takePlaceLink(REMINDERS_LINK_KEY)
}
