import { emptyInputSchema, stuckEmailsOutputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { listStuckEmails } from '@/server/rules/customer/email-stuck'

/**
 * W92j2 (WQ246, the W92j review's S1): getStuckEmails, Overview's "Needs attention: sign-ins": every customer whose email
 * change is stuck (their sign-in has an address their record can't take, or a sign-in was turned away because the record
 * with its address is linked to another sign-in), with the address the sign-in has, the one the record has and whose
 * record holds it, longest waiting first, until the record and the sign-in agree again (server/rules/customer/
 * email-stuck.ts). A read. Any active staff member.
 */
export const GET = defineRoute({ auth: 'staff', input: emptyInputSchema, output: stuckEmailsOutputSchema }, async ({ db }) => listStuckEmails(db))
