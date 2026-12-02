import { orderViewOutputSchema, waiverViewOutputSchema, type OrderViewOutput, type WaiverViewOutput } from '@/contracts/order-view'

// W90c: what the confirmation page, the receipt and a guest's waiver page ask the Worker (W89e's routes), from the
// browser, never cached:
//  - the order: signed in, `GET /api/v1/customer/orders/:orderId` with the login's token; by a link, `POST /api/v1/shop/
//    orders/:orderId/view` with the link's token in the BODY;
//  - the waiver: `POST /api/v1/shop/waivers/view` and `/sign`, the link in the BODY.
// A link or its token is never part of an address here (lib/confirmation/link.ts): an address is what a server, a
// proxy and a log keep. lib/confirmation/confirmation.test.ts holds that.

export const ORDER_VIEW_ADDRESS = {
  customer: (orderId: string): string => `/api/v1/customer/orders/${encodeURIComponent(orderId)}`,
  guest: (orderId: string): string => `/api/v1/shop/orders/${encodeURIComponent(orderId)}/view`,
} as const
export const WAIVER_VIEW_ADDRESS = '/api/v1/shop/waivers/view'
export const WAIVER_SIGN_ADDRESS = '/api/v1/shop/waivers/sign'

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

/** A refusal's words and its reason, when the Worker gave them (`{ ok: false, error: { message, details } }`). */
function refusalOf(body: unknown): { message: string; reason: string | null } | null {
  const error = isFields(body) && isFields(body.error) ? body.error : null
  if (!error || !isText(error.message)) return null
  const details = isFields(error.details) ? error.details : null
  return { message: details && isText(details.message) ? details.message : error.message, reason: details && isText(details.reason) ? details.reason : null }
}

/**
 * What an order read came to: the Worker's answer; not found, in its own words (someone else's order, a link that
 * doesn't fit, an order undone); a login the Worker won't take; or no answer the page can read.
 */
export type OrderRead = { kind: 'answer'; answer: OrderViewOutput } | { kind: 'not_found'; message: string | null } | { kind: 'signed_out' } | { kind: 'fault' }

/** Who asks: a signed-in customer by their login, or anyone by the order's link token. */
export type OrderAsk = { orderId: string } & ({ by: 'login'; login: string } | { by: 'link'; token: string })

export type AskOrder = (ask: OrderAsk) => Promise<OrderRead>

export const askOrder: AskOrder = async (ask) => {
  try {
    const response =
      ask.by === 'login'
        ? await fetch(ORDER_VIEW_ADDRESS.customer(ask.orderId), { cache: 'no-store', headers: { authorization: `Bearer ${ask.login}` } })
        : await fetch(ORDER_VIEW_ADDRESS.guest(ask.orderId), { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ask.token }) })
    const body = await bodyOf(response)
    if (isFields(body) && body.ok === true) {
      const answer = orderViewOutputSchema.safeParse(body.data)
      return answer.success ? { kind: 'answer', answer: answer.data } : { kind: 'fault' }
    }
    if (response.status === 404) return { kind: 'not_found', message: refusalOf(body)?.message ?? null }
    // An id that is no order's (the route layer's own refusal of the input) is no order either.
    if (response.status === 400 || response.status === 422) return { kind: 'not_found', message: null }
    if (ask.by === 'login' && (response.status === 401 || response.status === 403)) return { kind: 'signed_out' }
    return { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}

/** What a waiver read came to: the page as the Worker gives it, or no answer the page can read. */
export type WaiverRead = { kind: 'answer'; view: WaiverViewOutput } | { kind: 'fault' }

export type AskWaiver = (link: string) => Promise<WaiverRead>

export const askWaiver: AskWaiver = async (link) => {
  try {
    const response = await fetch(WAIVER_VIEW_ADDRESS, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })
    const body = await bodyOf(response)
    if (!isFields(body) || body.ok !== true) return { kind: 'fault' }
    const view = waiverViewOutputSchema.safeParse(body.data)
    return view.success ? { kind: 'answer', view: view.data } : { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}

/**
 * What Sign came to: the page again (signed, or as it now is); refused with nothing written, in the Worker's words
 * (`waiver_changed`: the waiver's date has moved since the page drew it; `waiver_unavailable`: it couldn't be read just
 * now, or the page has no Last updated date;
 * `details_needed`); or no answer the page can read, which says nothing of whether it was signed.
 */
export type WaiverSigned = { kind: 'answer'; view: WaiverViewOutput } | { kind: 'refused'; reason: string | null; message: string } | { kind: 'fault' }

/**
 * `version`: the Health & Safety page's Last updated date as this page drew it (W90c2, WQ157: "2026-10-20");
 * `eventVersion`: the read's own, for an event with its own waiver. W90d4 (WQ178): `version` is null when the page
 * showed no Health & Safety waiver (an event that asks only its own), and is sent as null: the Worker is told what was
 * shown, and nothing that wasn't.
 */
export type SignAsk = { link: string; version: string | null; eventVersion: string | null }

export type SignWaiver = (ask: SignAsk) => Promise<WaiverSigned>

export const signWaiver: SignWaiver = async ({ link, version, eventVersion }) => {
  try {
    const response = await fetch(WAIVER_SIGN_ADDRESS, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link, agreed: true, version, ...(eventVersion === null ? {} : { eventVersion }) }),
    })
    const body = await bodyOf(response)
    if (isFields(body) && body.ok === true) {
      const view = waiverViewOutputSchema.safeParse(body.data)
      return view.success ? { kind: 'answer', view: view.data } : { kind: 'fault' }
    }
    const refusal = refusalOf(body)
    // A refusal in the guest's words: any below a fault, and one that names its reason whatever its status.
    if (refusal && (response.status < 500 || refusal.reason !== null)) return { kind: 'refused', reason: refusal.reason, message: refusal.message }
    return { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}
