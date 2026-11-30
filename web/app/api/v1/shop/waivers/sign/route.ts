import { waiverSignInputSchema, waiverViewOutputSchema } from '@/contracts'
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
 */
export const POST = defineRoute({ auth: 'public', input: waiverSignInputSchema, output: waiverViewOutputSchema }, async ({ db, input, requestId }) => {
  const row = await waiverLinkFits(input.link)
  if (!row) return NO_LONGER_VALID
  return signGuestWaiver(db, row, { waiverVersion: () => readHealthAndSafetyVersion(), requestId })
})
