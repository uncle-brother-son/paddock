import catalog from '../live-catalog.json'

/**
 * Turns what a run left behind into something two runs can be compared on, and compares them.
 *
 * Generated ids become labels (`orders#1`), timestamps become `<set>` (so set against unset still
 * shows), money is compared to the penny, and random values such as gift card codes become labels.
 * Everything else must match exactly. Row order is part of the comparison: rows are read the way
 * the app reads them, `ORDER BY created_at, id`, and `tied` counts rows sharing a created_at.
 * Inside a real transaction now() doesn't move, so rows that used to have an order have none: that
 * shows in `tied` every time, not just when the random ids happen to sort the wrong way.
 */

export type Row = Record<string, unknown>

export interface TableChange {
  /** New rows, in the app's reading order. */
  added: Row[]
  /** Rows from the seed that changed: the primary key, then each changed column as [before, after]. */
  changed: Row[]
  /** The primary keys of seed rows that went. */
  removed: unknown[]
  /** New rows that share a created_at with another new row. */
  tied: number
}

export interface StripeCallRecord {
  method: string
  params: unknown
  idempotencyKey: string | null
}

export interface Recording {
  scenario: string
  /** What each call returned: what staff see. */
  results: unknown[]
  stripeCalls: StripeCallRecord[]
  /** Only the tables that changed. */
  tables: Record<string, TableChange>
}

/** Raw rows by table, in the app's reading order. */
export type TableDump = Record<string, Row[]>

interface TableInfo {
  columns: Map<string, string>
  primaryKey: string[]
  orderedBy: string | null
}

export const TABLES: ReadonlyMap<string, TableInfo> = new Map(
  catalog.tables.map((table) => {
    const pk = catalog.constraints.find((k) => k.table === table.name && k.type === 'p')
    const primaryKey = /\(([^)]+)\)/.exec(pk?.definition ?? '')?.[1]?.split(', ') ?? []
    const columns = new Map(table.columns.map((c) => [c.name, c.type]))
    const orderedBy = columns.has('created_at') ? 'created_at' : columns.has('at') ? 'at' : null
    return [table.name, { columns, primaryKey, orderedBy }]
  })
)

/** Values that differ by chance on every run, and how to name them. */
const RANDOM_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  gift_cards: ['code'],
}

/**
 * W48: the moments staff set themselves, not the clock: an event's date, end, refund cut-off and public release, and a
 * session's start and end. Step G's functions edit them (G-plan GB6, GB11), so step G's recordings (`w48-…`) show
 * the moment each holds, in a row and in an answer, where every other recording shows only that a time is set. The
 * replay's clock is fixed, so they repeat exactly; times the clock stamps (created_at, checked_in_at…) stay hidden.
 * Only step G's: the 991 recordings before it are read exactly as they were written.
 *
 * W51 (W48 review L6): a later slice's own recordings move these times too, and would hide them again under their
 * own prefix. So the prefixes are a list: step G's recordings (`w48-`) and W51's (`w51-`: a session's start moved,
 * a one-off session, the sessions the nightly job makes). A slice that records scenarios which move a time (W52's
 * events) adds its prefix here.
 */
export const STAFF_SET_TIMES: ReadonlySet<string> = new Set(['starts_at', 'ends_at', 'refund_cutoff_at', 'public_release_at', 'start_time', 'end_time', 'session_start_time', 'session_end_time'])
export const STAFF_SET_TIME_PREFIXES: readonly string[] = ['w48-', 'w51-']
export const showsStaffSetTimes = (scenario: string): boolean => STAFF_SET_TIME_PREFIXES.some((prefix) => scenario.startsWith(prefix))
const moment = (value: unknown): string | null => {
  const at = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:\d{2})?)?$/
/** A booking's updated_at inside a Stripe key, wherever the key is. The clock moves per statement, and
 *  the shadow adds some. */
const TIME_IN_KEY = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}(:\d{2})?/g
const EVENT_KEY_IDS = /^(event-refund:[^:]+:\d+:\d+:)[0-9a-f]{8}(:)/
const ORDER_KEY_IDS = /^(order-refund:[^:]+:)[0-9a-f]{8}(:)/

function collectUuids(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(UUID)) into.add(match[0].toLowerCase())
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectUuids(item, into))
  } else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach((item) => collectUuids(item, into))
  }
}

/** Replaces generated ids and random values, and tidies times and money, anywhere in a value. */
class Labeller {
  private readonly labels = new Map<string, string>()
  private unknown = 0

  constructor(
    private readonly seedIds: ReadonlySet<string>,
    /** W48: whether this recording shows the times staff set (STAFF_SET_TIMES) as the moments they hold. */
    private readonly staffSetTimes = false
  ) {}

