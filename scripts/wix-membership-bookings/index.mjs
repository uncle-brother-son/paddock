// Brief W136 (WQ509): the bookings members made on Wix with their membership, once. Run from the paddock repo:
//
//   node scripts/wix-membership-bookings/index.mjs                            a dry run: reads, writes nothing
//   node scripts/wix-membership-bookings/index.mjs --write                    the real run; prints its id
//   node scripts/wix-membership-bookings/index.mjs --undo <run id>            what the undo would put back
//   node scripts/wix-membership-bookings/index.mjs --undo <run id> --write    the undo
//   ... --report <file>                                                       the report into a new file too
//
// It prints counts only. The connection is the one in web/.env.local, or the one in IMPORT_DATABASE_URL.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { holdForWriting, planOf, readFacts, reportOf, undoRun, writePlan } from './bookings.mjs'

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web')
const CONNECTION = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE'
const RUN_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** The connection's address. Never printed, and never in an error: it holds the password. */
function connectionString() {
  if (process.env.IMPORT_DATABASE_URL) return process.env.IMPORT_DATABASE_URL
  const line = readFileSync(path.join(WEB, '.env.local'), 'utf8')
    .split('\n')
    .find((one) => one.startsWith(`${CONNECTION}=`))
  if (!line) throw new Error(`web/.env.local has no ${CONNECTION}.`)
  return line.slice(CONNECTION.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
}

function argumentsOf(args) {
  const asked = { undo: null, write: false, report: null }
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--write') asked.write = true
    else if (args[i] === '--undo') asked.undo = args[(i += 1)] ?? ''
    else if (args[i] === '--report') asked.report = args[(i += 1)] ?? ''
    else throw new Error(`I don’t know what ${args[i]} is.`)
  }
  if (asked.undo !== null && !RUN_ID.test(asked.undo)) throw new Error('--undo needs the run’s id.')
  if (asked.report === '') throw new Error('--report needs a file.')
  // Before anything is written, not after: a real run that then stopped here would read as one that did nothing.
  if (asked.report !== null && existsSync(asked.report)) throw new Error('The report’s file is there already: give a new name. Nothing was done.')
  return asked
}

async function main() {
  const asked = argumentsOf(process.argv.slice(2))
  const postgres = createRequire(path.join(WEB, 'package.json'))('postgres')
  const sql = postgres(connectionString(), { max: 1, connect_timeout: 15, onnotice: () => {} })
  try {
    const report = await sql.begin(asked.write ? 'read write' : 'read only', async (tx) => {
      const q = { query: async (text, params = []) => Array.from(await tx.unsafe(text, params)) }
      await q.query("SELECT set_config('lock_timeout', '10s', true), set_config('statement_timeout', '60s', true)")
      if (asked.write) await holdForWriting(q)
      const facts = await readFacts(q, { hold: asked.write })
      if (asked.undo !== null) return undoRun(q, facts, asked.undo, asked)
      const plan = planOf(facts)
      return reportOf(facts, plan, asked.write ? await writePlan(q, facts, plan) : null)
    })
    process.stdout.write(report)
    // Never over a file that is there.
    if (asked.report) writeFileSync(asked.report, report, { flag: 'wx' })
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((err) => {
  // The message only: Postgres puts a refused row's own values in `detail`.
  process.stderr.write(`Stopped: ${err instanceof Error ? err.message : 'unknown'}\n`)
  process.exitCode = 1
})
