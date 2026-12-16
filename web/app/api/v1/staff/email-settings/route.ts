import { emailSettingsRouteInputSchema, emailSettingsRouteOutputSchema, emptyInputSchema } from '@/contracts'
import { defineRoute } from '@/server/http/define-route'
import { adminActor } from '@/server/rules/admin/refusal'
import { getEmailSettings, setNewBookingEmails } from '@/server/rules/email/settings'

/** W104 (item 17): whether the club is emailed about each new private hire and event booking. Any active staff member. */
export const GET = defineRoute({ auth: 'staff', input: emptyInputSchema, output: emailSettingsRouteOutputSchema }, async ({ db, staff }) => getEmailSettings(db, adminActor(staff)))

/**
 * W104 (item 17): those emails on or off. Manage pricing, as the Pricing page's other settings, with an
 * `email_settings.set` audit row of who and which way. One switch: a press writes only what was pressed. Idempotent:
 * each press has its own key.
 */
export const POST = defineRoute({ auth: 'staff', input: emailSettingsRouteInputSchema, output: emailSettingsRouteOutputSchema, idempotent: true }, async ({ db, input, staff, requestId, idempotencyKey }) =>
  setNewBookingEmails(db, input.newBookingEmails, { actor: adminActor(staff), requestId, pressKey: idempotencyKey })
)
