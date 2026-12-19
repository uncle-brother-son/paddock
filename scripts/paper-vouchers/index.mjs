// Brief W127: the club's paper gift vouchers as gift cards here, once. Run from the paddock repo:
//
//   node scripts/paper-vouchers/index.mjs <register.xlsx>                          a dry run: reads, writes nothing
//   node scripts/paper-vouchers/index.mjs <register.xlsx> --write                  the real run
//   node scripts/paper-vouchers/index.mjs <register.xlsx> --used <wix file>        which were used on Wix since, a dry run
//   node scripts/paper-vouchers/index.mjs <register.xlsx> --used <wix file> --write  switches those off here
//   ... --report <file>                                                            the report into a new file too
//
// The undo is the Wix import's: node scripts/import-wix/index.mjs --undo <batch id> [--write]. Reports hold counts, tabs and
// rows, never a code. The connection is the one in web/.env.local, or the one in IMPORT_DATABASE_URL.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRegister } from './register.mjs'
import { holdForWriting, planOf, readFacts, reportOf, switchOffUsed, usedOnWix, usedReportOf, writePlan } from './vouchers.mjs'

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

function argumentsOf(args) {
  const asked = { register: null, used: null, write: false, report: null }
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--write') asked.write = true
    else if (args[i] === '--used') asked.used = args[(i += 1)] ?? ''
    else if (args[i] === '--report') asked.report = args[(i += 1)] ?? ''
    else if (args[i].startsWith('--') || asked.register !== null) throw new Error(`I don’t know what ${args[i]} is.`)
    else asked.register = args[i]
  }
  if (asked.register === null) throw new Error('Give the register, an .xlsx file.')
  if (asked.used === '' || asked.report === '') throw new Error('--used and --report each need a file.')
  // Before anything is written, not after: a real run that then stopped here would read as one that did nothing.
  if (asked.report !== null && existsSync(asked.report)) throw new Error('The report’s file is there already: give a new name. Nothing was done.')
  return asked
}

async function main() {
  const asked = argumentsOf(process.argv.slice(2))
  const vouchers = readRegister(path.resolve(asked.register))
  const used = asked.used === null ? null : usedOnWix(readFileSync(path.resolve(asked.used), 'utf8'), vouchers)
  const postgres = createRequire(path.join(WEB, 'package.json'))('postgres')
  const sql = postgres(connectionString(), { max: 1, connect_timeout: 15, onnotice: () => {} })
  try {
    const report = await sql.begin(asked.write ? 'read write' : 'read only', async (tx) => {
      const q = { query: async (text, params = []) => Array.from(await tx.unsafe(text, params)) }
      await q.query("SELECT set_config('lock_timeout', '10s', true), set_config('statement_timeout', '60s', true)")
      if (asked.write) await holdForWriting(q)
      if (used) return usedReportOf(await switchOffUsed(q, used, asked), asked.write)
      const facts = await readFacts(q)
      const plan = planOf(vouchers, facts)
      return reportOf(plan, facts, asked.write ? await writePlan(q, plan) : null)
    })
    process.stdout.write(report)
    // Never over a file that is there.
    if (asked.report) writeFileSync(asked.report, report, { flag: 'wx' })
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((err) => {
  // Postgres puts a refused row's values in `detail`, which could be a code, and unzip's own error holds the command only.
  process.stderr.write(`Stopped: ${err instanceof Error ? err.message : 'unknown'}\n`)
  process.exitCode = 1
})
