// Brief W89c (W89a plan L11, section 7): a link that proves who may see or finish one website order, signed, not stored:
// HMAC-SHA256 with a Worker secret (LINK_SIGNING_SECRET), over its scope, the record's id and when it ends. W89c needs
// the order's (`order:<id>`, 400 days, so an email's "View your order" keeps working): a guest's settle and (W89e) the
// order read take it. W89e adds the waivers' (`waiver:<guest|attendee>:<row id>`, below). A token is never logged (log.ts redacts
// its shape) and goes in a request's body, never its address.
import 'server-only'

/** Its shape: `v1.<the second it ends>.<the signature, base64url>`. */
export const LINK_TOKEN_PATTERN = /\bv1\.\d{9,12}\.[A-Za-z0-9_-]{43}\b/g

/** An order's link lasts 400 days (W89a plan L11). */
export const ORDER_TOKEN_DAYS = 400

const encoder = new TextEncoder()

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4))
    return Uint8Array.from(plain, (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

/**
 * W90d2 (W90d1 noticed 1): the one reader of the signing secret, whoever holds it: a route (`process.env`, below) or
 * the emails (the Worker's own env, server/email/resend.ts). Trimmed, then 32 characters or more; anything else is no
 * secret. The two once read it apart (the emails trimmed it, the routes took it as stored), so a secret stored with a
 * space or a new line at an end would have signed every email's link with a key no route checked against.
 */
export const readLinkSecret = (stored: string | null | undefined): string | null => {
  const secret = stored?.trim() ?? ''
  return secret.length >= 32 ? secret : null
}

/** The secret: unset, nothing can be signed or checked (the guest's order is refused before anything is written). */
export const linkSigningSecret = (): string | null => readLinkSecret(process.env.LINK_SIGNING_SECRET)

async function keyOf(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

/**
 * W92o (L-A12): the 32 bytes the secret signs `text` with, for a thing that is not a link: the six digits a customer
 * closes their account with, and the stored hash of them (customer/close-code.ts). Each use starts its text with a name
 * of its own, and a link's text starts with its scope, so nothing signed for one is ever good for another.
 */
export async function signedBytes(secret: string, text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await keyOf(secret), encoder.encode(text)))
}

const signedText = (scope: string, id: string, endsAt: number): string => `${scope}:${id}:${endsAt}`

/** A token for `scope` and `id`, ending `days` from `now` (ms). */
export async function signLinkToken(scope: string, id: string, days: number, secret: string, now: number = Date.now()): Promise<string> {
  const endsAt = Math.floor(now / 1000) + days * 86_400
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await keyOf(secret), encoder.encode(signedText(scope, id, endsAt))))
  return `v1.${endsAt}.${base64url(signature)}`
}

/**
 * Whether `token` is this scope's and id's, and hasn't ended. The signature is checked by WebCrypto's own verify, which
 * compares in constant time; a token for another id, a changed one, an ended one, or another scope's is false.
 */
export async function linkTokenFits(scope: string, id: string, token: string, secret: string, now: number = Date.now()): Promise<boolean> {
  const parts = /^v1\.(\d{9,12})\.([A-Za-z0-9_-]{43})$/.exec(token)
  if (!parts) return false
  const endsAt = Number(parts[1])
  if (!Number.isSafeInteger(endsAt) || endsAt * 1000 <= now) return false
  const signature = fromBase64url(parts[2] as string)
  if (!signature || signature.length !== 32) return false
  return crypto.subtle.verify('HMAC', await keyOf(secret), signature, encoder.encode(signedText(scope, id, endsAt)))
}

/** An order's token (`order:<id>`), or null when the secret isn't set. */
export async function signOrderToken(orderId: string, now?: number): Promise<string | null> {
  const secret = linkSigningSecret()
  return secret ? signLinkToken('order', orderId, ORDER_TOKEN_DAYS, secret, now) : null
}

/** Whether `token` opens this order (false when the secret isn't set). */
export async function orderTokenFits(orderId: string, token: string, now?: number): Promise<boolean> {
  const secret = linkSigningSecret()
  return secret ? linkTokenFits('order', orderId, token, secret, now) : false
}

