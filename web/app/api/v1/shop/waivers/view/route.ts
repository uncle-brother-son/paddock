import { waiverViewInputSchema, waiverViewOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { waiverLinkFits } from '@/server/http/link-token'
import { NO_LONGER_VALID, readWaiverView } from '@/server/rules/waivers/guest-waiver'

/**
 * Brief W89e (W89a plan 6.3, L11; WQ135): a guest's waiver page, opened by their own link (in the body, never the
 * address). A link that doesn't fit (changed, ended, another row's) is "no longer valid", as a passed or cancelled
 * booking is, so it never says which. A read: a POST only because the link is a body (server/api-allowlist.test.ts).
 */
export const POST = defineRoute({ auth: 'public', input: waiverViewInputSchema, output: waiverViewOutputSchema }, async ({ db, input }) => {
  const row = await waiverLinkFits(input.link)
  return row ? readWaiverView(db, row) : NO_LONGER_VALID
})
