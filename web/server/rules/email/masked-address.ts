// Brief W92z2 (the W92z audit's N-emails 4; Wayne, 14 Dec 2026: mask it): how the notice of a changed email shows the
// NEW address to the OLD inbox (compose.ts, emailChangedNotice). Whoever reads the old inbox (an old work address, a
// shared one) is shown enough to tell "that isn't mine", and never the address itself.

/** What is shown of something that is no address: nothing of it. */
const NOTHING_OF_IT = '***'

/**
 * "s***@example.com": the first character of the part before the last `@`, three stars, and the whole domain. Three
 * stars whatever the length, so nothing says how long the name is (a one-character name looks like any other). Anything
 * that isn't an address (no `@`, nothing before it or after it, a space or a line break inside it, or no text at all)
 * shows as "***". Never throws, whatever it is given.
 */
export function maskedAddress(address: unknown): string {
  if (typeof address !== 'string') return NOTHING_OF_IT
  const text = address.trim()
  const at = text.lastIndexOf('@')
  // A space or a line break anywhere in it: no address, and nothing of it is carried into the email.
  if (at <= 0 || /\s/.test(text)) return NOTHING_OF_IT
  // The first character whole, where it is more than one unit of text (`Array.from` reads by character).
  const [first] = Array.from(text.slice(0, at))
  const domain = text.slice(at + 1)
  if (!first || domain === '') return NOTHING_OF_IT
  return `${first}***@${domain}`
}
