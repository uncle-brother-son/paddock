import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { holdingAfter, outcomeOf, pressBy, sessionBlockedBy } from '@/server/rules/testing/admin-race'
import { insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { setSessionLabel, setSlotLabel, slotLabelQuote } from './admin'

// Brief W147: a weekly slot's label changed at the same moment as something else writes its sessions, on real Postgres, each on its
// own connection. The nightly job copies the slot's label to each session it makes, so without a lock both share a session could be
// made with the old label while the slot takes the new one, and keep it. Whichever is first, the other waits (on the bands' rows).

let pg: RealPostgres
let first: Db
let second: Db
let jo = ''
let contrast = ''
let slot = ''

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  jo = await insert(first, 'staff', { role: 'admin', first_name: 'Jo', last_name: 'Staff', email: 'w147-race@example.com', can_issue_refunds: true, can_manage_pricing: true })
  await insert(first, 'session_bands', { code: 'core', name: 'Core', price: '20.00' })
  contrast = await insert(first, 'service_types', { name: 'Contrast Therapy', booking_type: 'public', duration: 60, capacity: 6 })
}, 120_000)
afterAll(() => pg.stop())

/** One slot, "Silent", on the weekday 98 days from today, and the job a day short of it: its next run makes that one session. */
beforeEach(async () => {
  await first.query('DELETE FROM audit_log')
  await first.query('DELETE FROM sessions')
  await first.query('DELETE FROM service_type_schedule_slots')
  await pg.admin.unsafe("DELETE FROM public.sessions_made_up_to; INSERT INTO public.sessions_made_up_to (made_up_to) VALUES ((now() AT TIME ZONE 'Europe/London')::date + 97);")
  const [day] = await first.query<{ dow: number }>("SELECT EXTRACT(DOW FROM (now() AT TIME ZONE 'Europe/London')::date + 98)::int AS dow")
  slot = await insert(first, 'service_type_schedule_slots', { service_type_id: contrast, day_of_week: day?.dow as number, start_time: '19:00', label: 'Silent' })
})

const JOB = 'SELECT public.generate_upcoming_sessions() AS n'
const sessionLabels = async () => (await first.query<{ label: string | null }>('SELECT label FROM sessions ORDER BY start_time')).map((row) => row.label)
const seenFor = async (label: string) => {
  const { sessions, toChange, ownLabels } = await slotLabelQuote(first, slot, label, { actor: pressBy(jo).actor })
  return { sessions, toChange, ownLabels }
}

describe("W147: a slot's label changed while the nightly job runs", () => {
  it('the change first: the job waits for it, and the session it then makes has the new label', async () => {
    const held = holdingAfter(first, (sql) => sql.startsWith('UPDATE service_type_schedule_slots SET label'))
    const labelled = outcomeOf(setSlotLabel(held.db, slot, 'Quiet', await seenFor('Quiet'), pressBy(jo)))
    const holder = await held.holding
    const job = second.query<{ n: number }>(JOB)
    expect(await waitingOn(pg, await sessionBlockedBy(pg, holder))).toEqual(['session_bands'])
    held.release()
    expect(await labelled).toMatchObject({ answered: { labelled: true, sessions: 0 } })
    expect((await job)[0]?.n).toBe(1)
    expect(await sessionLabels()).toEqual(['Quiet'])
  })

  it('the job first: the change waits for it, then is refused, for a session its figures did not have; pressed again with the new figures, both take the label', async () => {
    const seen = await seenFor('Quiet')
    const gate = deferred()
    let announce: (pid: number) => void = () => {}
    const holding = new Promise<number>((resolve) => {
      announce = resolve
    })
    const job = second.transaction(async (tx) => {
      await tx.query(JOB)
      announce((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid as number)
      await gate.promise
    })
    const holder = await holding
    const labelled = outcomeOf(setSlotLabel(first, slot, 'Quiet', seen, pressBy(jo)))
    expect(await waitingOn(pg, await sessionBlockedBy(pg, holder))).toEqual(['session_bands'])
    gate.resolve()
    await job
    expect(await labelled).toEqual({ refused: 'changed_since' })
    expect(await sessionLabels()).toEqual(['Silent'])
    expect(await setSlotLabel(first, slot, 'Quiet', await seenFor('Quiet'), pressBy(jo))).toMatchObject({ labelled: true, sessions: 1, slot: { label: 'Quiet' } })
    expect(await sessionLabels()).toEqual(['Quiet'])
  })

  it("a session given its own label at that moment is waited for, and the change is refused until staff have seen it would be replaced", async () => {
    await second.query(JOB)
    const [session] = await first.query<{ id: string }>('SELECT id FROM sessions')
    const seen = await seenFor('Quiet')
    const held = holdingAfter(second, (sql) => sql.startsWith('UPDATE sessions SET label'))
    const own = outcomeOf(setSessionLabel(held.db, session?.id as string, 'Christmas special', pressBy(jo)))
    const holder = await held.holding
    const labelled = outcomeOf(setSlotLabel(first, slot, 'Quiet', seen, pressBy(jo)))
    expect(await waitingOn(pg, await sessionBlockedBy(pg, holder))).toEqual(['sessions'])
    held.release()
    expect(await own).toMatchObject({ answered: { labelled: true } })
    expect(await labelled).toEqual({ refused: 'changed_since' })
    expect(await sessionLabels()).toEqual(['Christmas special'])
  })
})
