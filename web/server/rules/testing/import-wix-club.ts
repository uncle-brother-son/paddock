import type { Db } from '@/server/db'
import { fixtures, insert } from './database'

// The club the Wix import's tests run on (import-wix.test.ts, and the top-up's, W125).

/** What the club has before the import: its plans, passes, services, bands, and sessions at the rehearsal's times but one. */
export async function club(db: Db): Promise<void> {
  const band = await fixtures.band(db, { price: '20.00' })
  for (const day of [0, 1, 2, 3, 4, 5, 6]) await insert(db, 'band_rules', { band_id: band, day_of_week: day, from_time: '00:00', to_time: '24:00' })
  await fixtures.plan(db, { name: 'Foal - All-Access', level: 'all_access', sessions_included: 4, addons_included: 1, price_monthly: '59.00' })
  await fixtures.plan(db, { name: 'Yearling - All-Access', level: 'all_access', sessions_included: 8, addons_included: 2, price_monthly: '105.00' })
  await fixtures.plan(db, { name: 'Champion - All-Access', level: 'all_access', is_unlimited: true, addons_included: 4, price_monthly: '149.00' })
  await fixtures.passType(db, { name: '5 Session - All-Access', sessions_included: 5 })
  await fixtures.passType(db, { name: '10 Session - All-Access', sessions_included: 10 })
  const open = await fixtures.serviceType(db, { name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6 })
  const hire = await fixtures.serviceType(db, { name: 'Contrast Therapy - Private 60 min', booking_type: 'private', duration: 60, capacity: 10 })
  await insert(db, 'service_type_price_tiers', { service_type_id: hire, band_id: band, min_people: 1, max_people: 2, price: '90.00' })
  for (const at of ['2027-01-12 11:30', '2027-01-14 08:15', '2027-01-15 18:15']) await fixtures.session(db, { service_type_id: open, start_time: `${at}:00+00`, end_time: `${at.replace(/(\d\d):/, (_, hour: string) => `${String(Number(hour) + 1).padStart(2, '0')}:`)}:00+00`, capacity: 6 })
  await fixtures.session(db, { service_type_id: hire, start_time: '2027-01-14 14:45:00+00', end_time: '2027-01-14 15:45:00+00', type: 'private', capacity: 10 })
  // W114: the club's Saturday 16 January morning, which the rehearsal's 90-minute private hire at 10:00 runs into, and the
  // time 3 January's 17:00 moves to.
  const long = await fixtures.serviceType(db, { name: 'Contrast Therapy - Private 120 min', booking_type: 'private', duration: 120, capacity: 10 })
  for (const at of ['09:30', '10:45']) {
    const end = at === '09:30' ? '10:30' : '11:45'
    await fixtures.session(db, { service_type_id: open, start_time: `2027-01-16 ${at}:00+00`, end_time: `2027-01-16 ${end}:00+00`, capacity: 6 })
    await fixtures.session(db, { service_type_id: hire, start_time: `2027-01-16 ${at}:00+00`, end_time: `2027-01-16 ${end}:00+00`, type: 'private', capacity: 10 })
  }
  await fixtures.session(db, { service_type_id: long, start_time: '2027-01-16 09:30:00+00', end_time: '2027-01-16 11:30:00+00', type: 'private', capacity: 10 })
  await fixtures.session(db, { service_type_id: open, start_time: '2027-01-16 12:00:00+00', end_time: '2027-01-16 13:00:00+00', capacity: 6 })
  await fixtures.session(db, { service_type_id: open, start_time: '2027-01-03 17:30:00+00', end_time: '2027-01-03 18:30:00+00', capacity: 6 })
}