  set(raw: string, label: string): void {
    if (!this.labels.has(raw)) this.labels.set(raw, label)
  }

  private uuid(raw: string): string {
    const id = raw.toLowerCase()
    if (this.seedIds.has(id)) return id
    const known = this.labels.get(id)
    if (known) return known
    // An id with no row left, such as an order that was rolled back.
    this.unknown += 1
    const label = `gone#${this.unknown}`
    this.labels.set(id, label)
    return label
  }

  text(value: string): string {
    if (ISO_TIME.test(value)) return '<time>'
    let result = value.replace(UUID, (raw) => this.uuid(raw))
    // A charge's key is also written to audit_log before the charge (W05j), so its time is hidden
    // there too, as in the Stripe calls below.
    if (result.startsWith('booking-charge:')) result = result.replace(TIME_IN_KEY, '<time>')
    // An event or order refund's key names its places or lines by a hash of their ids, which are new
    // on every run (W05j); W05k's scenarios are the first to record one.
    result = result.replace(EVENT_KEY_IDS, '$1<ids>$2').replace(ORDER_KEY_IDS, '$1<ids>$2')
    for (const [raw, label] of this.labels) {
      if (!raw.match(UUID) && result.includes(raw)) result = result.split(raw).join(label)
    }
    return result
  }

  value(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value)
    if (typeof value === 'number') return Number.isInteger(value) ? value : Math.round(value * 100) / 100
    if (Array.isArray(value)) return value.map((item) => this.value(item))
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => [key, this.staffSetTime(key, item) ?? this.value(item)])
      )
    }
    return value
  }

  /** W48: a staff-set time under its own name, as the moment it holds; null for anything else (and outside step G's recordings). */
  private staffSetTime(name: string, value: unknown): string | null {
    if (!this.staffSetTimes || !STAFF_SET_TIMES.has(name)) return null
    if (!(value instanceof Date) && !(typeof value === 'string' && ISO_TIME.test(value))) return null
    return moment(value)
  }

  column(type: string, value: unknown, name = ''): unknown {
    if (value === null || value === undefined) return null
    if (type.startsWith('timestamp')) return (this.staffSetTimes && STAFF_SET_TIMES.has(name) ? moment(value) : null) ?? '<set>'
    if (type.startsWith('numeric')) return Number(value).toFixed(2)
    return this.value(value)
  }
}

function keyOf(row: Row, primaryKey: readonly string[]): string {
  return primaryKey.map((column) => String(row[column])).join('|')
}

function normaliseRow(table: string, row: Row, labeller: Labeller): Row {
  const info = TABLES.get(table)
  if (!info) throw new Error(`The catalog has no table ${table}.`)
  return Object.fromEntries(Object.entries(row).map(([column, value]) => [column, labeller.column(info.columns.get(column) ?? 'text', value, column)]))
}

/**
 * Rows with the same created_at have no real order, so they are put in a fixed one. `twin` orders two that differ only by
 * their generated ids.
 */
function settleTies(rows: Row[], orderedBy: string | null, seedIds: ReadonlySet<string>, twin: (row: Row) => string = () => ''): Row[] {
  if (orderedBy === null) return rows
  const fingerprint = (row: Row) => JSON.stringify(row, (_, value: unknown) => (typeof value === 'string' ? value.replace(UUID, (raw) => (seedIds.has(raw.toLowerCase()) ? raw : '')) : value))
  const groups = new Map<unknown, Row[]>()
  for (const row of rows) groups.set(row[orderedBy], [...(groups.get(row[orderedBy]) ?? []), row])
  return [...groups.values()].flatMap((group) => [...group].sort((a, b) => fingerprint(a).localeCompare(fingerprint(b)) || twin(a).localeCompare(twin(b))))
}

function countTied(rows: readonly Row[], orderedBy: string | null): number {
  if (orderedBy === null) return 0
  const counts = new Map<unknown, number>()
  for (const row of rows) counts.set(row[orderedBy], (counts.get(row[orderedBy]) ?? 0) + 1)
  return [...counts.values()].filter((n) => n > 1).reduce((sum, n) => sum + n, 0)
}

export interface RawRun {
  scenario: string
  before: TableDump
  after: TableDump
  results: unknown[]
  stripeCalls: StripeCallRecord[]
}