// Brief W89e (W89a plan L11, 6.3; WQ135): a guest's waiver link, one per row: a session guest's place
// (`booking_guests`) or an event attendee's (`event_attendees`), signed over `waiver:<guest|attendee>:<row id>`. It
// lasts 400 days from when it is made, so the signed copy's "view the waiver you signed" keeps working (WQ135); signing
// itself is allowed only while the booking is live and before its session or event ends, which the database decides
// (waivers/guest-waiver.ts), never the token. The link names its row, so the whole of it is one string for the page's
// address: `<guest|attendee>.<row id>.<the token>`, after `#` (`/waiver#<link>`; W90b2, the W90b review's S5: what
// follows `#` stays in the browser, so it is in no request line, Referer or stored request log). The token part has the
// order token's shape, so the log's redaction (log.ts) takes it out wherever the link is written.

/** Which row a waiver link is for. */
export type WaiverLinkKind = 'guest' | 'attendee'

/** A waiver link lasts 400 days (WQ135). */
export const WAIVER_TOKEN_DAYS = 400

const WAIVER_LINK = /^(guest|attendee)\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(v1\.\d{9,12}\.[A-Za-z0-9_-]{43})$/

/** The waiver link for one row, or null when the secret isn't set. */
export async function signWaiverLink(kind: WaiverLinkKind, rowId: string, now?: number): Promise<string | null> {
  const secret = linkSigningSecret()
  return secret ? signWaiverLinkWith(kind, rowId, secret, now) : null
}

/**
 * W89f: the same link with the secret given, for the emails: the 5-minute schedule has no process.env (OpenNext fills
 * it only for requests), so it passes the Worker's secret from its own env.
 */
export async function signWaiverLinkWith(kind: WaiverLinkKind, rowId: string, secret: string, now?: number): Promise<string> {
  const id = rowId.toLowerCase()
  return `${kind}.${id}.${await signLinkToken(`waiver:${kind}`, id, WAIVER_TOKEN_DAYS, secret, now)}`
}

// Brief W92p (WQ261): a guest's "Don't send me reminders" link, one per place as a waiver link is, signed over
// `reminders:<guest|attendee>:<row id>` (its own scope, so a waiver link never stops reminders and this never opens a
// waiver), 400 days. The page's address: `/reminders/stop#<guest|attendee>.<row id>.<the token>`.

/** A reminders link lasts as long as a waiver link. */
export const REMINDERS_TOKEN_DAYS = 400

/** The "Don't send me reminders" link for one place, with the secret given (the emails pass the Worker's own). */
export async function signRemindersLinkWith(kind: WaiverLinkKind, rowId: string, secret: string, now?: number): Promise<string> {
  const id = rowId.toLowerCase()
  return `${kind}.${id}.${await signLinkToken(`reminders:${kind}`, id, REMINDERS_TOKEN_DAYS, secret, now)}`
}

/** The place a reminders link is for, or null, as `waiverLinkFits` answers for a waiver link. */
export async function remindersLinkFits(link: string, now?: number): Promise<{ kind: WaiverLinkKind; rowId: string } | null> {
  const secret = linkSigningSecret()
  const parts = WAIVER_LINK.exec(link)
  if (!secret || !parts) return null
  const kind = parts[1] as WaiverLinkKind
  const rowId = parts[2] as string
  return (await linkTokenFits(`reminders:${kind}`, rowId, parts[3] as string, secret, now)) ? { kind, rowId } : null
}

/**
 * The row a waiver link opens, or null: not a link's shape, signed for another row or kind, changed, ended (400 days),
 * or the secret isn't set. The signature is checked by linkTokenFits (WebCrypto's verify: constant time).
 */
export async function waiverLinkFits(link: string, now?: number): Promise<{ kind: WaiverLinkKind; rowId: string } | null> {
  const secret = linkSigningSecret()
  const parts = WAIVER_LINK.exec(link)
  if (!secret || !parts) return null
  const kind = parts[1] as WaiverLinkKind
  const rowId = parts[2] as string
  return (await linkTokenFits(`waiver:${kind}`, rowId, parts[3] as string, secret, now)) ? { kind, rowId } : null
}
