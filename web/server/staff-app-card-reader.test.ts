import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { staffAppDir } from './rules/testing/staff-app-dir'

// Brief W130 (WQ468): the staff app takes payments on the club's real card reader. The Worker's answer (the connection
// token's, rules/orders/reader.test.ts) says where the reader is and whether to look for Stripe's simulated one; the staff
// app's readerConnection.ts follows it. Run here against a made-up Terminal SDK: the staff app has no test runner.

const appDir = staffAppDir()
const reader = () => import(/* @vite-ignore */ path.join(appDir, 'frontend/utils/readerConnection'))

type FakeReader = { id: string; label: string; serial_number: string; status: 'online' | 'offline' | null }
const desk: FakeReader = { id: 'tmr_desk', label: 'Front desk', serial_number: 'S1', status: 'online' }
const bar: FakeReader = { id: 'tmr_bar', label: '', serial_number: 'S2', status: 'online' }
const off: FakeReader = { id: 'tmr_off', label: 'Spare', serial_number: 'S3', status: 'offline' }

const terminalWith = (readers: FakeReader[], connect: (reader: FakeReader) => unknown = (found) => ({ reader: found })) => ({
  discoverReaders: vi.fn(async () => ({ discoveredReaders: readers }) as unknown),
  connectReader: vi.fn(async (found: FakeReader) => connect(found)),
  setSimulatorConfiguration: vi.fn(),
})
const LIVE = { locationId: 'tml_club', simulated: false }
const neverAsked = () => Promise.reject(new Error('staff were asked to pick'))

describe('finding and connecting to the reader', () => {
  it('a live key: the real readers at the Worker\'s location, never the simulated one; a test key: the simulated one', async () => {
    const { connectToReader } = await reader()
    const live = terminalWith([desk])
    expect(await connectToReader(live, LIVE, neverAsked)).toBe(desk)
    expect(live.discoverReaders.mock.calls).toEqual([[{ location: 'tml_club', simulated: false }]])
    const test = terminalWith([desk])
    await connectToReader(test, { ...LIVE, simulated: true }, neverAsked)
    expect(test.discoverReaders.mock.calls).toEqual([[{ location: 'tml_club', simulated: true }]])
  })

  it('one online: connected straight away, a switched-off one not counted; a reader that gives no status is tried', async () => {
    const { connectToReader } = await reader()
    const terminal = terminalWith([off, desk])
    await connectToReader(terminal, LIVE, neverAsked)
    expect(terminal.connectReader.mock.calls).toEqual([[desk]])
    const unsaid = { ...desk, status: null }
    expect(await connectToReader(terminalWith([unsaid]), LIVE, neverAsked)).toBe(unsaid)
  })

  it('more than one online: staff pick by label (the serial number when it has none); closing the list connects to nothing', async () => {
    const { connectToReader } = await reader()
    const terminal = terminalWith([desk, bar, off])
    const choose = vi.fn(async () => 'tmr_bar' as string | null)
    expect(await connectToReader(terminal, LIVE, choose)).toBe(bar)
    expect(choose.mock.calls).toEqual([[[{ id: 'tmr_desk', label: 'Front desk' }, { id: 'tmr_bar', label: 'S2' }]]])
    terminal.connectReader.mockClear()
    expect(await connectToReader(terminal, LIVE, async () => null)).toBeNull()
    expect(terminal.connectReader).not.toHaveBeenCalled()
  })

  it.each([['none registered', []], ['only a switched-off one', [off]]])('%s: the words say to check it', async (_, readers) => {
    const { connectToReader } = await reader()
    const terminal = terminalWith(readers)
    await expect(connectToReader(terminal, LIVE, neverAsked)).rejects.toThrow("Reader not found: check it's on and connected to Wi-Fi.")
    expect(terminal.connectReader).not.toHaveBeenCalled()
  })

  it("Stripe's own errors: its words when looking; when the reader can't be reached, what to check; its words otherwise", async () => {
    const { connectToReader } = await reader()
    const looking = { ...terminalWith([]), discoverReaders: vi.fn(async () => ({ error: { code: 'failed_fetch_connection_token', message: 'No token.' } })) }
    await expect(connectToReader(looking, LIVE, neverAsked)).rejects.toThrow('No token.')
    for (const code of ['network_error', 'network_timeout']) {
      const unreachable = terminalWith([desk], () => ({ error: { code, message: 'Could not communicate with the Reader.' } }))
      await expect(connectToReader(unreachable, LIVE, neverAsked)).rejects.toThrow(/^Found Front desk but couldn't connect to it: check this computer is on the same Wi-Fi/)
    }
    const updating = terminalWith([desk], () => ({ error: { code: 'invalid_reader_version', message: 'The reader is updating.' } }))
    await expect(connectToReader(updating, LIVE, neverAsked)).rejects.toThrow('The reader is updating.')
  })
})

describe('a live payment waits for the real tap', () => {
  it('the test card is given to the simulated reader only', async () => {
    const { presentSimulatedCard } = await reader()
    const terminal = terminalWith([])
    presentSimulatedCard(terminal, false)
    expect(terminal.setSimulatorConfiguration).not.toHaveBeenCalled()
    presentSimulatedCard(terminal, true)
    expect(terminal.setSimulatorConfiguration.mock.calls).toEqual([[{ testCardNumber: '4242424242424242' }]])
  })

  it('a charge and a card save both go through that guard, with what the Worker said when the reader connected', () => {
    const read = (file: string) => readFileSync(path.join(appDir, file), 'utf8')
    expect(read('frontend/utils/chargeViaReader.ts')).toContain('presentSimulatedCard(terminal, terminalStore.simulated)')
    expect(read('frontend/utils/saveCardViaReader.ts')).toContain('presentSimulatedCard(terminalStore.terminal, terminalStore.simulated)')
    expect(read('frontend/utils/terminalSingleton.ts')).toContain('this.simulated = setup.simulated')
  })
})

describe('getTerminalConnectionToken', () => {
  it("passes on the Worker's location and whether the reader is simulated", async () => {
    const data = { secret: 'pst_live_1', locationId: 'tml_club', simulated: false }
    vi.stubGlobal('paddockWorkerV1', { rawRequest: vi.fn(async () => ({ data: { ok: true, requestId: 'r', data } })) })
    try {
      const { default: fn } = await import(/* @vite-ignore */ path.join(appDir, 'backend/paddock/getTerminalConnectionToken'))
      expect(await fn({ user: { email: 'staff@example.com' } })).toEqual(data)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('no Terminal location or reader is written in the code', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : files(full)
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
    })
  it('neither in the staff app nor in the Worker; and only the guard names the test card or the simulator', () => {
    const staffApp = [...files(path.join(appDir, 'frontend')), ...files(path.join(appDir, 'backend/paddock'))]
    const worker = ['server', 'app', 'contracts', 'lib'].flatMap((dir) => files(path.join(__dirname, '..', dir)))
    expect(staffApp.length).toBeGreaterThan(100)
    expect(worker.length).toBeGreaterThan(100)
    expect([...staffApp, ...worker].filter((file) => /\b(tml|tmr)_[A-Za-z0-9]/.test(readFileSync(file, 'utf8')))).toEqual([])
    const simulator = staffApp.filter((file) => /setSimulatorConfiguration|simulated: true|4242424242424242/.test(readFileSync(file, 'utf8')))
    expect(simulator.map((file) => path.relative(appDir, file))).toEqual(['frontend/utils/readerConnection.ts'])
  })
})