export function buildRecording(run: RawRun): Recording {
  const seedIds = new Set<string>()
  collectUuids(run.before, seedIds)

  const newRows = new Map<string, Row[]>()
  for (const [table, rows] of Object.entries(run.after)) {
    const info = TABLES.get(table)
    if (!info) throw new Error(`The catalog has no table ${table}.`)
    const seeded = new Set((run.before[table] ?? []).map((row) => keyOf(row, info.primaryKey)))
    const added = rows.filter((row) => !seeded.has(keyOf(row, info.primaryKey)))
    newRows.set(table, settleTies(added, info.orderedBy, seedIds))
  }

  // Label every new row before normalising any, so a foreign key finds its label whichever table
  // comes first.
  const labeller = new Labeller(seedIds, showsStaffSetTimes(run.scenario))
  // W103: the emails last. Two places under one email address (w06-a-full-public-party) owe two invites that differ only by
  // the place each is for, so those are put in the order of the places' own labels, or the recording would change by chance.
  const label = (table: string, rows: readonly Row[]): void => {
    const info = TABLES.get(table)
    rows.forEach((row, index) => {
      const id = row['id']
      if (typeof id === 'string' && info?.primaryKey.includes('id')) labeller.set(id.toLowerCase(), `${table}#${index + 1}`)
      for (const column of RANDOM_COLUMNS[table] ?? []) {
        if (typeof row[column] === 'string') labeller.set(row[column], `<${column}#${index + 1}>`)
      }
    })
  }
  for (const [table, rows] of newRows) if (table !== 'email_outbox') label(table, rows)
  const emails = settleTies(newRows.get('email_outbox') ?? [], 'created_at', seedIds, (row) => labeller.text(String(row['key'])))
  newRows.set('email_outbox', emails)
  label('email_outbox', emails)

  const tables: Record<string, TableChange> = {}
  for (const [table, rows] of newRows) {
    const info = TABLES.get(table)
    if (!info) continue
    const before = run.before[table] ?? []
    const after = run.after[table] ?? []
    const afterByKey = new Map(after.map((row) => [keyOf(row, info.primaryKey), row]))

    const changed: Row[] = []
    const removed: unknown[] = []
    for (const old of before) {
      const key = keyOf(old, info.primaryKey)
      const now = afterByKey.get(key)
      if (!now) {
        removed.push(labeller.value(key))
        continue
      }
      const was = normaliseRow(table, old, labeller)
      const is = normaliseRow(table, now, labeller)
      // Timestamps show only as set or unset, so a row written and put back counts as unchanged.
      const columns = Object.keys(is).filter((c) => JSON.stringify(was[c]) !== JSON.stringify(is[c]))
      if (columns.length > 0) {
        changed.push({
          [info.primaryKey.join('|')]: labeller.value(key),
          ...Object.fromEntries(columns.map((c) => [c, [was[c], is[c]]])),
        })
      }
    }

    if (rows.length > 0 || changed.length > 0 || removed.length > 0) {
      tables[table] = {
        added: rows.map((row) => normaliseRow(table, row, labeller)),
        changed,
        removed,
        tied: countTied(rows, info.orderedBy),
      }
    }
  }

  return {
    scenario: run.scenario,
    results: run.results.map((result) => labeller.value(result)),
    stripeCalls: run.stripeCalls.map((call) => ({
      method: call.method,
      params: labeller.value(call.params),
      idempotencyKey: call.idempotencyKey === null ? null : labeller.text(call.idempotencyKey).replace(TIME_IN_KEY, '<time>'),
    })),
    tables,
  }
}

/**
 * W11: the same recording with each `gone#N` label renumbered by where it is first met: the answers,
 * then the Stripe calls, then the tables. An id with no row left is numbered as it is met while the
 * tables are labelled, so a side that keeps rows naming it (the Worker's audit and idempotency rows)
 * numbers it differently. Renumbering both sides the same way keeps which label is which within a
 * recording, so two different gone ids still can't pass as one.
 */
export function withCanonicalGoneNumbers(recording: Recording): Recording {
  const numbers = new Map<string, string>()
  const renumber = (text: string): string =>
    text.replace(/gone#\d+/g, (label) => {
      const known = numbers.get(label)
      if (known) return known
      const next = `gone#${numbers.size + 1}`
      numbers.set(label, next)
      return next
    })
  const walkValue = (value: unknown): unknown => {
    if (typeof value === 'string') return renumber(value)
    if (Array.isArray(value)) return value.map(walkValue)
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, walkValue(inner)]))
    return value
  }
  const results = walkValue(recording.results) as unknown[]
  const stripeCalls = walkValue(recording.stripeCalls) as StripeCallRecord[]
  const tables = walkValue(recording.tables) as Record<string, TableChange>
  return { ...recording, results, stripeCalls, tables }
}

