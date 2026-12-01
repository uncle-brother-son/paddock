// W90c2: the info pages' addresses (docs/url-map.md: /info/[slug]: Terms, Privacy, Health & Safety and the like).

/** An info page's address, from its slug. */
export const infoAddress = (slug: string): string => `/info/${slug}`

/**
 * Whether a path is an info page. Figma draws their whole frames on Fjord (Health & Safety 2048:47596, Terms &
 * Conditions 2048:47335 and the rest), so the site's own footer beneath them is Fjord too
 * (components/frame/FooterForPage.tsx).
 */
export const isInfoPagePath = (path: string | null | undefined): boolean => {
  const parts = (path ?? '').split('/').filter(Boolean)
  return parts.length === 2 && parts[0] === 'info'
}
