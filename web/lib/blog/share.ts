// W95: where Figma's ShareButton (03 UI, 2207:39251) sends a page: each site's own share page, with the page's address
// and title. Figma draws Instagram too; it has no web address that shares a page, so it is left out (Wayne, 15 Dec).

export type ShareLink = { name: 'Facebook' | 'X' | 'WhatsApp'; href: string }

/** `url`: the page's whole address on the live site. `title`: its title, when it has one. */
export function shareLinks({ url, title }: { url: string; title: string | null }): ShareLink[] {
  return [
    { name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?${new URLSearchParams({ u: url })}` },
    { name: 'X', href: `https://x.com/intent/post?${new URLSearchParams({ url, ...(title ? { text: title } : {}) })}` },
    { name: 'WhatsApp', href: `https://wa.me/?${new URLSearchParams({ text: title ? `${title} ${url}` : url })}` },
  ]
}
