// Brief W89c2 (W89c review S2): on the website's routes (`public` and `customer`), the route layer's own refusals carry
// the website's reasons and words (contracts/website-order.ts, server/rules/orders/website-words.ts), never the staff
// sentences: CONFLICT (a press with the key still running, or `key_stuck`), IDEMPOTENCY_MISMATCH and VALIDATION. Only
// what defineRoute refuses before the handler runs comes here; a handler's own refusals are in its words already. Staff
// routes are unchanged.
import 'server-only'
import type { WebsiteOrderRefusalDetails } from '@/contracts'
import { fieldWords } from '@/server/rules/orders/checkout-words'
import { ROUTE_DETAILS_WORDS, WEBSITE_WORDS } from '@/server/rules/orders/website-words'
import { ApiError } from './errors'

type Issue = { field: string; message: string }

/** The fields a zod refusal names (validationError's `issues`), in the checkout's words: each one is "not valid". */
function fieldsOf(details: unknown): NonNullable<WebsiteOrderRefusalDetails['fields']> {
  const issues = (details as { issues?: unknown } | undefined)?.issues
  if (!Array.isArray(issues)) return []
  return (issues as Issue[])
    .filter((issue) => typeof issue.field === 'string' && issue.field.length > 0)
    .map((issue) => ({ path: issue.field, reason: 'invalid', message: fieldWords('invalid', issue.field.slice(issue.field.lastIndexOf('.') + 1)) }))
}

/** The route layer's refusal, in the website's words; anything else as it is. */
export function inTheWebsitesWords(err: unknown): unknown {
  if (!(err instanceof ApiError)) return err
  const reason = (err.details as { reason?: unknown } | undefined)?.reason
  if (err.code === 'CONFLICT' && (reason === undefined || reason === 'key_stuck')) {
    const why = reason === 'key_stuck' ? 'key_stuck' : 'still_working'
    const details: WebsiteOrderRefusalDetails = { reason: why, message: WEBSITE_WORDS[why] }
    return new ApiError('CONFLICT', details.message, { details, logDetail: err.message })
  }
  if (err.code === 'IDEMPOTENCY_MISMATCH') {
    const details: WebsiteOrderRefusalDetails = { reason: 'refresh_needed', message: WEBSITE_WORDS.refresh_needed }
    return new ApiError('IDEMPOTENCY_MISMATCH', details.message, { details, logDetail: err.message })
  }
  if (err.code === 'VALIDATION' && reason === undefined) {
    const details: WebsiteOrderRefusalDetails = { reason: 'details_needed', message: ROUTE_DETAILS_WORDS, fields: fieldsOf(err.details) }
    // The first field named stays where it always was (`field`), as before.
    return new ApiError('VALIDATION', details.message, { ...(err.field !== undefined ? { field: err.field } : {}), details, logDetail: err.message })
  }
  return err
}