/**
 * W13: the same recording with each fake Stripe id (`pi_fake_0003`, `sub_fake_0007`, ...) renumbered by
 * where it is first met, per kind, as withCanonicalGoneNumbers does for gone ids. The fake numbers its ids
 * from one sequence, so a side that makes one call more or fewer (the Worker's coupon has a fixed id, so it
 * takes no number) shifts every later id. Renumbering keeps which id is which within a recording, so two
 * different ids still can't pass as one, and the order they are met in is still compared.
 */
export function withCanonicalStripeIds(recording: Recording): Recording {
  const numbers = new Map<string, string>()
  const counts = new Map<string, number>()
  const renumber = (text: string): string =>
    text.replace(/\b([a-z]+)_fake_(?:[a-z0-9]+_)?\d{4}\b/g, (id, kind: string) => {
      const known = numbers.get(id)
      if (known) return known
      const next = (counts.get(kind) ?? 0) + 1
      counts.set(kind, next)
      const label = `${kind}_fake#${next}`
      numbers.set(id, label)
      return label
    })
  const walkValue = (value: unknown): unknown => {
    if (typeof value === 'string') return renumber(value)
    if (Array.isArray(value)) return value.map(walkValue)
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, walkValue(inner)]))
    return value
  }
  return {
    ...recording,
    results: walkValue(recording.results) as unknown[],
    stripeCalls: walkValue(recording.stripeCalls) as StripeCallRecord[],
    tables: walkValue(recording.tables) as Record<string, TableChange>,
  }
}

export interface Difference {
  path: string
  expected: unknown
  actual: unknown
}

/** A difference we mean to have. Every one names who decided it: anything else fails. */
export interface AllowedDifference {
  name: string
  /** Where it was decided, e.g. 'W03-decisions Q9'. */
  decision: string
  path: RegExp
  /**
   * W20 (W19 review later 4): when set, a difference on `path` is allowed only if this says the new side's value (and
   * the kept recording's) is what the decision says it should be, so an allowance can't hide a wrong value on its path.
   */
  actual?: (actual: unknown, expected: unknown, path: string, recordings: { expected: Recording; actual: Recording }) => boolean
}

const pennies = (value: unknown): number => Math.round(Number(value) * 100)

/**
 * W20a (W20 review S2), for the W05c Noticed 5 allowances: a changed `order_line_items.added[N].unit_price` or
 * `.line_total` is allowed only on a booking line (one seat, in both recordings), and only at exactly the kept value
 * less the paid add-ons on that line's order in the new recording (price × quantity, not membership credit), to the
 * penny and never below £0 (the Worker's C2 rule). Add-ons taken off twice, or any other smaller figure, fail.
 */
export function seatLineLessPaidAddOns(value: unknown, expected: unknown, path: string, recordings: { expected: Recording; actual: Recording }): boolean {
  const index = /^\.tables\.order_line_items\.added\[(\d+)\]\.(unit_price|line_total)$/.exec(path)?.[1]
  if (index === undefined) return false
  const line = recordings.actual.tables['order_line_items']?.added[Number(index)]
  const kept = recordings.expected.tables['order_line_items']?.added[Number(index)]
  if (!line || !kept || line['item_type'] !== 'booking' || kept['item_type'] !== 'booking') return false
  if (Number(line['quantity']) !== 1 || Number(kept['quantity']) !== 1 || typeof line['order_id'] !== 'string') return false
  const addOns = (recordings.actual.tables['addon_order_lines']?.added ?? [])
    .filter((row) => row['order_id'] === line['order_id'] && row['redemption_source'] !== 'membership_credit')
    .reduce((sum, row) => sum + pennies(row['price_at_purchase']) * Number(row['quantity']), 0)
  if (addOns <= 0) return false
  return pennies(value) === Math.max(0, pennies(expected) - addOns)
}

/**
 * W53 (migration 033): the fields of an answer that hold one of the fourteen money columns 033 makes numeric(10,2).
 * A plain `numeric` column printed its figure as it was written (`0`, `12`, `4.5`); `numeric(10,2)` prints it to the
 * penny (`0.00`, `12.00`, `4.50`). Recordings made before 033 hold the old form and the saved schema now carries it, so
 * in an ANSWER these fields are compared as money, to the penny, as a table's numeric columns always were
 * (Labeller.column). Only for these names, and only when both sides are plain decimal text: a figure that differs by
 * a penny, or that rounding changed, is still a difference.
 */
