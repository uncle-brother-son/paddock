// W93a (WQ232): which addresses leave the site, and which of those open in a new tab. SiteLink asks here, so every
// link the site draws (the footer's socials, Sanity's links and rich text, the menu) follows the one rule.

/**
 * An address on another site: http or https, or one that starts `//` (the same scheme, another host). WQ232: it opens
 * in a new tab wherever it comes from. An email address (mailto:) or a phone number (tel:) is not one: it opens the
 * visitor's mail or phone, not a page.
 */
export const isOutsideAddress = (href: string): boolean => /^(https?:|\/\/)/i.test(href)

/**
 * An address that is not a page of this site, so never Next's <Link>: another site, an email address, a phone
 * number. Drawn as a plain <a>.
 */
export const leavesTheSite = (href: string): boolean => isOutsideAddress(href) || /^(mailto:|tel:)/i.test(href)

/** WQ232: what a screen reader hears after the name of a link that opens in a new tab; nothing of it is seen. */
export const NEW_TAB_WORDS = '(opens in a new tab)'
