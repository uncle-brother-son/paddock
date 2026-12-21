// W93a (WQ232): which addresses leave the site, and which of those open in a new tab. SiteLink asks here, so every
// link the site draws (the footer's socials, Sanity's links and rich text, the menu) follows the one rule.

/**
 * W93c: the hosts that are this site, as an editor might type a link to one of its pages in full: the club's domain,
 * with or without `www.` (W148: no longer the Worker's workers.dev host, which is switched off).
 */
export const OWN_HOSTS: readonly string[] = ['thepaddockwellnessclub.co.uk', 'www.thepaddockwellnessclub.co.uk']

/** An address with a host of its own: http or https, or one that starts `//` (the same scheme, another host). */
const NAMES_A_HOST = /^(https?:|\/\/)/i

/** The same, spelled as a browser needs it to read the host: the two slashes are there. */
const TYPED_IN_FULL = /^(https?:)?\/\//i

/**
 * W92j2 (the W92j review's S3): the slashes at the start of a path, and backslashes, which a browser reads as slashes.
 * More than one there would make the page's path an address naming a host (`//shop` is the host `shop`).
 */
const LEADING_SLASHES = /^[/\\]+/

/**
 * W93c: the page of this site that an address typed in full names (`https://www.thepaddockwellnessclub.co.uk/shop?x=1#top`
 * is `/shop?x=1#top`; the domain alone is `/`), or null for any other address. The host is read as a browser reads it
 * (`URL`), so a look-alike is another site: the club's name before an `@`, or as the start of a longer host, or on a
 * port of its own. W92j2 (S3): the path's leading slashes are one `/` (`https://thepaddockwellnessclub.co.uk//shop` is
 * `/shop`), so the page always stays on this site.
 */
export function ownPage(href: string): string | null {
  if (!TYPED_IN_FULL.test(href)) return null
  let address: URL
  try {
    address = new URL(href.startsWith('//') ? `https:${href}` : href)
  } catch {
    // Not an address a browser can read (`https://`, a host with a space in it): left as it was given.
    return null
  }
  if (!OWN_HOSTS.includes(address.host)) return null
  return `${address.pathname.replace(LEADING_SLASHES, '/')}${address.search}${address.hash}`
}

/**
 * W93c: an address as the site follows it: a page of this site typed in full is its path, so it is a page of the
 * site like any other (the same tab, nothing added for a screen reader, Next's <Link>). Any other address is as given.
 */
export const insideAddress = (href: string): string => ownPage(href) ?? href

/**
 * An address on another site: http or https, or one that starts `//` (the same scheme, another host). WQ232: it opens
 * in a new tab wherever it comes from. An email address (mailto:) or a phone number (tel:) is not one: it opens the
 * visitor's mail or phone, not a page. W93c: nor is a page of this site typed in full (`ownPage`).
 */
export const isOutsideAddress = (href: string): boolean => NAMES_A_HOST.test(href) && ownPage(href) === null

/**
 * An address that is not a page of this site, so never Next's <Link>: another site, an email address, a phone
 * number. Drawn as a plain <a>.
 */
export const leavesTheSite = (href: string): boolean => isOutsideAddress(href) || /^(mailto:|tel:)/i.test(href)

/** WQ232: what a screen reader hears after the name of a link that opens in a new tab; nothing of it is seen. */
export const NEW_TAB_WORDS = '(opens in a new tab)'