export const PENNY_TEXT_FIELDS: ReadonlySet<string> = new Set([
  'card_refunded_amount',
  'refunded_amount',
  'cancelled_value',
  'amount_charged',
  'price_monthly',
  'price_yearly',
  'discount_amount',
  'system_unit_price',
  'expected_amount',
  'min_spend',
])
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/
/** True when both are decimal text for the same number of pence. */
export const samePence = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' && typeof b === 'string' && DECIMAL_TEXT.test(a) && DECIMAL_TEXT.test(b) && Number(a).toFixed(2) === Number(b).toFixed(2)

/**
 * W86c2 (migration 038): columns added to a table after the recordings were made, each with the value it starts at.
 * A recording made before then holds no such field on that table's rows, where the new side's row has it. It is passed
 * over only at that starting value, on a row of that table: anything a press wrote there (an event booking left owing
 * £20) is a difference like any other. Only these tables and columns.
 */
export const LATER_COLUMNS: Readonly<Record<string, Readonly<Record<string, string | number | boolean | null>>>> = {
  // 038: what is owed on the event booking itself, £0 until a place's card refund ends owed (brief W86c2 item 2).
  event_bookings: { refund_owed_amount: '0.00' },
  // 039 (brief W89b item 5): when a customer agreed to texts; nobody has until the checkout asks (W89c).
  // 043 (brief W92d, L-A15, backend log 28): the saved card's expiry, none until a card is saved with one (the fake
  // Stripe gives a card none unless a test asks: stripe/fake.ts, `cardExpiry`), and booking reminders, on for everyone.
  // 047 (brief W92o, L-A8): when they closed their account, the address and sign-in it had, and when its name was taken
  // away: none while it is open, as every account was in every scenario recorded before.
  customers: {
    sms_consent_at: null,
    saved_card_exp_month: null,
    saved_card_exp_year: null,
    booking_reminders: true,
    closed_at: null,
    closed_email: null,
    closed_auth_user_id: null,
    anonymised_at: null,
  },
  // 041 (brief W90d4 item 1, WQ178): whether the event asks for the Sauna & Cold Plunge Disclaimer; every event does
  // until staff turn its switch off in Sanity, which no recorded scenario does.
  events: { needs_disclaimer: true },
  // 042 (brief W92c2, WQ201): the credit period a membership's add-on count is for, none until a later period tops it
  // up (no recorded scenario reaches one); a credit line's period, the same, and its credits from bonus, none until a
  // scenario spends a bonus (none recorded before 042 could).
  // 055 (brief W110): which Wix order it came from, and the day its credits count from: none on any made here.
  customer_memberships: { addon_credits_period_id: null, wix_order_id: null, credits_from: null },
  customer_session_passes: { wix_order_id: null },
  // 055: which Wix booking it was, how it was paid for there, and whether it may overlap another: no, on any made here.
  bookings: { wix_booking_id: null, paid_elsewhere: null, wix_overlap: false },
  addon_order_lines: { addon_credits_period_id: null, bonus_credits_used: 0 },
  // 056 (brief W96): what a period was given before a change of plan, and what the change added: none on any without one.
  membership_credit_periods: { plan_allocated: null, plan_adjustment: null, addon_allocated: null, addon_adjustment: null },
  // 058 (brief W123): the label a slot and its sessions are called by: none on any made here.
  service_type_schedule_slots: { label: null },
  sessions: { label: null },
  // 059 (brief W124): an add-on's place in the list dragged in Sanity: none on any made here.
  addons: { sort_rank: null },
}
const TABLE_ROW_PATH = /^\.tables\.([a-z_]+)\.(?:added|changed)\[\d+\]$/
/** True when `key` is one of LATER_COLUMNS on the row at `path`, and the new side holds the value it starts at. */
export const laterColumnAtItsStart = (path: string, key: string, actual: unknown): boolean => {
  const table = TABLE_ROW_PATH.exec(path)?.[1]
  const columns = table === undefined ? undefined : LATER_COLUMNS[table]
  return columns !== undefined && Object.hasOwn(columns, key) && columns[key] === actual
}

/**
 * W89b (migration 039, WQ133): columns numbered by a sequence, added after the recordings were made: an order's number
 * (PAD-10001 upwards). It has no one value to start at, so a recording made before then is passed over only where the
 * new side's row (an added one: a number never changes) holds a whole number of 10001 or more. Anything else there,
 * on any other table or in an answer, is a difference (but the staff Orders list's rows since W89e: LATER_ANSWER_FIELDS,
 * below). The sweep numbers each scenario's orders from 10001 again
 * (run.ts, `RESTART IDENTITY`), so a recording made after 039 holds them as any column.
 */
