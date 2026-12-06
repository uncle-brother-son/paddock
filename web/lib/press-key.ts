// W92e2 (the W92e report's 8.6; the lead's queue): the one maker of a press's key on the website (CLAUDE.md: one per
// press, kept after no answer, a new one after an answer), for the account's writes, the checkout's Pay and Book now.

/**
 * A new press key, as the Worker takes one (16 to 128 of A-Z a-z 0-9 _ -: server/http/idempotency.ts): a random UUID.
 * `crypto.randomUUID` is there only on a secure page (https, or localhost), so on a page over plain http (a phone on
 * the home network) every press would throw: there the same shape is made from `crypto.getRandomValues`, which every
 * page has.
 */
export function newPressKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  // Version 4 and the RFC 9562 variant, as randomUUID's own.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
