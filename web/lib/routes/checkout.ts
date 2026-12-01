// W90a: the checkout's own addresses (docs/url-map.md: /checkout, and its confirmation beneath it). On /checkout the
// frame is the checkout's (Figma Header and Footer, Type=checkout: the logo and Bag; the copyright and the legal
// links), chosen by the address because the root layout draws one frame round every page.

export const CHECKOUT_ADDRESS = '/checkout'

/**
 * Whether a path is the checkout itself, whose frame is the checkout's. W90c: the pages beneath it (an order's
 * confirmation and its receipt) are drawn in the site's own frame, as Figma draws them (Confirmation 988:6076: Header
 * and Footer, Type=global), so they are not the checkout's.
 */
export const isCheckoutPath = (path: string | null | undefined): boolean => path === CHECKOUT_ADDRESS

/** A guest's waiver page (docs/url-map.md: `/waiver#<link>`). */
export const WAIVER_ADDRESS = '/waiver'

/**
 * W90c: whether a path is one of the Dark pages that follow the checkout: an order's confirmation and a guest's waiver
 * page. Figma draws their whole frames Dark (Confirmation 988:6076, Guest waiver 989:5376), so the site's own footer
 * beneath them is Dark too (components/frame/FooterForPage.tsx). Not the receipt, which is Light (it prints).
 */
export const isDarkPagePath = (path: string | null | undefined): boolean => {
  const parts = (path ?? '').split('/').filter(Boolean)
  return path === WAIVER_ADDRESS || (parts.length === 3 && parts[0] === 'checkout' && parts[1] === 'confirmation')
}

/**
 * An order's confirmation page (docs/url-map.md 11.1; W90c): where the checkout goes once an order is paid (W90b) and
 * where the booking panel's Book now lands (W90a2). Signed in, the account is who. A guest's has the order's link
 * token after `#` (W90b2, the W90b review's S5; the lead's call): what follows `#` stays in the browser, so the token
 * is in no request line, no Referer and no log (a `?token=` reached the Worker's own stored request logs). The page
 * reads it from `location.hash`, takes it off the address and sends it in a request's body (lib/confirmation/link.ts).
 * The emails' links are made the same way (server/rules/email/compose.ts).
 */
export const confirmationAddress = (orderId: string, token: string | null = null): string =>
  `${CHECKOUT_ADDRESS}/confirmation/${encodeURIComponent(orderId)}${token ? `#token=${encodeURIComponent(token)}` : ''}`

/**
 * The order's printable receipt (W90c, WQ134), beneath its confirmation. From the confirmation page it is opened with
 * no token in its address: the tab already keeps the order's (lib/confirmation/link.ts). An email's link to it carries
 * the token after `#`, as the confirmation's does.
 */
export const receiptAddress = (orderId: string): string => `${CHECKOUT_ADDRESS}/confirmation/${encodeURIComponent(orderId)}/receipt`
