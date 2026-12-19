// Brief W127 (Wayne, WQ442): the club's paper gift vouchers as gift cards here, and the check for ones used on Wix since.
// Each function takes something with `query(sql, params)`, inside a transaction the caller opened: all of it or none of it.
//
//  - sold (an issue date): a gift card with the same code and its value, good until six months after it was sold;
//  - written on a card and not sold (green, no issue date): the same, voided, so nobody can spend it. Staff switch it on with
//    Reactivate on the Gift Cards page when they sell it. Its expiry here has passed already, so the months they type count
//    from that day (Q47, web/server/rules/gift-cards/admin.ts);
//  - neither: left out.
//
// Its rows go in the Wix import's ledger (import_batches, import_rows), so the import's own --undo takes a batch out.
// Nothing here puts a code in a message or a report: a voucher is named by its tab and row.
import { codeKey, sha256 } from '../import-wix/files.mjs'
import { monthsOn } from './register.mjs'

export const MONTHS = 6
/** What staff see under Recipient, and can search for. */
export const NAME = 'Paper voucher'
export const USED_NAME = 'Paper voucher (used on Wix)'

const list = (heading, rows) => `${heading}\n${rows.map((one) => `- ${one}`).join('\n')}`
const pounds = (amount) => `£${Number(amount).toFixed(2)}`

/** One of these runs, or of the Wix import's, at a time. */
export const holdForWriting = (q) => q.query("SELECT pg_advisory_xact_lock(hashtextextended('wix-import', 0))")

export async function readFacts(q) {
  const [clock] = await q.query("SELECT (now() AT TIME ZONE 'Europe/London')::date::text AS today")
  const cards = await q.query('SELECT code FROM gift_cards')
  const promos = await q.query('SELECT code FROM promo_codes')
  const [before] = await q.query("SELECT count(*)::int AS n FROM import_rows WHERE kind = 'gift_card' AND details->>'paper' IS NOT NULL")
  return { today: clock.today, giftCards: new Set(cards.map((row) => codeKey(row.code))), promoCodes: new Set(promos.map((row) => codeKey(row.code))), before: before.n }
}

/** The gift cards to make. Pure, so the dry run and the real run can't differ. Refuses the whole register for one wrong row. */
export function planOf(vouchers, facts) {
  if (facts.before > 0) throw new Error(`The paper vouchers are here already (${facts.before}). Nothing was written.`)
  const problems = []
  const seen = new Map()
  const cards = []
  for (const one of vouchers) {
    const key = codeKey(one.code)
    if (seen.has(key)) problems.push(`${one.place}: the same code as ${seen.get(key)}`)
    seen.set(key, one.place)
    if (one.sold && !one.green) problems.push(`${one.place}: sold, but not marked green`)
    if (one.sold && one.sold > facts.today) problems.push(`${one.place}: its issue date is still to come`)
    if (one.sold && one.expires !== monthsOn(one.sold, MONTHS)) problems.push(`${one.place}: its expiry isn’t ${MONTHS} months after its issue date`)
    if (one.made >= facts.today) problems.push(`${one.place}: its created date isn’t in the past`)
    if (one.green && one.transfer !== 'Not transferred') problems.push(`${one.place}: New Website Transfer isn’t “Not transferred”`)
    if (!one.green) continue
    if (facts.giftCards.has(key)) problems.push(`${one.place}: a gift card here has the same code`)
    if (facts.promoCodes.has(key)) problems.push(`${one.place}: a promo code here has the same code`)
    cards.push({ place: one.place, tab: one.tab, code: one.code, value: one.value, sold: one.sold !== null, issued: one.sold ?? one.made, expires: one.sold ? monthsOn(one.sold, MONTHS) : one.made })
  }
  if (problems.length > 0) throw new Error(list('Nothing was written. Put these right in the register first:', problems))
  if (cards.length === 0) throw new Error('No voucher in the register is marked green. Nothing was written.')
  return { cards, leftOut: vouchers.length - cards.length }
}

