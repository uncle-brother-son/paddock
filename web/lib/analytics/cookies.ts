/** The domains a cookie of this site can be on: "www.example.co.uk", "example.co.uk", "co.uk" (which a browser ignores). */
const domainsOf = (hostname: string): string[] => {
  const parts = hostname.split('.')
  return parts.slice(0, -1).map((_, index) => parts.slice(index).join('.'))
}

/** Deletes every cookie whose name fits, from this site's own host and from each domain above it a service may have put it on. */
export function deleteCookies(named: RegExp): void {
  for (const pair of document.cookie.split('; ')) {
    const name = pair.split('=')[0] ?? ''
    if (!named.test(name)) continue
    const gone = `${name}=; Path=/; Max-Age=0`
    document.cookie = gone
    for (const domain of domainsOf(window.location.hostname)) document.cookie = `${gone}; Domain=${domain}`
  }
}
