import { HSTS_HEADER } from '@/lib/security/headers'
import { isLiveHost, LIVE_HOST, NOINDEX_HEADER, SITE_URL } from '@/lib/site'

// W111 (docs/url-map.md, Redirects): the old Wix site's addresses, and the www address. Each is answered with one
// permanent redirect (301).
//
// It runs in the Worker's entry point (custom-worker.ts), before Next: no page is drawn, no session is read, and it is
// the only place ahead of Next's own answer to a trailing slash, which would make /gallery/ two redirects. It is also
// the only place that sees robots.txt on www: that host's own robots.txt would forbid everything, and Google would
// then never ask www for the pages that have moved. `next dev` has no Worker, so nothing here runs there.

type Row = readonly [from: string, to: string]

/**
 * Wayne's map, read from the top: an address, and where it is now. One that ends in `*` is every address that starts so,
 * with something after it. All in lowercase, with no trailing slash and no query: an address is asked for that way too.
 * A row here hides any page with that address: `/shop`, `/blog` and `/contact` are the new site's own and aren't here.
 */
export const OLD_ADDRESSES: readonly Row[] = [
  ['/contrast-therapy', '/the-experience'],
  ['/about-2', '/the-experience'],
  ['/gallery', '/the-experience'],
  ['/service-page/*', '/the-experience'],
  ['/book-online', '/book'],
  ['/pricing-plans/list', '/memberships-and-passes'],
  ['/plan-customization', '/memberships-and-passes'],
  ['/loyalty', '/memberships-and-passes'],
  ['/referral', '/memberships-and-passes'],
  ['/my-rewards', '/memberships-and-passes'],
  ['/safety', '/info/health-and-safety'],
  ['/sms-privacy-policy', '/info/privacy-policy'],
  ['/sms-terms-and-conditions', '/info/terms-and-conditions'],
  ['/gift-card', '/shop/gift-card'],
  ['/category/all-products', '/shop'],
  ['/product-page/*', '/shop'],
  ['/post/more-than-hot-cold-how-a-traditional-whisking-ritual-changed-my-view-of-sauna-culture', '/blog/more-than-hot-and-cold'],
  ['/post/slow-weekends-in-hebden-bridge-a-guide-for-visitors', '/blog/slow-weekends-in-hebden-bridge'],
  ['/post/how-contrast-therapy-helps-the-nervous-system-reset', '/blog/how-contrast-therapy-helps-the-nervous-system-reset'],
  ['/post/the-benefits-of-contrast-therapy-for-recovery-wellness', '/blog/the-benefits-of-contrast-therapy-for-recovery-wellness'],
  // After the four posts above, which have pages of their own.
  ['/post/*', '/blog'],
  ['/blog/categories/*', '/blog'],
  ['/blog/page/*', '/blog'],
  ['/coming-soon-01', '/'],
  ['/optin-form', '/'],
  ['/payment-request-page', '/account'],
  ['/profile/*', '/account'],
  // Wix's member pages (/account/my-bookings, /account/my-wallet). No account page of the new site starts with "my-".
  ['/account/my-*', '/account'],
  ['/members-area/*', '/account'],
]

const WWW_HOST = `www.${LIVE_HOST}`

const noTrailingSlash = (pathname: string): string => pathname.replace(/\/+$/, '') || '/'

function newAddress(pathname: string): string | null {
  const asked = noTrailingSlash(pathname).toLowerCase()
  const row = OLD_ADDRESSES.find(([from]) => {
    if (!from.endsWith('*')) return asked === from
    const start = from.slice(0, -1)
    return asked.startsWith(start) && asked.length > start.length
  })
  return row ? row[1] : null
}

/**
 * The redirect an address is answered with, or null when it is the site's to answer. An old address drops its query,
 * which meant something to Wix alone. On www any other address goes to the same one on the bare domain, with its query
 * (a shop filter, a sign-in link). Always one redirect: www, the old address, http and the slash are settled together.
 */
export function oldAddressRedirect(request: Request): Response | null {
  const url = new URL(request.url)
  const www = url.hostname === WWW_HOST
  const moved = newAddress(url.pathname)
  if (moved === null && !www) return null
  const live = www || isLiveHost(url.hostname)
  const headers = new Headers({
    Location: (live ? SITE_URL : url.origin) + (moved ?? noTrailingSlash(url.pathname) + url.search),
    [HSTS_HEADER.key]: HSTS_HEADER.value,
  })
  // Every answer on a test copy is noindex (W71), and next.config.ts, which says so, isn't reached.
  if (!live) headers.set(NOINDEX_HEADER.key, NOINDEX_HEADER.value)
  return new Response(null, { status: 301, headers })
}

type FetchHandler = (request: Request, env: never, ctx: never) => Promise<Response>

/** The site's fetch handler, asked only for what is not an old address. */
export function withOldAddresses<H extends { fetch: FetchHandler }>(site: H): H {
  return { ...site, fetch: async (request: Request, env: never, ctx: never) => oldAddressRedirect(request) ?? site.fetch(request, env, ctx) }
}
