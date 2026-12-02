import { afterEach, describe, expect, it, vi } from 'vitest'
import { orderTokenKey, takeOrderToken, takeWaiverLink, WAIVER_LINK_KEY } from '@/lib/confirmation/link'
import { confirmationAddress, receiptAddress, WAIVER_ADDRESS } from '@/lib/routes/checkout'
import { LINK_TOKEN_PATTERN, linkSigningSecret, linkTokenFits, ORDER_TOKEN_DAYS, orderTokenFits, signLinkToken, signOrderToken, signWaiverLink, signWaiverLinkWith, WAIVER_TOKEN_DAYS, waiverLinkFits } from './link-token'

// Brief W89c (W89a plan L11, section 7): the order's link token, signed and never stored. It fits its own scope and
// order until it ends, and nothing else; without a secret of 32 characters nothing is signed and nothing fits.

const SECRET = 'w89c-a-secret-of-at-least-thirty-two-characters'
const NOW = Date.UTC(2026, 10, 30, 12)
const ORDER = '10000000-0000-4000-8000-000000000001'
const OTHER = '10000000-0000-4000-8000-000000000002'
const DAY_MS = 86_400_000

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("the order's link token (W89c)", () => {
  it('fits its own scope and order until it ends (400 days), and no other order, scope or secret', async () => {
    const token = await signLinkToken('order', ORDER, ORDER_TOKEN_DAYS, SECRET, NOW)
    expect(token).toMatch(/^v1\.\d{10}\.[A-Za-z0-9_-]{43}$/)
    expect(await linkTokenFits('order', ORDER, token, SECRET, NOW)).toBe(true)
    expect(await linkTokenFits('order', ORDER, token, SECRET, NOW + ORDER_TOKEN_DAYS * DAY_MS - 1_000)).toBe(true)
    expect(await linkTokenFits('order', ORDER, token, SECRET, NOW + ORDER_TOKEN_DAYS * DAY_MS)).toBe(false)
    expect(await linkTokenFits('order', OTHER, token, SECRET, NOW)).toBe(false)
    expect(await linkTokenFits('waiver', ORDER, token, SECRET, NOW)).toBe(false)
    expect(await linkTokenFits('order', ORDER, token, `${SECRET}x`, NOW)).toBe(false)
  })

  it('a changed token never fits: its end moved, its signature changed, cut, lengthened, or not one at all', async () => {
    const token = await signLinkToken('order', ORDER, 1, SECRET, NOW)
    const [version, ends, signature] = token.split('.') as [string, string, string]
    const later = `${version}.${Number(ends) + 86_400}.${signature}`
    // The first character carries six bits of the signature (the last carries padding a decoder may ignore).
    const changed = `${version}.${ends}.${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`
    for (const bad of [later, changed, token.slice(0, -1), `${token}A`, '', 'v1..', 'nonsense', token.replace('v1.', 'v2.')]) {
      expect(await linkTokenFits('order', ORDER, bad, SECRET, NOW), bad).toBe(false)
    }
  })

  it('needs LINK_SIGNING_SECRET of 32 characters or more: without one nothing is signed and nothing fits', async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', 'too-short')
    expect(linkSigningSecret()).toBeNull()
    expect(await signOrderToken(ORDER, NOW)).toBeNull()
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    const token = (await signOrderToken(ORDER, NOW)) as string
    expect([await orderTokenFits(ORDER, token, NOW), await orderTokenFits(OTHER, token, NOW)]).toEqual([true, false])
    vi.stubEnv('LINK_SIGNING_SECRET', '')
    expect(await orderTokenFits(ORDER, token, NOW)).toBe(false)
  })

  it('its shape is what the request log takes out (log.ts)', async () => {
    const token = await signLinkToken('order', ORDER, ORDER_TOKEN_DAYS, SECRET, NOW)
    expect(`before ${token} after`.replace(LINK_TOKEN_PATTERN, '[token]')).toBe('before [token] after')
  })
})

