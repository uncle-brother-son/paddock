// Brief W104 item 17: whether the club is emailed about each new private hire and event booking, on the staff app's Pricing
// page. Manage pricing, as the other settings there. One switch (`email_settings.new_booking_emails`, migration 053), so it
// is a flag press (admin/flag.ts): it writes only what was pressed. Turned on again, the emails start from that moment
// (`new_booking_emails_from`): the bookings made while they were off are never emailed about.
import 'server-only'
import type { EmailSettingsRouteOutput } from '@/contracts'
import type { Db, Queryable } from '@/server/db'
import { flagWrite, type FlagWriteOptions } from '@/server/rules/admin/flag'
import { adminRead } from '@/server/rules/admin/read'
import { adminRefusal, type AdminActor } from '@/server/rules/admin/refusal'

const ACTION = 'email_settings.set'
export const EMAIL_SETTINGS_WORDS = {
  notSetUp: 'The email settings have not been set up yet: migration 053 has not been applied.',
} as const
const notSetUp = () => adminRefusal('CONFLICT', ACTION, 'not_set_up', EMAIL_SETTINGS_WORDS.notSetUp)

export async function getEmailSettings(db: Queryable, actor: AdminActor): Promise<EmailSettingsRouteOutput> {
  const [row] = await adminRead<{ new_booking_emails: boolean }>(db, { name: 'email_settings.get', needs: 'staff', sql: 'SELECT new_booking_emails FROM email_settings' }, { actor })
  if (!row) throw notSetUp()
  return { newBookingEmails: row.new_booking_emails }
}

/** The moment they start again moves only when they were off: pressing On twice loses nothing made in between. */
const SET_SQL = `
UPDATE email_settings
   SET new_booking_emails = $1::boolean, updated_at = now(),
       new_booking_emails_from = CASE WHEN $1::boolean AND NOT new_booking_emails THEN now() ELSE new_booking_emails_from END
 WHERE id
RETURNING new_booking_emails`

export async function setNewBookingEmails(db: Db, on: boolean, press: FlagWriteOptions): Promise<EmailSettingsRouteOutput> {
  const row = await flagWrite<{ new_booking_emails: boolean }>(
    db,
    {
      action: ACTION,
      needs: 'manage_pricing',
      channels: ['staff'],
      entity: { type: 'email_settings', id: 'email_settings' },
      statement: { sql: SET_SQL, params: [on] },
      refusal: () => Promise.resolve(notSetUp()),
    },
    press
  )
  return { newBookingEmails: row.new_booking_emails }
}
