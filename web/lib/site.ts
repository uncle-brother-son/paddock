// Facts about the site that never come from Sanity. next.config.ts reads this file too, so it imports nothing.

/** Placeholder until the Site settings document (W72) supplies it. */
export const SITE_NAME = 'The Paddock Wellness Club'

/** The live domain: the bare domain, no www (WQ237, which replaced WQ2's). Every other host is a test copy. */
export const LIVE_HOST = 'thepaddockwellnessclub.co.uk'

export const SITE_URL = `https://${LIVE_HOST}`

/**
 * Google Analytics' measurement ID (W106 release; Wayne, 16 Dec: in the code, not a Cloudflare setting). Public: it is in
 * the page of anyone who allows performance cookies. next.config.ts gives it to every production build.
 */
export const GA_MEASUREMENT_ID = 'G-2LZ7LCVXWZ'

/**
 * The Meta Pixel's ID (W109), in the code for the same reason. Public: it is in the page of anyone who allows
 * advertising cookies. Only a production build uses it (lib/analytics/meta.ts).
 */
export const META_PIXEL_ID = '1232994682245352'

/** True only for the live domain itself. A port is ignored, as Next ignores it when it matches a host rule. */
export function isLiveHost(host: string | null | undefined): boolean {
  if (!host) return false
  return host.split(':', 1)[0]?.trim().toLowerCase() === LIVE_HOST
}

/**
 * Test copies stay out of search (docs/build-standards.md, section 2): every response on a host that isn't the live
 * domain carries this header. Next reads a host rule's `value` as a regular expression over the whole host name, so
 * the dots are escaped.
 */
export const NOINDEX_HEADER = { key: 'X-Robots-Tag', value: 'noindex, nofollow' } as const

export const LIVE_HOST_RULE = { type: 'host', value: LIVE_HOST.replace(/\./g, '\\.') } as const
