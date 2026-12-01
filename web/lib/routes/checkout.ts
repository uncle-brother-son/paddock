// W90a: the checkout's own addresses (docs/url-map.md: /checkout, and its confirmation beneath it). On them the frame
// is the checkout's (Figma Header and Footer, Type=checkout: the logo and Bag; the copyright and the legal links),
// chosen by the address because the root layout draws one frame round every page.

export const CHECKOUT_ADDRESS = '/checkout'

/** Whether a path is the checkout's (its page or one beneath it). */
export const isCheckoutPath = (path: string | null | undefined): boolean => path === CHECKOUT_ADDRESS || (path ?? '').startsWith(`${CHECKOUT_ADDRESS}/`)

/**
 * An order's confirmation page (docs/url-map.md 11.1; W90c builds it): where the checkout goes once an order is paid
 * (W90b) and where the booking panel's Book now lands (W90a2). Signed in, the account is who. A guest's has the order's
 * link token after `#` (W90b2, the W90b review's S5; the lead's call): what follows `#` stays in the browser, so the
 * token is in no request line, no Referer and no log (a `?token=` reached the Worker's own stored request logs). The
 * page reads it from `location.hash` and sends it in a request's body. The emails' links are made the same way
 * (server/rules/email/compose.ts).
 */
export const confirmationAddress = (orderId: string, token: string | null = null): string =>
  `${CHECKOUT_ADDRESS}/confirmation/${encodeURIComponent(orderId)}${token ? `#token=${encodeURIComponent(token)}` : ''}`