const CARDS_SQL = `
INSERT INTO gift_cards (code, type, original_value, remaining_balance, recipient_name, origin, issue_date, expiry_date, fulfillment_method, voided)
SELECT r.code, 'monetary', r.value, r.value, $2::text, 'customer_purchase', r.issued, r.expires, 'digital', NOT r.sold
  FROM jsonb_to_recordset($1::text::jsonb) AS r(code text, value numeric, issued date, expires date, sold boolean)
RETURNING id, code`
// `balance` is what the import's undo compares with the card, to keep one that has been spent.
const LEDGER_SQL = `
INSERT INTO import_rows (batch_id, kind, wix_id, entity_id, made, details)
SELECT $2::uuid, 'gift_card', r.place, r.id, true, jsonb_build_object('balance', r.value, 'paper', CASE WHEN r.sold THEN 'sold' ELSE 'unsold' END)
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, place text, value numeric, sold boolean)
RETURNING id`
const AUDIT_SQL = `
INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
SELECT 'system', 'paper-vouchers', 'gift_card.imported', 'gift_card', r.id::text, $2::text, jsonb_build_object('how', 'paper_voucher', 'register', r.place, 'balance', r.value, 'switchedOff', NOT r.sold)
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, place text, value numeric, sold boolean)
RETURNING id`

/** Writes the plan as one batch, and answers its id. */
export async function writePlan(q, { cards }) {
  const [batch] = await q.query("INSERT INTO import_batches (source) VALUES ('wix') RETURNING id")
  const made = await q.query(CARDS_SQL, [JSON.stringify(cards), NAME])
  const ids = new Map(made.map((row) => [row.code, row.id]))
  const rows = JSON.stringify(cards.map(({ code, place, value, sold }) => ({ id: ids.get(code), place, value, sold })))
  const ledger = await q.query(LEDGER_SQL, [rows, batch.id])
  const audit = await q.query(AUDIT_SQL, [rows, batch.id])
  if (made.length !== cards.length || ledger.length !== cards.length || audit.length !== cards.length) throw new Error('Not every voucher was written. Nothing has been kept.')
  return batch.id
}

