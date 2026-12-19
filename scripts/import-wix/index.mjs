// Brief W110: brings the Wix customers across. Run from the paddock repo:
//
//   node scripts/import-wix/index.mjs <folder>                        a dry run: reads the database, writes nothing
//   node scripts/import-wix/index.mjs <folder> --write                the real run
//   node scripts/import-wix/index.mjs --undo <batch id>               what the undo would take out
//   node scripts/import-wix/index.mjs --undo <batch id> --write       the undo
//   node scripts/import-wix/index.mjs <folder> --top-up               W125: what Wix has made or changed since, a dry run
//   node scripts/import-wix/index.mjs <folder> --top-up --write       the real top-up
//   ... --many                                                        a top-up that takes out or misses more than ten
//   ... --report <file>                                               the report into a new file too
//
// The report holds counts and Wix ids only. The connection is the one in web/.env.local, or the one in IMPORT_DATABASE_URL.
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { holdForWriting, migrationApplied, readFacts, undoBatch, writePlan } from './database.mjs'
import { readFolder } from './files.mjs'
import { makePlan } from './plan.mjs'
import { reportOf, undoReportOf } from './report.mjs'
import { readHere, takeOutChanged, topUpPlan, topUpReportOf } from './top-up.mjs'

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web')
const CONNECTION = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE'

/** The connection's address. Never printed, and never in an error: it holds the password. */
function connectionString() {
  if (process.env.IMPORT_DATABASE_URL) return process.env.IMPORT_DATABASE_URL
  const line = readFileSync(path.join(WEB, '.env.local'), 'utf8')
    .split('\n')
    .find((one) => one.startsWith(`${CONNECTION}=`))
  if (!line) throw new Error(`web/.env.local has no ${CONNECTION}.`)
  return line.slice(CONNECTION.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
}

function argumentsOf(list) {
  const asked = { folder: null, undo: null, write: false, report: null, topUp: false, many: false }
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '--write') asked.write = true
    else if (list[i] === '--top-up') asked.topUp = true
    else if (list[i] === '--many') asked.many = true
    else if (list[i] === '--undo') asked.undo = list[(i += 1)] ?? ''
    else if (list[i] === '--report') asked.report = list[(i += 1)] ?? ''
    else if (list[i].startsWith('--') || asked.folder !== null) throw new Error(`I don’t know what ${list[i]} is.`)
    else asked.folder = list[i]
  }
  if ((asked.folder === null) === (asked.undo === null)) throw new Error('Give a folder of Wix files, or --undo and a batch id.')
  if (asked.undo !== null && !/^[0-9a-f-]{36}$/.test(asked.undo)) throw new Error('--undo needs a batch id.')
  if (asked.report === '') throw new Error('--report needs a file.')
  if (asked.topUp && asked.undo !== null) throw new Error('--top-up and --undo don’t go together: an undo takes the top-up’s own batch id.')
  if (asked.many && !asked.topUp) throw new Error('--many is only for a --top-up.')
  return asked
}

/** One transaction: read only unless it writes, and everything or nothing. */
async function inOneTransaction(sql, write, work) {
  return sql.begin(write ? 'read write' : 'read only', async (tx) => {
    await tx.unsafe("SELECT set_config('lock_timeout', '10s', true), set_config('statement_timeout', '120s', true), set_config('TimeZone', 'UTC', true)")
    return work({ query: async (text, params = []) => Array.from(await tx.unsafe(text, params)) })
  })
}

/** W125: what Wix has made or changed since the main import. What changed goes out and comes back in the one transaction. */
async function topUp(q, files, facts, { write, many }) {
  const here = await readHere(q, { hold: write })
  const { plan, changes } = topUpPlan(files, facts, here, randomUUID, { many })
  if (write) await takeOutChanged(q, changes)
  const result = write ? await writePlan(q, plan, { source: files.source, today: facts.today }) : null
  const mode = write ? 'what the top-up’s own plan wrote (real run)' : 'what the top-up’s own plan would write (nothing written)'
  return topUpReportOf({ plan, changes }, write) + reportOf({ plan, files, facts, mode, result })
}

async function main() {
  const asked = argumentsOf(process.argv.slice(2))
  const files = asked.folder === null ? null : readFolder(path.resolve(asked.folder))
  const postgres = createRequire(path.join(WEB, 'package.json'))('postgres')
  const sql = postgres(connectionString(), { max: 1, connect_timeout: 15, onnotice: () => {} })
  try {
    const report = await inOneTransaction(sql, asked.write, async (q) => {
      if (asked.undo !== null) {
        if (asked.write) await holdForWriting(q)
        return undoReportOf(await undoBatch(q, asked.undo, { write: asked.write }), asked.write)
      }
      if (asked.write) {
        if (!(await migrationApplied(q))) throw new Error('Migration 055 is not applied: nothing was written.')
        await holdForWriting(q)
      }
      const facts = await readFacts(q, files)
      if (asked.topUp) return topUp(q, files, facts, asked)
      const plan = makePlan(files, facts, randomUUID)
      const result = asked.write ? await writePlan(q, plan, { source: files.source, today: facts.today }) : null
      return reportOf({ plan, files, facts, mode: asked.write ? 'real run' : 'dry run (nothing written)', result })
    })
    process.stdout.write(report)
    // Never over a file that is there: the report of a real run is the only record of its batch beside the database.
    if (asked.report) writeFileSync(asked.report, report, { flag: 'wx' })
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((err) => {
  // Postgres puts a refused row's values in `detail`, which could be somebody's address: only the message is shown.
  process.stderr.write(`Stopped: ${err instanceof Error ? err.message : 'unknown'}\n`)
  process.exitCode = 1
})
