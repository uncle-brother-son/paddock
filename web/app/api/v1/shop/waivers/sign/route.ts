import { waiverSignInputSchema, waiverViewOutputSchema } from '@/contracts'
import { sendOwedEmailsNow } from '@/server/email/resend'
import { defineRoute } from '@/server/http/define-route'
import { waiverLinkFits } from '@/server/http/link-token'
import { readHealthAndSafetyVersion } from '@/server/rules/orders/waiver-version'
import { NO_LONGER_VALID, signGuestWaiver } from '@/server/rules/waivers/guest-waiver'

/**
 * Brief W89e (W89a plan 6.3, L11; WQ94, WQ135): SIGN WAIVER on a guest's waiver page, the tick given (`agreed: true`).
 * It signs only the one row its link opens (method `email_link`, the Health & Safety page's version now, the time), and
 * only while the booking is live and before its session or event ends. A public write with no press key
 * (server/api-allowlist.test.ts names it and its guard): safe twice by what it does, since a signed waiver keeps how and
 * when it was signed. A link that doesn't fit writes nothing and answers "no longer valid".
 * W89f: the versions the page showed must be the versions now (else `waiver_changed`, nothing signed); a waiver signed
 * here owes the guest their signed copy, which is sent now (the 5-minute schedule sends it if this can't).
 */
export const POST = defineRoute({ auth: 'public', input: waiverSignInputSchema, output: waiverViewOutputSchema }, async ({ db, input, requestId }) => {
  const row = await waiverLinkFits(input.link)
  if (!row) return NO_LONGER_VALID
  const page = await signGuestWaiver(db, row, { waiverVersion: () => readHealthAndSafetyVersion(), requestId, pageVersion: input.version, pageEventVersion: input.eventVersion })
  await sendOwedEmailsNow(db, { key: `guest_waiver_signed:${row.rowId}` })
  return page
})