export const LATER_NUMBERED_COLUMNS: Readonly<Record<string, readonly string[]>> = { orders: ['order_number'] }
const ADDED_ROW_PATH = /^\.tables\.([a-z_]+)\.added\[\d+\]$/
export const laterNumberedColumn = (path: string, key: string, actual: unknown): boolean => {
  const table = ADDED_ROW_PATH.exec(path)?.[1]
  const columns = table === undefined ? undefined : LATER_NUMBERED_COLUMNS[table]
  const number = typeof actual === 'number' ? actual : typeof actual === 'string' && /^\d+$/.test(actual) ? Number(actual) : Number.NaN
  return columns !== undefined && columns.includes(key) && Number.isSafeInteger(number) && number >= 10001
}

/**
 * W89e (brief item 4, WQ133): the staff Orders list's answer gained each order's number, "PAD-10046" (an added answer
 * field, listed here; no screen reads it yet). A recording made before then holds no such field. It is passed over only
 * on a row of an answer that is a list of rows (`.results[i][j]`), that both sides read as an order list's row (it has
 * `computed_status`, which only that read answers), and only as `PAD-` and a whole number of 10001 or more. Anything
 * else in an answer (a plain number, another answer's field) is a difference, as before.
 *
 * W91a (brief item 2): a promo code's uses (getPromoCodeRedemptions, promo.redemptions) gained it too, for the Promo
 * Codes page. Passed over the same way on a row that both sides read as one of those uses (it has `order_created_at`,
 * `customer_first_name` and `discount_amount`, as only that read's rows do), and only as `PAD-` and a whole number of
 * 10001 or more. And a gift card's uses (getGiftCardRedemptions, `listGiftCardRedemptions`), for the gift card history:
 * on a row that both sides read as one of those uses (it has `gift_card_id`, `amount_used` and `redeemed_at`, as only
 * that read's rows do), the same way. That read says null for a use with no order; no recording made before W91a holds
 * such a use in an answer, so null stays a difference there too.
 *
 * W91b (brief item 1): an event booking as the attendee list shows it (events.attendees' `.results[i].bookings[j]`,
 * and the booking a place cancel answers, `.results[i].booking`, which its key's record also keeps:
 * `.tables.api_idempotency.added[i].response.data.booking`) gained it too, for the owed bar's dialog. Passed over
 * on a booking that both sides read as one (it has `ordered_at`, `customer_phone` and `attendees`, as only those do):
 * as `PAD-` and a whole number of 10001 or more where the new side names an order (`order_id`), and as null where both
 * sides name none (a booking whose order line is gone). Anything else is a difference.
 */
export const LATER_ANSWER_FIELDS: Readonly<Record<string, string>> = {
  order_number:
    "the staff Orders list (orders.list), a promo code's uses (promo.redemptions), a gift card's uses (getGiftCardRedemptions) and an event booking on the attendee list (events.attendees, and a place cancel's booking)",
}
const LIST_ANSWER_ROW_PATH = /^\.results\[\d+\]\[\d+\]$/
const PROMO_USE_ROW_FIELDS = ['order_created_at', 'customer_first_name', 'discount_amount']
const GIFT_CARD_USE_ROW_FIELDS = ['gift_card_id', 'amount_used', 'redeemed_at']
// The answer itself, and a place cancel's answer as its key's record keeps it (api_idempotency's `response`).
const EVENT_BOOKING_PATH = /^(?:\.results\[\d+\]\.(?:booking|bookings\[\d+\])|\.tables\.api_idempotency\.added\[\d+\]\.response\.data\.booking)$/
const EVENT_BOOKING_FIELDS = ['ordered_at', 'customer_phone', 'attendees']
const padNumber = (shown: unknown): boolean => {
  const number = typeof shown === 'string' && /^PAD-\d+$/.test(shown) ? Number(shown.slice(4)) : Number.NaN
  return Number.isSafeInteger(number) && number >= 10001
}
export const laterAnswerField = (path: string, key: string, expected: Row, actual: Row): boolean => {
  if (!Object.hasOwn(LATER_ANSWER_FIELDS, key)) return false
  if (EVENT_BOOKING_PATH.test(path) && EVENT_BOOKING_FIELDS.every((name) => name in expected && name in actual)) {
    const named = actual['order_id']
    if (typeof named === 'string') return padNumber(actual[key])
    return named === null && expected['order_id'] === null && actual[key] === null
  }
  if (!LIST_ANSWER_ROW_PATH.test(path)) return false
  const orderListRow = 'computed_status' in expected && 'computed_status' in actual
  const promoUseRow = PROMO_USE_ROW_FIELDS.every((name) => name in expected && name in actual)
  const giftCardUseRow = GIFT_CARD_USE_ROW_FIELDS.every((name) => name in expected && name in actual)
  if (!orderListRow && !promoUseRow && !giftCardUseRow) return false
  return padNumber(actual[key])
}

