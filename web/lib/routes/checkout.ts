// W90a: the checkout's own addresses (docs/url-map.md: /checkout, and its confirmation beneath it). On them the frame
// is the checkout's (Figma Header and Footer, Type=checkout: the logo and Bag; the copyright and the legal links),
// chosen by the address because the root layout draws one frame round every page.

export const CHECKOUT_ADDRESS = '/checkout'

/** Whether a path is the checkout's (its page or one beneath it). */
export const isCheckoutPath = (path: string | null | undefined): boolean => path === CHECKOUT_ADDRESS || (path ?? '').startsWith(`${CHECKOUT_ADDRESS}/`)
