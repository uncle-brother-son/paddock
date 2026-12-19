import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { extendGiftCard, listGiftCards } from '@/server/rules/gift-cards/admin'
import { quoteBag } from '@/server/rules/orders/bag-quote'
import { FakeStripe } from '@/server/stripe/fake'
import { undoBatch } from '../../../../scripts/import-wix/database.mjs'
import { codeKey, sha256 } from '../../../../scripts/import-wix/files.mjs'
import { monthsOn, vouchersOf } from '../../../../scripts/paper-vouchers/register.mjs'
import { holdForWriting, planOf, readFacts, reportOf, switchOffUsed, usedKey, usedOnWix, usedReportOf, writePlan } from '../../../../scripts/paper-vouchers/vouchers.mjs'
import { insert } from './database'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'
import { startReplay, type ReplayEnvironment } from './sweep/run'

// Brief W127 (WQ442): the club's paper gift vouchers as gift cards, from a made-up register; that their codes pay on the
// website and are found at the desk; that staff switch an unsold one on with Reactivate; and the check for ones used on Wix.
// The replay's clock: 10 November 2026 09:00. No real code has a 0 or a 1 in it, so these can't be one.

vi.setConfig({ testTimeout: 60_000 })

const TOOL = path.resolve(__dirname, '../../../../scripts/paper-vouchers/index.mjs')
const IMPORT_TOOL = path.resolve(__dirname, '../../../../scripts/import-wix/index.mjs')