describe("a guest's waiver link (W89e; W89a plan L11, WQ135)", () => {
  const GUEST_ROW = '20000000-0000-4000-8000-0000000000a1'
  const ATTENDEE_ROW = '20000000-0000-4000-8000-0000000000b2'

  it('opens its own row for 400 days (a signed view at 399 days, refused at 401), and no other row or kind', async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    const link = (await signWaiverLink('guest', GUEST_ROW, NOW)) as string
    expect(link).toMatch(/^guest\.20000000-0000-4000-8000-0000000000a1\.v1\.\d{10}\.[A-Za-z0-9_-]{43}$/)
    expect(await waiverLinkFits(link, NOW)).toEqual({ kind: 'guest', rowId: GUEST_ROW })
    expect(await waiverLinkFits(link, NOW + 399 * DAY_MS)).toEqual({ kind: 'guest', rowId: GUEST_ROW })
    expect(await waiverLinkFits(link, NOW + WAIVER_TOKEN_DAYS * DAY_MS)).toBeNull()
    expect(await waiverLinkFits(link, NOW + 401 * DAY_MS)).toBeNull()
    const token = link.slice(`guest.${GUEST_ROW}.`.length)
    // The same signature put on another row, or on the other kind, opens nothing.
    expect(await waiverLinkFits(`guest.${ATTENDEE_ROW}.${token}`, NOW)).toBeNull()
    expect(await waiverLinkFits(`attendee.${GUEST_ROW}.${token}`, NOW)).toBeNull()
    // An order's token for the same id is not a waiver's.
    expect(await waiverLinkFits(`guest.${GUEST_ROW}.${await signLinkToken('order', GUEST_ROW, 400, SECRET, NOW)}`, NOW)).toBeNull()
    const attendee = (await signWaiverLink('attendee', ATTENDEE_ROW, NOW)) as string
    expect(await waiverLinkFits(attendee, NOW)).toEqual({ kind: 'attendee', rowId: ATTENDEE_ROW })
  })

  it('a changed or malformed link never fits; without the secret nothing is signed or fits', async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    const link = (await signWaiverLink('guest', GUEST_ROW, NOW)) as string
    const signature = link.slice(-43)
    const changed = `${link.slice(0, -43)}${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`
    for (const bad of [changed, link.slice(0, -1), `${link}A`, link.replace('guest.', 'host.'), link.toUpperCase(), '', `${GUEST_ROW}.${link}`]) {
      expect(await waiverLinkFits(bad, NOW), bad).toBeNull()
    }
    vi.stubEnv('LINK_SIGNING_SECRET', '')
    expect(await signWaiverLink('guest', GUEST_ROW, NOW)).toBeNull()
    expect(await waiverLinkFits(link, NOW)).toBeNull()
  })

  it('the log takes its signature out, leaving only the kind and the row (log.ts)', async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    const link = (await signWaiverLink('attendee', ATTENDEE_ROW, NOW)) as string
    expect(`sign ${link} now`.replace(LINK_TOKEN_PATTERN, '[token]')).toBe(`sign attendee.${ATTENDEE_ROW}.[token] now`)
  })
})

// Brief W90d1: a link signed here reaches a route only through a page, which reads it off the address first
// (lib/confirmation/link.ts). The waiver page took a link of three parts between dots; a waiver link is five (its token
// has two dots of its own: `v1.<when it ends>.<signature>`), so it took none the Worker ever signed and showed "This
// link is no longer valid" without asking. Every test and story of the page had a made-up link of three parts. Here
// the links are the signer's own, written into an address as the emails write them (rules/email/compose.ts) and read
// by the pages' own reader: whatever is signed here must be what the page takes, whole, and what a route then opens.
describe('a link signed here is the link its page takes off the address (W90d1)', () => {
  const ROW = '20000000-0000-4000-8000-0000000000c3'
  const SITE = 'https://paddock.test'

  /** A browser's window opened at `address`, as far as lib/confirmation/link.ts uses it. */
  function opened(address: string) {
    const url = new URL(address)
    const kept = new Map<string, string>()
    const location = { pathname: url.pathname, search: url.search, hash: url.hash }
    vi.stubGlobal('window', {
      location,
      // The address written back without what followed `#`.
      history: { state: null, replaceState: () => void (location.hash = '') },
      sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
    })
    return { location, kept }
  }

  it.each(['guest', 'attendee'] as const)('a waiver link (%s), as its email writes it: taken whole, off the address, kept in the tab, and it opens its row', async (kind) => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    // The emails' signer (compose.ts) and the one that reads the secret itself make the same link.
    const link = await signWaiverLinkWith(kind, ROW, SECRET, NOW)
    expect(await signWaiverLink(kind, ROW, NOW)).toBe(link)
    const page = opened(`${SITE}${WAIVER_ADDRESS}#${link}`)
    const taken = takeWaiverLink()
    expect(taken).toBe(link)
    expect(page.location.hash).toBe('')
    expect(page.kept.get(WAIVER_LINK_KEY)).toBe(link)
    expect(await waiverLinkFits(taken as string, NOW)).toEqual({ kind, rowId: ROW })
  })

  it("an order's token, as its email and the checkout write it (`#token=`): taken whole, and it opens its order", async () => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    const token = (await signOrderToken(ORDER, NOW)) as string
    // The email's View your order and Download receipt (compose.ts), and the checkout's own way to the page.
    for (const address of [`${SITE}/checkout/confirmation/${ORDER}#token=${token}`, `${SITE}${receiptAddress(ORDER)}#token=${token}`, `${SITE}${confirmationAddress(ORDER, token)}`]) {
      const page = opened(address)
      const taken = takeOrderToken(ORDER)
      expect(taken, address).toBe(token)
      expect(page.location.hash).toBe('')
      expect(page.kept.get(orderTokenKey(ORDER))).toBe(token)
      expect(await orderTokenFits(ORDER, taken as string, NOW)).toBe(true)
    }
  })
})
