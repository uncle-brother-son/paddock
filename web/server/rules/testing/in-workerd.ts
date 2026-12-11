// Brief W92o3 (the W92o review's S6): a file of ours run in Cloudflare's own runtime (workerd, which wrangler brings) with
// a limit on its memory, for what only shows there: a test in Node has no limit, and a Worker has 128 MB. The file is
// bundled as wrangler bundles the Worker, with the Worker's own date and flags (wrangler.jsonc), and answers one request.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { builtinModules, createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { build, type Plugin } from 'esbuild'

const WEB = path.resolve(__dirname, '../../..')
const WORKERD = createRequire(path.join(WEB, 'package.json')).resolve('workerd/bin/workerd')
/** What wrangler.jsonc's `alias` swaps `server-only` and Prettier for. */
const EMPTY = path.join(WEB, 'node_modules/next/dist/compiled/server-only/empty.js')

const paths: Plugin = {
  name: 'paths',
  setup(to) {
    to.onResolve({ filter: /^@\// }, ({ path: name, kind }) => to.resolve(`./${name.slice(2)}`, { kind, resolveDir: WEB }))
    to.onResolve({ filter: /^cloudflare:/ }, ({ path: name }) => ({ path: name, external: true }))
    to.onResolve({ filter: /.*/ }, ({ path: name }) => {
      const plain = name.replace(/^node:/, '')
      return builtinModules.includes(plain) ? { path: `node:${plain}`, external: true } : undefined
    })
  },
}

const bundle = (entry: string, outfile: string) =>
  build({
    entryPoints: [path.join(WEB, entry)],
    bundle: true,
    outfile,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['browser', 'module', 'main'],
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { 'server-only': EMPTY, prettier: EMPTY, 'prettier/standalone': EMPTY, 'prettier/plugins/html': EMPTY },
    plugins: [paths],
    logLevel: 'error',
  })

/** The runtime's settings: the Worker's own date and flags, as wrangler.jsonc writes them, and the memory's limit. */
async function settings(megabytes: number): Promise<string> {
  const worker = await readFile(path.join(WEB, 'wrangler.jsonc'), 'utf8')
  const date = /"compatibility_date": ("[\d-]+")/.exec(worker)?.[1]
  const flags = /"compatibility_flags": (\[[^\]]*\])/.exec(worker)?.[1]
  if (!date || !flags) throw new Error('wrangler.jsonc’s compatibility_date or compatibility_flags isn’t where this reads it.')
  return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .theWorker)],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")],
  v8Flags = ["--max-old-space-size=${megabytes}"],
);
const theWorker :Workerd.Worker = (
  modules = [(name = "worker.mjs", esModule = embed "worker.mjs")],
  compatibilityDate = ${date},
  compatibilityFlags = ${flags},
);`
}

/**
 * One request to the `fetch` of `entry` (a file under web/), in a runtime of its own with `megabytes` of memory: its answer,
 * or null when the runtime stopped instead; and what the runtime said.
 */
export async function askInWorkerd(entry: string, ask: string, megabytes: number): Promise<{ answer: string | null; log: string }> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'paddock-workerd-'))
  const config = path.join(folder, 'config.capnp')
  await writeFile(config, await settings(megabytes))
  await bundle(entry, path.join(folder, 'worker.mjs'))
  const runtime = spawn(WORKERD, ['serve', '--control-fd=3', config], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })
  /** Where it says which port it was given (`--control-fd`). */
  const control = runtime.stdio[3] as Readable
  let log = ''
  for (const said of [runtime.stdout, runtime.stderr]) said?.on('data', (part: Buffer) => (log += part.toString()))
  const stopped = new Promise<void>((over) => runtime.on('close', () => over()))
  try {
    const port = await new Promise<string>((listening, failed) => {
      control.on('data', (part: Buffer) => {
        const found = /"port":(\d+)/.exec(part.toString())?.[1]
        if (found) listening(found)
      })
      void stopped.then(() => failed(new Error(`The runtime didn’t start: ${log}`)))
    })
    const answer = await fetch(`http://127.0.0.1:${port}${ask}`).then(
      (got) => got.text(),
      () => null
    )
    // What it said as it stopped comes after the request is dropped.
    if (answer === null) await stopped
    return { answer, log }
  } finally {
    runtime.kill('SIGKILL')
    await stopped
    await rm(folder, { recursive: true, force: true })
  }
}