/**
 * W90d4 (brief item 1, WQ178): the event attendee list's answer says of its event whether it asks for the Sauna & Cold
 * Plunge Disclaimer (`needs_disclaimer`, migration 041's column), so the list's screen can leave the standard waiver
 * out for an event that doesn't. A recording made before then holds no such field. It is passed over only on the
 * `event` of an answer (`.results[i].event`) that both sides read as that list's event (it has `has_extra_waiver` and
 * `refund_cutoff_at`, as only that read's event does), and only as `true`, which every event was before the switch
 * existed. `false`, or the field anywhere else in an answer, is a difference.
 *
 * W90d5 (brief item 4): the events list's rows (getEvents, events.list) say it too, for Catalog → Events' badge. Passed
 * over the same way on a row of an answer that is a list of rows (`.results[i][j]`) that both sides read as that list's
 * event (it has `has_extra_waiver`, `refund_cutoff_at` and `places_booked`), and only as `true`.
 */
export const LATER_EVENT_ANSWER_FIELDS: Readonly<Record<string, string>> = { needs_disclaimer: "the event attendee list's event (events.attendees) and each row of the events list (events.list)" }
const ANSWER_EVENT_PATH = /^\.results\[\d+\]\.event$/
const EVENT_LIST_ROW_FIELDS = ['has_extra_waiver', 'refund_cutoff_at', 'places_booked']
const bothHave = (names: readonly string[], expected: Row, actual: Row): boolean => names.every((name) => name in expected && name in actual)
export const laterEventAnswerField = (path: string, key: string, expected: Row, actual: Row): boolean =>
  Object.hasOwn(LATER_EVENT_ANSWER_FIELDS, key) &&
  actual[key] === true &&
  ((ANSWER_EVENT_PATH.test(path) && bothHave(['has_extra_waiver', 'refund_cutoff_at'], expected, actual)) ||
    (LIST_ANSWER_ROW_PATH.test(path) && bothHave(EVENT_LIST_ROW_FIELDS, expected, actual)))

/**
 * W110: a membership on the Subscriptions page (getSubscriptions, `.results[i][j]`) and on a customer's profile
 * (getCustomerDetail, `.results[i].memberships[j]`) says whether it waits for a card. A recording made before then holds no
 * such field. It is passed over only on a row that both sides read as one of those (it has `payment_date_change_blocked` and
 * `is_herd`, as only those do), and only as null, which every membership not from Wix has.
 *
 * W96: the same rows say why Change plan is refused, which a recording made before then has no such field for either. It is
 * passed over only as the words for a press that is switched off, as it is in every scenario recorded before.
 */
export const LATER_MEMBERSHIP_FIELDS: Readonly<Record<string, string | null>> = { waiting_for_card: null, plan_change_blocked: 'This is switched off in the booking system. Tell a manager.' }
const ANSWER_MEMBERSHIP_PATH = /^\.results\[\d+\](?:\.memberships)?\[\d+\]$/
export const laterMembershipField = (path: string, key: string, expected: Row, actual: Row): boolean =>
  Object.hasOwn(LATER_MEMBERSHIP_FIELDS, key) && actual[key] === LATER_MEMBERSHIP_FIELDS[key] && ANSWER_MEMBERSHIP_PATH.test(path) && bothHave(['payment_date_change_blocked', 'is_herd'], expected, actual)

/**
 * W147: staff change a label (migration 058), so a weekly slot says its own wherever it is answered or recorded (the timetable, a
 * slot added, and its audit row), and so does each session on the calendar. A recording made before then holds no such field. It is
 * passed over only on a row both sides read as one of those two, and only as null: nothing recorded before had a label. (The two
 * tables' own column is LATER_COLUMNS'.)
 */
export const LATER_LABEL_ROWS: Readonly<Record<'slot' | 'session', readonly string[]>> = {
  slot: ['service_type_id', 'day_of_week', 'start_time'],
  session: ['service_type_name', 'confirmed_booking_count', 'band_overridden'],
}
const SLOT_ANSWER_PATH = /^(?:\.results\[\d+\](?:\[\d+\]\.schedule_slots\[\d+\])?|\.tables\.api_idempotency\.added\[\d+\]\.response\.data|\.tables\.audit_log\.added\[\d+\]\.details\.(?:before|after))$/
const CALENDAR_SESSION_PATH = /^\.results\[\d+\]\.sessions\[\d+\]$/
export const laterLabelField = (path: string, key: string, expected: Row, actual: Row): boolean =>
  key === 'label' &&
  actual[key] === null &&
  ((SLOT_ANSWER_PATH.test(path) && bothHave(LATER_LABEL_ROWS.slot, expected, actual)) || (CALENDAR_SESSION_PATH.test(path) && bothHave(LATER_LABEL_ROWS.session, expected, actual)))

