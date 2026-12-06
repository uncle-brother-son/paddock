// W92e2 (the W92e report's 8.1; the lead's queue): the news ticks of the checkout ("Email me with news and offers",
// "Text me...") and of the sign-in popup's create, audited as the account's Preferences audits its switches
// (account-details.ts): one `customer.marketing_consent` or `customer.sms_consent` row for each consent a tick turned on,
// on the customer channel, the customer as actor, with how it was given (`checkout`, `sign_up`). A tick turns a consent
// on, never off; one already on writes nothing and no row.
//
// Each consent is its own guarded statement (`... WHERE <not on yet> RETURNING id`), never a CASE inside a wider
// UPDATE: Postgres checks the WHERE against the row's newest version (a change committed meanwhile included), so a row
// comes back only when this statement turned the consent on, and the audit row is written exactly then. Read under
// whatever lock the caller holds or none (T2 holds the customer's row only for a membership or a card).
import 'server-only'
import type { AuditEntry } from '@/server/audit'
import type { Tx } from '@/server/db'

/** The two ticks, as the checkout and sign-in give them: true only for a tick. */
export interface NewsTicks {
  emailNews: boolean
  textNews: boolean
}

export const NO_NEWS_TICKS: NewsTicks = { emailNews: false, textNews: false }

/** Email news and offers (`marketing_consent`) on, where it isn't. */
const EMAIL_NEWS_ON_SQL = 'UPDATE customers SET marketing_consent = true WHERE id = $1::uuid AND marketing_consent IS NOT TRUE RETURNING id'

/** Text messages on, stamped now, where no consent time is held (one held is kept, as Preferences keeps it while on). */
const TEXT_NEWS_ON_SQL = 'UPDATE customers SET sms_consent_at = now() WHERE id = $1::uuid AND sms_consent_at IS NULL RETURNING id'

/** Turns on each consent ticked that isn't on yet. Answers which ones this call turned on. */
export async function newsConsentsOn(tx: Tx, customerId: string, ticks: NewsTicks): Promise<NewsTicks> {
  const emailNews = ticks.emailNews && (await tx.query<{ id: string }>(EMAIL_NEWS_ON_SQL, [customerId])).length > 0
  const textNews = ticks.textNews && (await tx.query<{ id: string }>(TEXT_NEWS_ON_SQL, [customerId])).length > 0
  return { emailNews, textNews }
}

/**
 * One audit row for each consent turned on (`on`), worded as Preferences words its own: `customer.marketing_consent`
 * {marketingConsent: true}, `customer.sms_consent` {smsConsent: true}, with `how`, and the order a checkout's came with.
 */
export function newsConsentEntries(customerId: string, requestId: string, on: NewsTicks, how: 'checkout' | 'sign_up', orderId: string | null = null): AuditEntry[] {
  const entry = (action: string, details: Record<string, boolean>): AuditEntry => ({
    actorType: 'customer',
    actorId: customerId,
    action,
    entityType: 'customer',
    entityId: customerId,
    requestId,
    details: { channel: 'customer', how, ...details, ...(orderId ? { orderId } : {}) },
  })
  return [
    ...(on.emailNews ? [entry('customer.marketing_consent', { marketingConsent: true })] : []),
    ...(on.textNews ? [entry('customer.sms_consent', { smsConsent: true })] : []),
  ]
}
