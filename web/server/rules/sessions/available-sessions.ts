// Ported from backend/paddock/getAvailableSessions.ts.
import 'server-only'
import type { AvailableSessionRow, AvailableSessionsInput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { withinLondonDaysSql } from '@/server/rules/time/london-day-sql'

/**
 * W51 (W50 review L4): the day is the session's London day, read from the stored digits whatever the connection's
 * time zone (time/london-day-sql.ts). The old `s.start_time::date = $1::date` followed the connection's setting: the
 * same day only while the connection is on UTC.
 */
export const AVAILABLE_SESSIONS_SQL = `SELECT
       s.id,
       s.service_type_id,
       ${SESSION_NAME_SQL} AS service_type_name,
       st.booking_type,
       s.start_time,
       s.end_time,
       s.capacity,
       s.total_booked,
       (s.capacity - s.total_booked) AS available,
       s.status,
       s.blocked_reason,
       (s.start_time AT TIME ZONE 'UTC') <= (now() AT TIME ZONE 'Europe/London') AS started,
       sb.id AS band_id,
       sb.code AS band_code,
       sb.name AS band_name,
       sb.price AS band_price,
       s.band_overridden
     FROM sessions s
     JOIN service_types st ON st.id = s.service_type_id
     LEFT JOIN session_bands sb ON sb.id = s.band_id
     WHERE ${withinLondonDaysSql('s.start_time', '$1', '$1')}
       AND ($2::uuid IS NULL OR s.service_type_id = $3::uuid)
       AND NOT EXISTS (
         SELECT 1
         FROM sessions s2
         JOIN bookings b2 ON b2.session_id = s2.id AND b2.status = 'confirmed'
         WHERE s2.service_type_id != s.service_type_id
           AND s2.start_time < s.end_time
           AND s2.end_time > s.start_time
       )
     ORDER BY s.start_time, st.name, s.id`

/**
 * `started` compares start_time (London wall-clock labelled UTC) like for like against London
 * wall-clock now, never against raw now().
 */
export async function getAvailableSessions(db: Queryable, input: AvailableSessionsInput): Promise<AvailableSessionRow[]> {
  const { date, serviceTypeId } = input
  return db.query<AvailableSessionRow>(AVAILABLE_SESSIONS_SQL, [date, serviceTypeId ?? null, serviceTypeId ?? null])
}