/**
 * W86c2 (brief item 2): an event's store credit refund names its event booking (`event_booking_id`), so two events in
 * one order each have their own. Every recording made before W86c2 holds null there. The new side's value is passed
 * over only on a store credit row that is a refund on both sides, held null by the recording and naming an event
 * booking the same run wrote (its `event_bookings#N` label): any other value, on any other row, is a difference.
 */
export function eventRefundNowNamesItsBooking(path: string, key: string, expected: Row, actual: Row): boolean {
  if (TABLE_ROW_PATH.exec(path)?.[1] !== 'store_credit_transactions' || key !== 'event_booking_id') return false
  const named = actual[key]
  return expected[key] === null && typeof named === 'string' && /^event_bookings#\d+$/.test(named) && expected['reason'] === 'refund' && actual['reason'] === 'refund'
}

function walk(path: string, expected: unknown, actual: unknown, out: Difference[]): void {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length)
    for (let i = 0; i < length; i++) {
      if (i >= expected.length) out.push({ path: `${path}[${i}]`, expected: undefined, actual: actual[i] })
      else if (i >= actual.length) out.push({ path: `${path}[${i}]`, expected: expected[i], actual: undefined })
      else walk(`${path}[${i}]`, expected[i], actual[i], out)
    }
    return
  }
  const bothObjects =
    expected !== null && actual !== null && typeof expected === 'object' && typeof actual === 'object' && !Array.isArray(expected) && !Array.isArray(actual)
  if (bothObjects) {
    const a = expected as Row
    const b = actual as Row
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      // W86c2 (migration 038): a column the recording's table didn't have yet, at the value it starts at.
      if (!(key in a) && laterColumnAtItsStart(path, key, b[key])) continue
      // W89b (migration 039): an order's number, which the recording's orders didn't have yet.
      if (!(key in a) && laterNumberedColumn(path, key, b[key])) continue
      // W89e (WQ133): the staff Orders list's rows gained the order's number, which the recording's answers didn't have
      // (W91a: and promo code and gift card uses; W91b: and an event booking on the attendee list).
      if (!(key in a) && laterAnswerField(path, key, a, b)) continue
      // W90d4 (WQ178): the event attendee list's event says whether it asks for the disclaimer, which the recording's
      // didn't; W90d5: so does each row of the events list.
      if (!(key in a) && laterEventAnswerField(path, key, a, b)) continue
      // W110: a membership staff are shown says whether it waits for a card; W96: and why its plan can't be changed.
      if (!(key in a) && laterMembershipField(path, key, a, b)) continue
      // W147: a weekly slot's and a calendar session's label, at none.
      if (!(key in a) && laterLabelField(path, key, a, b)) continue
      if (!(key in a)) out.push({ path: `${path}.${key}`, expected: undefined, actual: b[key] })
      else if (!(key in b)) out.push({ path: `${path}.${key}`, expected: a[key], actual: undefined })
      // W53 (migration 033): one of the fourteen columns' text, the same to the penny (`0` and `0.00`).
      else if (PENNY_TEXT_FIELDS.has(key) && a[key] !== b[key] && samePence(a[key], b[key])) continue
      // W86c2: an event's store credit refund now names its event booking, where the recording held null.
      else if (eventRefundNowNamesItsBooking(path, key, a, b)) continue
      else walk(`${path}.${key}`, a[key], b[key], out)
    }
    return
  }
  if (expected !== actual) out.push({ path, expected, actual })
}

/** Every difference between two recordings that nobody decided on, plus any allowance not used. */
export function compareRecordings(expected: Recording, actual: Recording, allowed: readonly AllowedDifference[] = []): Difference[] {
  const found: Difference[] = []
  walk('', { results: expected.results, stripeCalls: expected.stripeCalls, tables: expected.tables }, { results: actual.results, stripeCalls: actual.stripeCalls, tables: actual.tables }, found)

  const used = new Set<AllowedDifference>()
  const left = found.filter((difference) => {
    const allowance = allowed.find(
      (a) => a.path.test(difference.path) && (!a.actual || a.actual(difference.actual, difference.expected, difference.path, { expected, actual }))
    )
    if (allowance) used.add(allowance)
    return !allowance
  })
  for (const allowance of allowed) {
    if (!used.has(allowance)) {
      left.push({ path: `(allowed difference not seen: ${allowance.name})`, expected: allowance.decision, actual: undefined })
    }
  }
  return left
}