export function reportOf({ cards, leftOut }, facts, batchId) {
  const tabs = [...new Set(cards.map((one) => one.tab))]
  const line = (name, some) => `- ${name}: ${some.length}, worth ${pounds(some.reduce((sum, one) => sum + one.value, 0))}${some.length > 0 ? ` (${tabs.map((tab) => [tab, some.filter((one) => one.tab === tab).length]).filter(([, n]) => n > 0).map(([tab, n]) => `${n} x ${tab}`).join(', ')})` : ''}`
  const sold = cards.filter((one) => one.sold)
  const expiries = sold.map((one) => one.expires).sort()
  return `${[
    `# Paper vouchers: ${batchId ? 'real run' : 'dry run (nothing written)'}`,
    '',
    `Today in London: ${facts.today}.`,
    '',
    line('Sold, switched on', sold),
    ...(sold.length > 0 ? [`  - they expire between ${expiries[0]} and ${expiries.at(-1)}; expired already: ${sold.filter((one) => one.expires < facts.today).length}`] : []),
    line('Not sold, switched off', cards.filter((one) => !one.sold)),
    `- Gift cards ${batchId ? 'made' : 'to make'}: ${cards.length}`,
    `- Left out (not written on a card): ${leftOut}`,
    ...(batchId ? ['', `Batch: ${batchId}. What an undo would take out: node scripts/import-wix/index.mjs --undo ${batchId}`] : []),
  ].join('\n')}\n`
}

// --- Used on Wix since

/** A voucher's code as the pull from Wix gives a used one. */
export const usedKey = (code) => sha256(`paper-voucher:${codeKey(code)}`)
const registerSum = (vouchers) => sha256(vouchers.map((one) => codeKey(one.code)).sort().join('|'))

/**
 * The vouchers used on Wix, from the pull's text. It must be whole, and of exactly the register's codes: its checksum is of
 * every coupon it read, so a pull that missed one is refused rather than read as "not used".
 */
export function usedOnWix(text, vouchers) {
  const lines = text.split(/\r?\n/).map((one) => one.trim()).filter((one) => one !== '')
  if (lines.pop() !== 'END') throw new Error('The Wix file is cut short: it doesn’t finish with END. Nothing was changed.')
  const [coupons, checksum, ...rest] = lines.map((one) => one.split(','))
  if (coupons?.[0] !== 'coupons' || checksum?.[0] !== 'checksum' || rest.some((one) => one[0] !== 'used' || one.length !== 3)) throw new Error('The Wix file isn’t in the form expected. Nothing was changed.')
  if (Number(coupons[1]) !== vouchers.length || checksum[1] !== registerSum(vouchers)) throw new Error(`The Wix file has ${coupons[1]} coupons, and they aren’t exactly the register’s ${vouchers.length}. Nothing was changed.`)
  const byKey = new Map(vouchers.map((one) => [usedKey(one.code), one]))
  return rest.map(([, key]) => {
    const found = byKey.get(key)
    if (!found) throw new Error('A coupon used on Wix isn’t in the register. Nothing was changed.')
    return found
  })
}

const HERE_SQL = `
SELECT r.wix_id AS place, g.id, g.code, g.original_value::text AS value, g.remaining_balance::text AS balance, COALESCE(g.voided, false) AS voided, g.recipient_name
  FROM import_rows r JOIN gift_cards g ON g.id = r.entity_id
 WHERE r.kind = 'gift_card' AND r.details->>'paper' IS NOT NULL
 ORDER BY g.id`
/**
 * Voided, and emptied as well: Reactivate brings back a voided card that has neither of Q46's marks, so a balance left on
 * this one could be spent a second time.
 */
const OFF_SQL = `
UPDATE gift_cards SET voided = true, remaining_balance = 0, redeemed_at = COALESCE(redeemed_at, now()), recipient_name = $2::text, updated_at = now()
 WHERE id = ANY ($1::uuid[]) RETURNING id`
const OFF_AUDIT_SQL = `
INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, details)
SELECT 'system', 'paper-vouchers', 'gift_card.used_on_wix', 'gift_card', r.id::text, jsonb_build_object('how', 'paper_voucher', 'register', r.place, 'balanceBefore', r.balance, 'voidedBefore', r.voided)
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, place text, balance numeric, voided boolean)
RETURNING id`

/** Switches off every gift card here whose coupon was used on Wix. With `write` false, says which. */
export async function switchOffUsed(q, used, { write }) {
  if (write) await q.query(`${HERE_SQL} FOR UPDATE OF g`)
  const here = new Map((await q.query(HERE_SQL)).map((row) => [codeKey(row.code), row]))
  if (here.size === 0) throw new Error('The paper vouchers aren’t here yet: run this without --used first.')
  const off = []
  const already = []
  const notHere = []
  for (const one of used) {
    const card = here.get(codeKey(one.code))
    if (!card) notHere.push(one.place)
    else if (card.voided && Number(card.balance) === 0 && card.recipient_name === USED_NAME) already.push(one.place)
    else off.push({ ...card, place: one.place, spent: Number(card.value) - Number(card.balance) })
  }
  if (write && off.length > 0) {
    const done = await q.query(OFF_SQL, [off.map((one) => one.id), USED_NAME])
    const audit = await q.query(OFF_AUDIT_SQL, [JSON.stringify(off.map(({ id, place, balance, voided }) => ({ id, place, balance, voided })))])
    if (done.length !== off.length || audit.length !== off.length) throw new Error('Not every card was switched off. Nothing has been changed.')
  }
  return { used: used.length, here: here.size, off, already, notHere }
}

export function usedReportOf({ used, here, off, already, notHere }, write) {
  const twice = off.filter((one) => one.spent > 0)
  const section = (heading, rows) => (rows.length > 0 ? ['', `## ${heading} (${rows.length})`, ...rows.map((one) => `- ${one}`)] : [])
  return `${[
    `# Paper vouchers used on Wix: ${write ? 'real run' : 'dry run (nothing changed)'}`,
    '',
    `- Paper vouchers here: ${here}`,
    `- Used on Wix: ${used}`,
    `- Gift cards ${write ? 'switched off' : 'to switch off'}: ${off.length}`,
    ...section(write ? 'Switched off' : 'To switch off', off.map((one) => `${one.place}: ${pounds(one.balance)} ${write ? 'taken' : 'to take'} off it${one.voided ? ' (not switched on yet)' : ''}`)),
    ...section('SPENT TWICE: on Wix and here as well, for a person to look at', twice.map((one) => `${one.place}: ${pounds(one.spent)} spent here`)),
    ...section('Switched off by an earlier run', already),
    ...section('Used on Wix, and never brought here: nothing to do', notHere),
  ].join('\n')}\n`
}
