import { customerDetailsOutputSchema, type CustomerDetailsOutput } from '@/contracts/checkout'
import { checkoutEmailOutputSchema } from '@/contracts/website-order'

// W90a: the checkout's own two reads from the browser, beside the checkout quote (W86e's bag quote in `mode:
// 'checkout'`, lib/shop/bag-quote.ts). Never cached; nothing here works anything out.
//  - the signed-in customer's details (W89b: `GET /api/v1/customer/details`, with the login's token), shown in the
//    fields the account already holds, disabled, and never sent back;
//  - the email check (W89c, WQ140: `POST /api/v1/shop/checkout/email`, Turnstile's `email` token in its header):
//    whether a guest's email already has an account, so Contact asks for the emailed code in place.

export const DETAILS_ADDRESS = '/api/v1/customer/details'
export const EMAIL_CHECK_ADDRESS = '/api/v1/shop/checkout/email'
/**
 * W90b: the website's two order routes (W89c): the signed-in customer's (their login's token is who) and a guest's
 * (always a new email, WQ140). Each has its settle beneath it, by the order's id.
 */
export const ORDER_ADDRESS = { customer: '/api/v1/customer/orders', guest: '/api/v1/shop/orders' } as const
export const settleAddress = (guest: boolean, orderId: string): string => `${guest ? ORDER_ADDRESS.guest : ORDER_ADDRESS.customer}/${encodeURIComponent(orderId)}/settle`
/** The header the Worker reads Turnstile's token from (server/http/turnstile.ts). */
export const TURNSTILE_HEADER = 'turnstile-token'

export type CustomerDetails = CustomerDetailsOutput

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

/** How the page asks for the customer's details: the route, or a story's own answer. Null: none to show. */
export type AskDetails = (token: string) => Promise<CustomerDetails | null>

export const askDetails: AskDetails = async (token) => {
  try {
    const response = await fetch(DETAILS_ADDRESS, { cache: 'no-store', headers: { authorization: `Bearer ${token}` } })
    const body = await bodyOf(response)
    if (!isFields(body) || body.ok !== true) return null
    const details = customerDetailsOutputSchema.safeParse(body.data)
    return details.success ? details.data : null
  } catch {
    return null
  }
}

/**
 * What the email check came to: on file or not; refused in the Worker's words (`switched_off`, `too_many_tries`,
 * `security_check`, `details_needed`); or no answer at all.
 */
export type EmailCheck = { kind: 'answer'; onFile: boolean } | { kind: 'refused'; reason: string | null; message: string } | { kind: 'fault' }

export type AskEmail = (email: string, turnstileToken: string) => Promise<EmailCheck>

export const askEmailOnFile: AskEmail = async (email, turnstileToken) => {
  try {
    const response = await fetch(EMAIL_CHECK_ADDRESS, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', [TURNSTILE_HEADER]: turnstileToken },
      body: JSON.stringify({ email: email.trim() }),
    })
    const body = await bodyOf(response)
    if (isFields(body) && body.ok === true) {
      const answer = checkoutEmailOutputSchema.safeParse(body.data)
      return answer.success ? { kind: 'answer', onFile: answer.data.onFile } : { kind: 'fault' }
    }
    const error = isFields(body) && isFields(body.error) ? body.error : null
    const details = error && isFields(error.details) ? error.details : null
    // A refusal in the customer's words: any below a fault, and one that names its reason whatever its status (the
    // switch off is ORDER_PATH_OFF, 501, with its words: "Checkout isn't open at the moment...").
    if (error && isText(error.message) && (response.status < 500 || (details && isText(details.reason)))) {
      return { kind: 'refused', reason: details && isText(details.reason) ? details.reason : null, message: details && isText(details.message) ? details.message : error.message }
    }
    return { kind: 'fault' }
  } catch {
    return { kind: 'fault' }
  }
}
