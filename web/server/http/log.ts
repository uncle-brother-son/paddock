import 'server-only'
import { LINK_TOKEN_PATTERN } from './link-token'

export interface RequestLogEntry {
  event: 'api_request'
  requestId: string
  route: string
  method: string
  /** "staff:<id>", "customer:<id>", "public", or null if authentication failed. */
  actor: string | null
  status: number
  durationMs: number
  errorCode: string | null
  /** INTERNAL failures only: the real error, redacted. */
  errorDetail?: string
}

const MAX_DETAIL_LENGTH = 500

/** Error text can quote the values involved, so take out anything personal or secret. */
export function redactForLog(text: string): string {
  return text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?/g, '[token]')
    // W89c (W89a plan 7): an order's (later a waiver's) signed link token (link-token.ts), and a PaymentIntent's client
    // secret, which the website's stored order answer carries for a while (Stripe asks that it isn't kept or logged).
    .replace(LINK_TOKEN_PATTERN, '[token]')
    .replace(/\bpi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g, '[secret]')
    // W89d (W89a plan L10): and a SetupIntent's, which a membership's stored order answer carries the same way.
    .replace(/\bseti_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g, '[secret]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [token]')
    .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[^\s@"'<>()]+/g, '[email]')
    .replace(/\b(?:\d[ -]?){12,19}\b/g, '[number]')
    .slice(0, MAX_DETAIL_LENGTH)
}

/** One JSON line per request. Wrangler observability keeps these. */
export function writeRequestLog(entry: RequestLogEntry): void {
  const line = JSON.stringify(entry)
  if (entry.status >= 500) console.error(line)
  else console.log(line)
}