interface Line {
  code: string
  value?: string
  made?: string
  sold?: string
  expires?: string
  colour?: 'plain' | 'green' | 'other'
  transfer?: string
}
const dayNumber = (day: string) => String((Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000)

/** A register as Excel writes one, cut down to what the tool reads: its parts by name. */
function register(tabs: Record<string, Line[]>, headings: Record<string, string> = {}): Map<string, string> {
  const strings: string[] = []
  const shared = (at: string, text: string, style = 0) => `<c r="${at}" s="${style}" t="s"><v>${strings.push(text) - 1}</v></c>`
  const number = (at: string, value: string) => `<c r="${at}" s="0"><v>${value}</v></c>`
  const empty = (at: string) => `<c r="${at}" s="0"/>`
  const head = { A: 'Voucher Code', B: 'Coupon Set', C: 'Value (£)', D: 'Date Created', E: 'Issue Date', F: 'Expiry Date', G: 'New Website Transfer', ...headings }
  const parts = new Map<string, string>()
  Object.entries(tabs).forEach(([name, lines], n) => {
    const value = /\d+/.exec(name)?.[0] ?? ''
    const rows = lines.map((one, i) => {
      const r = i + 5
      const expires = one.expires ?? (one.sold ? monthsOn(one.sold, 6) : '')
      return `<row r="${r}" spans="1:8">${[
        shared(`A${r}`, one.code, { plain: 0, green: 1, other: 2 }[one.colour ?? (one.sold ? 'green' : 'plain')]),
        shared(`B${r}`, 'A set & more'),
        number(`C${r}`, one.value ?? value),
        number(`D${r}`, dayNumber(one.made ?? '2026-10-17')),
        one.sold ? number(`E${r}`, dayNumber(one.sold)) : empty(`E${r}`),
        `<c r="F${r}" s="0"><f>IF(E${r}="","",EDATE(E${r},6))</f><v>${expires === '' ? '' : dayNumber(expires)}</v></c>`,
        shared(`G${r}`, one.transfer ?? 'Not transferred'),
      ].join('')}</row>`
    })
    parts.set(`xl/worksheets/sheet${n + 1}.xml`, `<worksheet><sheetData><row r="1">${shared('A1', 'The register')}</row><row r="2"/><row r="4">${Object.entries(head).map(([column, text]) => shared(`${column}4`, text)).join('')}</row>${rows.join('')}</sheetData></worksheet>`)
  })
  const names = Object.keys(tabs)
  parts.set('xl/workbook.xml', `<workbook><sheets>${names.map((name, n) => `<sheet name="${name}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`).join('')}</sheets></workbook>`)
  parts.set('xl/_rels/workbook.xml.rels', `<Relationships>${names.map((_, n) => `<Relationship Id="rId${n + 1}" Type="worksheet" Target="worksheets/sheet${n + 1}.xml"/>`).join('')}</Relationships>`)
  parts.set('xl/sharedStrings.xml', `<sst>${strings.map((text) => `<si><t>${text.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`)
  parts.set('xl/styles.xml', '<styleSheet><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor theme="9" tint="0.4"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellStyleXfs><xf fillId="2"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fillId="0"/><xf numFmtId="0" fillId="1" applyFill="1"><alignment/></xf><xf numFmtId="0" fillId="2"/></cellXfs></styleSheet>')
  return parts
}
const read = (tabs: Record<string, Line[]>, headings?: Record<string, string>) => {
  const parts = register(tabs, headings)
  return vouchersOf((name: string) => parts.get(name) ?? '')
}

const SOLD = 'TPWC-A0001'
const SOLD_40 = 'TPWC-B0001'
const UNSOLD = 'TPWC-A0002'
const UNSOLD_40 = 'TPWC-B0002'
const PLAIN = 'TPWC-A0003'
const TABS: Record<string, Line[]> = {
  '£20 Gift Vouchers': [{ code: SOLD, sold: '2026-10-31' }, { code: UNSOLD, colour: 'green' }, { code: PLAIN }],
  '£40 Gift Vouchers': [{ code: SOLD_40, sold: '2026-11-10' }, { code: UNSOLD_40, colour: 'green' }],
}
const EVERY = [SOLD, UNSOLD, PLAIN, SOLD_40, UNSOLD_40]
/** The pull from Wix, as briefs/W127-logs/tools/wix-coupons.js words it. */
const pull = (used: string[], codes: string[] = EVERY) => `coupons,${codes.length}\nchecksum,${sha256(codes.map((code) => codeKey(code)).sort().join('|'))}\n${used.map((code) => `used,${usedKey(code)},1\n`).join('')}END\n`
const noCode = (text: string) => {
  for (const code of EVERY) for (const part of [code, codeKey(code), code.slice(5)]) expect(text).not.toContain(part)
}

describe('reading the register', () => {
  it('each voucher by its tab and row, with its dates, its colour and its expiry', () => {
    const vouchers = read(TABS)
    expect(vouchers.map((one) => [one.place, one.code, one.value, one.made, one.sold, one.expires, one.green])).toEqual([
      ['£20 row 5', SOLD, 20, '2026-10-17', '2026-10-31', '2027-04-30', true],
      ['£20 row 6', UNSOLD, 20, '2026-10-17', null, null, true],
      ['£20 row 7', PLAIN, 20, '2026-10-17', null, null, false],
      ['£40 row 5', SOLD_40, 40, '2026-10-17', '2026-11-10', '2027-05-10', true],
      ['£40 row 6', UNSOLD_40, 40, '2026-10-17', null, null, true],
    ])
  })

  it.each([
    ['2026-10-31', '2027-04-30'],
    ['2026-08-31', '2027-02-28'],
    ['2027-08-31', '2028-02-29'],
    ['2026-12-18', '2027-06-18'],
  ])('six months on from %s is %s, as Excel and Postgres have it', (day, later) => expect(monthsOn(day, 6)).toBe(later))

  it.each<[string, Line, string]>([
    ['a code in another form', { code: 'TPWC-A00012' }, 'not a code in the usual form'],
    ['a value that isn’t its tab’s', { code: SOLD, value: '25' }, 'its value isn’t its tab’s'],
    ['a colour nobody told us about', { code: SOLD, colour: 'other' }, 'its code has a colour I don’t know'],
  ])('%s is refused by its tab and row, with no code in the words', (_name, line, words) => {
    let said = ''
    try {
      read({ '£20 Gift Vouchers': [line] })
    } catch (err) {
      said = (err as Error).message
    }
    expect(said).toBe(`The register can’t be read:\n- £20 row 5: ${words}`)
  })

  it('another tab, and other columns, are refused', () => {
    expect(() => read({ Notes: [] })).toThrow('a tab I don’t know: Notes')
    expect(() => read(TABS, { E: 'Sold' })).toThrow('The £20 tab has other columns than expected: E.')
    expect(() => read({ '£20 Gift Vouchers': [] })).toThrow('no vouchers')
  })
})

describe('the vouchers as gift cards', () => {
  let environment: ReplayEnvironment
  const db = () => environment.database.db
  const rows = <R = Record<string, unknown>>(sql: string, params: string[] = []): Promise<R[]> => db().query<R>(sql, params)
  const run = (tabs = TABS) =>
    db().transaction(async (tx) => {
      await holdForWriting(tx)
      const facts = await readFacts(tx)
      const plan = planOf(read(tabs), facts)
      const batch: string = await writePlan(tx, plan)
      return { batch, report: reportOf(plan, facts, batch) }
    })
  const usedRun = (used: string[], write = true) =>
    db().transaction(async (tx) => {
      const result = await switchOffUsed(tx, usedOnWix(pull(used), read(TABS)), { write })
      return { ...result, report: usedReportOf(result, write) }
    })
  const card = async (code: string) =>
    (await rows<{ id: string; value: string; balance: string; issued: string; expires: string; voided: boolean; name: string }>('SELECT id, original_value::text AS value, remaining_balance::text AS balance, issue_date::text AS issued, expiry_date::text AS expires, voided, recipient_name AS name FROM gift_cards WHERE code = $1', [code]))[0]
  const DAY = '10000000-0000-4000-8000-0000000127b1'
  const pay = async (typed: string) => {
    const answer = await quoteBag(
      db(),
      { mode: 'checkout', bookings: [{ lineId: 'b', session: DAY, people: 1, guests: [{ name: 'Sam Test', dateOfBirth: '1990-01-01' }] }], codes: [typed] },
      null,
      { codeLimiter: null }
    )
    return answer.checkout?.codes.map((one) => [one.kind, one.used, one.left, one.problem?.reason ?? null])
  }
  const switchOn = async (code: string, months: number) =>
    extendGiftCard(db(), (await card(code))?.id as string, { extendByMonths: months }, { actor: { type: 'staff', id: '70000000-0000-4000-8000-000000000127', canIssueRefunds: true }, requestId: 'w127' })

  beforeAll(async () => {
    environment = await startReplay()
    await seed(db(), new FakeStripe())
    await insert(db(), 'sessions', { id: DAY, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, start_time: '2026-11-15 10:00:00+00', end_time: '2026-11-15 11:00:00+00' })
    await rows("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2027-03-15')")
  })
  afterAll(() => environment.stop())
  beforeEach(() =>
    environment.database.pg.exec(`RESET ROLE;
      DELETE FROM public.import_rows; DELETE FROM public.import_batches; DELETE FROM public.audit_log WHERE entity_type = 'gift_card';
      DELETE FROM public.gift_card_redemptions WHERE gift_card_id IN (SELECT id FROM public.gift_cards WHERE code ILIKE 'TPWC%');
      DELETE FROM public.gift_cards WHERE code ILIKE 'TPWC%'; DELETE FROM public.promo_codes WHERE code ILIKE 'TPWC%';
      SET ROLE paddock_worker;`)
  )

  it('a sold one is live for six months from its sale, a green unsold one is switched off, a plain one is left out', async () => {
    const { report } = await run()
    expect(await card(SOLD)).toMatchObject({ value: '20.00', balance: '20.00', issued: '2026-10-31', expires: '2027-04-30', voided: false, name: 'Paper voucher' })
    expect(await card(SOLD_40)).toMatchObject({ value: '40.00', balance: '40.00', issued: '2026-11-10', expires: '2027-05-10', voided: false })
    expect(await card(UNSOLD)).toMatchObject({ value: '20.00', balance: '20.00', issued: '2026-10-17', expires: '2026-10-17', voided: true, name: 'Paper voucher' })
    expect(await card(PLAIN)).toBeUndefined()
    expect(await rows("SELECT DISTINCT type, origin, fulfillment_method, recipient_email, purchaser_id, redeemed_at FROM gift_cards WHERE code ILIKE 'TPWC%'")).toEqual([
      { type: 'monetary', origin: 'customer_purchase', fulfillment_method: 'digital', recipient_email: null, purchaser_id: null, redeemed_at: null },
    ])
    expect(await rows("SELECT wix_id, made, details->>'paper' AS paper FROM import_rows ORDER BY wix_id")).toEqual([
      { wix_id: '£20 row 5', made: true, paper: 'sold' },
      { wix_id: '£20 row 6', made: true, paper: 'unsold' },
      { wix_id: '£40 row 5', made: true, paper: 'sold' },
      { wix_id: '£40 row 6', made: true, paper: 'unsold' },
    ])
    expect(await rows("SELECT count(*)::int AS n FROM audit_log WHERE action = 'gift_card.imported' AND actor_id = 'paper-vouchers'")).toEqual([{ n: 4 }])
    expect(report).toContain('- Sold, switched on: 2, worth £60.00 (1 x £20, 1 x £40)\n  - they expire between 2027-04-30 and 2027-05-10; expired already: 0')
    expect(report).toContain('- Not sold, switched off: 2, worth £60.00 (1 x £20, 1 x £40)')
    expect(report).toContain('- Left out (not written on a card): 1')
    noCode(report)
    noCode(JSON.stringify(await rows('SELECT wix_id, details FROM import_rows')) + JSON.stringify(await rows("SELECT details FROM audit_log WHERE entity_type = 'gift_card'")))
  })

  it.each([SOLD, SOLD.toLowerCase(), 'tpwc a0001', 'TPWCA0001', 'TPWC–A0001'])('a sold one pays on the website and is found at the desk, typed as %s', async (typed) => {
    await run()
    expect(await pay(typed)).toEqual([['gift_card', '20.00', '0.00', null]])
    expect((await listGiftCards(db(), typed)).map((row) => [row.code, row.voided])).toEqual([[SOLD, false]])
  })

  it('an unsold one pays for nothing until staff switch it on; its six months start that day', async () => {
    await run()
    expect(await pay(UNSOLD)).toEqual([['gift_card', null, null, 'not_recognised']])
    expect((await listGiftCards(db(), UNSOLD)).map((row) => [row.voided, row.reactivate_refused])).toEqual([[true, null]])
    expect((await listGiftCards(db(), 'paper voucher')).length).toBe(4)
    await switchOn(UNSOLD, 6)
    expect(await card(UNSOLD)).toMatchObject({ balance: '20.00', expires: '2027-05-10', voided: false })
    expect(await pay(UNSOLD)).toEqual([['gift_card', '20.00', '0.00', null]])
  })

  it('one month pressed by mistake is put right with five more', async () => {
    await run()
    await switchOn(UNSOLD, 1)
    await switchOn(UNSOLD, 5)
    expect((await card(UNSOLD))?.expires).toBe('2027-05-10')
  })

  it('a second run is refused, whatever the register says now, and writes nothing', async () => {
    await run()
    await expect(run({ '£20 Gift Vouchers': [{ code: 'TPWC-A0009', colour: 'green' }] })).rejects.toThrow('The paper vouchers are here already (4). Nothing was written.')
    expect(await rows("SELECT count(*)::int AS n FROM gift_cards WHERE code ILIKE 'TPWC%'")).toEqual([{ n: 4 }])
  })

  it.each([
    ['gift card', "INSERT INTO gift_cards (code, type, original_value, remaining_balance, origin, expiry_date) VALUES ('tpwc a0002', 'monetary', 5, 5, 'customer_purchase', '2030-01-01')", 'a gift card here has the same code'],
    ['promo code', "INSERT INTO promo_codes (code, discount_type, discount_value) VALUES ('TPWC-A0002', 'percentage', 10)", 'a promo code here has the same code'],
  ])('a code in use already as a %s stops the whole run', async (_kind, sql, words) => {
    await rows(sql)
    await expect(run()).rejects.toThrow(`Nothing was written. Put these right in the register first:\n- £20 row 6: ${words}`)
    expect(await rows('SELECT count(*)::int AS n FROM import_rows')).toEqual([{ n: 0 }])
    expect(await card(SOLD)).toBeUndefined()
  })

  it.each<[string, Line[], string]>([
    ['the same code twice', [{ code: SOLD, colour: 'green' }, { code: SOLD }], '£20 row 6: the same code as £20 row 5'],
    ['sold and not green', [{ code: SOLD, sold: '2026-10-31', colour: 'plain' }], '£20 row 5: sold, but not marked green'],
    ['sold tomorrow', [{ code: SOLD, sold: '2026-11-11' }], '£20 row 5: its issue date is still to come'],
    ['another expiry', [{ code: SOLD, sold: '2026-10-31', expires: '2027-05-01' }], '£20 row 5: its expiry isn’t 6 months after its issue date'],
    ['made today', [{ code: SOLD, colour: 'green', made: '2026-11-10' }], '£20 row 5: its created date isn’t in the past'],
    ['transferred already', [{ code: SOLD, colour: 'green', transfer: 'Transferred' }], '£20 row 5: New Website Transfer isn’t “Not transferred”'],
  ])('%s is refused', async (_name, lines, words) => {
    await expect(run({ '£20 Gift Vouchers': lines })).rejects.toThrow(`Put these right in the register first:\n- ${words}`)
  })

  it('the import’s undo takes them out, and keeps one that was spent and one staff switched on', async () => {
    const { batch } = await run()
    await rows('UPDATE gift_cards SET remaining_balance = 5 WHERE code = $1', [SOLD])
    await switchOn(UNSOLD, 6)
    const out = await db().transaction((tx) => undoBatch(tx, batch, { write: true }))
    expect(out.removed).toMatchObject({ gift_card: 2 })
    expect(out.kept.map((row: { id: string }) => row.id).sort()).toEqual(['£20 row 5', '£20 row 6'])
    expect([(await card(SOLD))?.balance, (await card(UNSOLD))?.voided, await card(SOLD_40), await card(UNSOLD_40)]).toEqual(['5.00', false, undefined, undefined])
  })

  it('after a clean undo it can be run again', async () => {
    const { batch } = await run()
    expect((await db().transaction((tx) => undoBatch(tx, batch, { write: true }))).kept).toEqual([])
    await run()
    expect((await card(SOLD))?.balance).toBe('20.00')
  })

  describe('used on Wix since', () => {
    it('its gift card is switched off and emptied, so Reactivate can’t bring the money back; the rest are left alone', async () => {
      await run()
      const before = await card(SOLD_40)
      const dry = await usedRun([SOLD], false)
      expect(dry.report).toContain('## To switch off (1)\n- £20 row 5: £20.00 to take off it')
      expect((await card(SOLD))?.voided).toBe(false)

      const real = await usedRun([SOLD])
      expect(real.report).toContain('- Paper vouchers here: 4\n- Used on Wix: 1\n- Gift cards switched off: 1')
      expect(real.report).toContain('## Switched off (1)\n- £20 row 5: £20.00 taken off it')
      expect(real.report).not.toContain('SPENT TWICE')
      noCode(dry.report + real.report)
      expect(await card(SOLD)).toMatchObject({ value: '20.00', balance: '0.00', voided: true, name: 'Paper voucher (used on Wix)' })
      expect(await card(SOLD_40)).toEqual(before)
      expect(await pay(SOLD)).toEqual([['gift_card', null, null, 'not_recognised']])
      await switchOn(SOLD, 6)
      expect(await pay(SOLD)).toEqual([['gift_card', null, null, 'no_balance']])
      expect(await rows("SELECT details->>'register' AS at, details->>'balanceBefore' AS was FROM audit_log WHERE action = 'gift_card.used_on_wix'")).toEqual([{ at: '£20 row 5', was: '20.00' }])
    })

    it('one spent here as well is called out; one not switched on and one never brought are said', async () => {
      await run()
      await rows('UPDATE gift_cards SET remaining_balance = 5 WHERE code = $1', [SOLD])
      const { report } = await usedRun([SOLD, UNSOLD_40, PLAIN])
      expect(report).toContain('SPENT TWICE: on Wix and here as well, for a person to look at (1)\n- £20 row 5: £15.00 spent here')
      expect(report).toContain('- £40 row 6: £40.00 taken off it (not switched on yet)')
      expect(report).toContain('never brought here: nothing to do (1)\n- £20 row 7')
    })

    it('all of it spent here before the check is called out too', async () => {
      await run()
      await rows('UPDATE gift_cards SET remaining_balance = 0 WHERE code = $1', [SOLD])
      expect((await usedRun([SOLD])).report).toContain('- £20 row 5: £20.00 spent here')
    })

    it('a second run changes nothing', async () => {
      await run()
      await usedRun([SOLD])
      const once = await card(SOLD)
      const again = await usedRun([SOLD])
      expect(again.off).toEqual([])
      expect(again.report).toContain('## Switched off by an earlier run (1)\n- £20 row 5')
      expect(await card(SOLD)).toEqual(once)
      expect(await rows("SELECT count(*)::int AS n FROM audit_log WHERE action = 'gift_card.used_on_wix'")).toEqual([{ n: 1 }])
    })

    it('before the vouchers are here, it says so', async () => {
      await expect(usedRun([SOLD])).rejects.toThrow('The paper vouchers aren’t here yet')
    })
  })
})

describe('the file from Wix', () => {
  const vouchers = read(TABS)
  it.each([
    ['cut short', pull([SOLD]).replace('END\n', ''), 'cut short'],
    ['a coupon missing', pull([], EVERY.slice(1)), 'has 4 coupons, and they aren’t exactly the register’s 5'],
    ['a coupon swapped for another', pull([], [...EVERY.slice(1), 'TPWC-Z0001']), 'has 5 coupons, and they aren’t exactly the register’s 5'],
    ['a used one nobody knows', pull(['TPWC-Z0001']), 'isn’t in the register'],
    ['something else', 'id,code\nEND\n', 'isn’t in the form expected'],
  ])('%s is refused', (_name, text, words) => expect(() => usedOnWix(text, vouchers)).toThrow(words))

  it('none used is none', () => expect(usedOnWix(pull([]), vouchers)).toEqual([]))
})

describe('the tool itself, on real Postgres', () => {
  let pg: RealPostgres
  let folder: string
  const tool = promisify(execFile)
  const run = (file: string, ...args: string[]) => tool(process.execPath, [file, ...args], { env: { ...process.env, IMPORT_DATABASE_URL: pg.workerUrl } })
  const put = (name: string, text: string) => {
    writeFileSync(path.join(folder, name), text)
    return path.join(folder, name)
  }
  const cards = async () => (await pg.admin`SELECT count(*)::int AS n FROM public.gift_cards`)[0]?.['n'] as number

  beforeAll(async () => {
    pg = await startRealPostgres()
    folder = mkdtempSync(path.join(tmpdir(), 'paper-vouchers-'))
    // This clock is the real one, so a sale far enough back to stay in the past.
    for (const [name, text] of register({ '£20 Gift Vouchers': [{ code: SOLD, made: '2026-01-05', sold: '2026-01-10' }, { code: UNSOLD, made: '2026-01-05', colour: 'green' }, { code: PLAIN, made: '2026-01-05' }] })) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
      writeFileSync(path.join(folder, name), text)
    }
    execFileSync('/usr/bin/zip', ['-q', '-r', 'register.xlsx', 'xl'], { cwd: folder })
  }, 120_000)
  afterAll(() => pg.stop())

  it('a dry run writes nothing; the real run, the check and the undo say what they did, with no code in any of it', async () => {
    const file = path.join(folder, 'register.xlsx')
    const dry = await run(TOOL, file)
    expect(dry.stdout).toContain('# Paper vouchers: dry run (nothing written)')
    expect(await cards()).toBe(0)

    // A report's file that is there already stops it before anything is written, and is left as it was.
    await expect(run(TOOL, file, '--write', '--report', put('old.md', 'old'))).rejects.toMatchObject({ stderr: 'Stopped: The report’s file is there already: give a new name. Nothing was done.\n' })
    expect([await cards(), readFileSync(path.join(folder, 'old.md'), 'utf8')]).toEqual([0, 'old'])

    const real = await run(TOOL, file, '--write', '--report', path.join(folder, 'report.md'))
    expect(await cards()).toBe(2)
    expect(readFileSync(path.join(folder, 'report.md'), 'utf8')).toBe(real.stdout)
    await expect(run(TOOL, file, '--write')).rejects.toMatchObject({ code: 1, stderr: 'Stopped: The paper vouchers are here already (2). Nothing was written.\n' })

    const codes = [SOLD, UNSOLD, PLAIN]
    const none = await run(TOOL, file, '--used', put('none.txt', pull([], codes)), '--write')
    expect(none.stdout).toContain('- Used on Wix: 0\n- Gift cards switched off: 0')
    const usedDry = await run(TOOL, file, '--used', put('used.txt', pull([SOLD], codes)))
    expect((await pg.admin`SELECT count(*)::int AS n FROM public.gift_cards WHERE remaining_balance = 0`)[0]?.['n']).toBe(0)
    const used = await run(TOOL, file, '--used', put('used.txt', pull([SOLD], codes)), '--write')
    expect((await pg.admin`SELECT count(*)::int AS n FROM public.gift_cards WHERE remaining_balance = 0 AND voided`)[0]?.['n']).toBe(1)

    const batch = /Batch: ([0-9a-f-]{36})/.exec(real.stdout)?.[1] as string
    const undone = await run(IMPORT_TOOL, '--undo', batch, '--write')
    expect(undone.stdout).toContain('- Gift cards: 1')
    expect(undone.stdout).toContain('used here since (1)\n- Gift cards: £20 row 5')
    expect(await cards()).toBe(1)
    for (const one of [dry, real, none, usedDry, used, undone]) noCode(one.stdout)
  }, 60_000)

  it('refuses what it doesn’t know', async () => {
    await expect(run(TOOL)).rejects.toMatchObject({ code: 1, stderr: 'Stopped: Give the register, an .xlsx file.\n' })
    await expect(run(TOOL, 'a.xlsx', '--undo')).rejects.toMatchObject({ stderr: 'Stopped: I don’t know what --undo is.\n' })
  })
})
