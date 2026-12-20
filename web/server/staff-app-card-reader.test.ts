import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { staffAppDir } from './rules/testing/staff-app-dir'

// Brief W131 (WQ477): the staff app's side of the card reader. The Worker drives the reader through Stripe; the app picks
// one, asks, waits and cancels (frontend/utils/readerConnection.ts). Run here against made-up backend functions: the
// staff app has no test runner. The Worker's side is rules/payments/card-reader.test.ts.

const appDir = staffAppDir()
const reader = () => import(/* @vite-ignore */ path.join(appDir, 'frontend/utils/readerConnection'))
const read = (file: string) => readFileSync(path.join(appDir, file), 'utf8')

type Reader = { id: string; label: string; status: 'online' | 'offline' }
const desk: Reader = { id: 'r_desk', label: 'Front desk', status: 'online' }
const bar: Reader = { id: 'r_bar', label: 'Bar', status: 'online' }
const off: Reader = { id: 'r_off', label: 'Spare', status: 'offline' }
const neverAsked = () => Promise.reject(new Error('staff were asked to pick'))
const NOT_FOUND = "Reader not found: check it's on and connected to Wi-Fi."

afterEach(() => vi.unstubAllGlobals())

describe('picking the reader', () => {
  it('one online: that one, with nobody asked; a switched-off one is not counted', async () => {
    const { pickReader } = await reader()
    expect(await pickReader([off, desk], null, neverAsked)).toBe(desk)
  })

  it("more than one: this device's last reader when it is online; otherwise staff pick from the ones online", async () => {
    const { pickReader } = await reader()
    expect(await pickReader([desk, bar, off], 'r_bar', neverAsked)).toBe(bar)
    const choose = vi.fn(async () => 'r_bar' as string | null)
    expect(await pickReader([desk, bar, off], 'r_off', choose)).toBe(bar)
    expect(choose.mock.calls).toEqual([[[desk, bar]]])
    expect(await pickReader([desk, bar], null, async () => null)).toBeNull()
    await expect(pickReader([desk, bar], null, async () => 'r_gone')).rejects.toThrow(NOT_FOUND)
  })

  it.each([['none', []], ['only a switched-off one', [off]]])('%s: the words say to check it', async (_, readers) => {
    const { pickReader } = await reader()
    await expect(pickReader(readers, 'r_off', neverAsked)).rejects.toThrow(NOT_FOUND)
  })
})

type Progress = { state: string; message?: string }
/** The backend functions as a script: `looks` are the answers to each look, the last one again after that. */
function calls(looks: Array<Progress | Error>, answers: { start?: unknown; cancel?: unknown } = {}) {
  const order: string[] = []
  const answer = (value: unknown) => {
    if (value instanceof Error) throw value
    return value
  }
  let look = 0
  return {
    order,
    start: vi.fn(async (_params: { idempotencyKey: string }, _options: unknown) => {
      order.push('start')
      return answer(answers.start ?? { started: true })
    }),
    progress: vi.fn(async (_params: unknown, _options: unknown) => {
      order.push('look')
      return answer(looks[Math.min(look++, looks.length - 1)])
    }),
    cancel: vi.fn(async (_params: { idempotencyKey: string }, _options: unknown) => {
      order.push('cancel')
      return answer(answers.cancel ?? { cancelled: true })
    }),
  }
}
const asked = { orderId: 'o1', readerId: 'r_desk' }
const noWait = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const waiting: Progress = { state: 'waiting' }
const endOf = (done: Promise<void>) => done.then(() => 'taken', (err: unknown) => err as Error & { words: string | null; readerLost: boolean })

describe('waiting for the card', () => {
  it('asked once under one key, looked at until Stripe says it went through, and never told to stop', async () => {
    const { waitForCard } = await reader()
    const made = calls([waiting, waiting, { state: 'succeeded' }])
    expect(await endOf(waitForCard(asked, made, noWait).done)).toBe('taken')
    expect(made.order).toEqual(['start', 'look', 'look', 'look'])
    expect(made.start.mock.calls[0]).toEqual([{ ...asked, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) }, { skipCache: true }])
    expect(made.progress.mock.calls[0]).toEqual([asked, { skipCache: true }])
  })

  it('a look that fails is tried again: a dropped connection never reads as "not taken"', async () => {
    const { waitForCard } = await reader()
    const made = calls([new Error('offline'), new Error('offline'), waiting, { state: 'succeeded' }])
    expect(await endOf(waitForCard(asked, made, noWait).done)).toBe('taken')
    expect(made.order).toEqual(['start', 'look', 'look', 'look', 'look'])
  })

  it("declined: the reason, in front of the dialog's own words", async () => {
    const { waitForCard, withReaderReason } = await reader()
    const end = await endOf(waitForCard(asked, calls([{ state: 'failed', message: 'The card was declined: Your card has insufficient funds.' }]), noWait).done)
    expect(withReaderReason(end, 'Payment not taken.')).toBe('The card was declined: Your card has insufficient funds. Payment not taken.')
    expect(withReaderReason(new Error('anything else'), 'Payment not taken.')).toBe('Payment not taken.')
  })

  it('not started: its words, and the reader forgotten when it is off; told to stop only when it may be asking', async () => {
    const { waitForCard } = await reader()
    const cases: Array<[unknown, boolean, string[]]> = [
      [{ started: false, reason: 'reader_unreachable', message: 'Off.' }, true, ['start', 'cancel']],
      [{ started: false, reason: 'no_answer', message: 'Off.' }, false, ['start', 'cancel']],
      [new Error('Off.'), false, ['start', 'cancel']],
      [{ started: false, reason: 'reader_busy', message: 'Off.' }, false, ['start']],
      [{ started: false, reason: 'reader_not_here', message: 'Off.' }, true, ['start']],
    ]
    for (const [start, lost, order] of cases) {
      const made = calls([waiting], { start })
      expect(await endOf(waitForCard(asked, made, noWait).done)).toMatchObject({ words: 'Off.', readerLost: lost })
      expect(made.order).toEqual(order)
    }
  })

  it('another payment took the reader: it says the reader stopped asking', async () => {
    const { waitForCard } = await reader()
    expect(await endOf(waitForCard(asked, calls([{ state: 'cancelled' }]), noWait).done)).toMatchObject({ words: 'The card reader stopped asking for this card.' })
  })
})

describe('the Cancel button', () => {
  it('cancelled: the wait ends, with no reason to show', async () => {
    const { waitForCard } = await reader()
    const wait = waitForCard(asked, calls([waiting]), noWait)
    const end = endOf(wait.done)
    expect(await wait.cancel()).toEqual({ cancelled: true })
    expect(await end).toMatchObject({ words: null })
  })

  it.each([
    ['too late', { cancelled: false, reason: 'too_late', message: 'Too late.' }],
    ['no answer', new Error('offline')],
  ])('%s: not reported as cancelled, and the wait goes on until the card is through', async (_, cancel) => {
    const { waitForCard } = await reader()
    const looks: Progress[] = [waiting]
    const made = calls(looks, { cancel })
    const wait = waitForCard(asked, made, noWait)
    const end = endOf(wait.done)
    expect(await wait.cancel()).toMatchObject({ cancelled: false, message: expect.any(String) })
    const looked = made.progress.mock.calls.length
    await vi.waitFor(() => expect(made.progress.mock.calls.length).toBeGreaterThan(looked + 1))
    looks[0] = { state: 'succeeded' }
    expect(await end).toBe('taken')
  })

  it("a reader that isn't answering can't be told to stop, but the payment is still given up, for the dialog to cancel", async () => {
    const { waitForCard } = await reader()
    const wait = waitForCard(asked, calls([waiting], { cancel: { cancelled: false, reason: 'reader_unreachable', message: 'Off.' } }), noWait)
    const end = endOf(wait.done)
    expect(await wait.cancel()).toMatchObject({ cancelled: false, message: 'Off.' })
    expect(await end).toMatchObject({ words: null })
  })

  it('pressed before the reader was asked: the stop is sent after the start, so it has something to stop', async () => {
    const { waitForCard } = await reader()
    const made = calls([waiting])
    let land = () => {}
    made.start.mockImplementation(() => new Promise((resolve) => (land = () => resolve({ started: true }))))
    const wait = waitForCard(asked, made, noWait)
    const end = endOf(wait.done)
    const pressed = wait.cancel()
    await noWait()
    expect(made.cancel).not.toHaveBeenCalled()
    land()
    expect(await pressed).toEqual({ cancelled: true })
    expect(made.cancel).toHaveBeenCalledTimes(1)
    expect(await end).toMatchObject({ words: null })
  })
})

describe("the app's reader (terminalSingleton)", () => {
  async function store(remembered: string | null = null) {
    vi.resetModules()
    const kept = new Map<string, string>(remembered ? [['paddock:card-reader', remembered]] : [])
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) } })
    const { terminalStore } = await import(/* @vite-ignore */ path.join(appDir, 'frontend/utils/terminalSingleton'))
    return { terminalStore, kept }
  }

  it('Connect Reader remembers the reader on this device; Disconnect forgets it', async () => {
    const { terminalStore, kept } = await store()
    expect(await terminalStore.connect(async () => [desk], neverAsked)).toBe(true)
    expect([terminalStore.getSnapshot(), kept.get('paddock:card-reader')]).toEqual([{ connectionState: 'connected', readerId: 'r_desk', readerLabel: 'Front desk', waiting: false, errorMessage: null }, 'r_desk'])
    expect(await terminalStore.disconnect()).toEqual({ cancelled: true })
    expect([terminalStore.getSnapshot().connectionState, kept.size]).toEqual(['idle', 0])
  })

  it('opening the app goes back to it when it is online, asks nothing on a device that never had one, and stays quiet otherwise', async () => {
    const back = await store('r_bar')
    await back.terminalStore.restore(async () => [desk, bar])
    expect(back.terminalStore.getSnapshot()).toMatchObject({ connectionState: 'connected', readerLabel: 'Bar' })
    const list = vi.fn(async () => [desk])
    await (await store()).terminalStore.restore(list)
    expect(list).not.toHaveBeenCalled()
    for (const listed of [async () => [off, desk], () => Promise.reject(new Error('no answer'))]) {
      const { terminalStore } = await store('r_off')
      await terminalStore.restore(listed)
      expect(terminalStore.getSnapshot()).toEqual({ connectionState: 'idle', readerId: null, readerLabel: null, waiting: false, errorMessage: null })
    }
  })

  it('takes one card at a time, on the reader picked; none picked: the words say so', async () => {
    const { terminalStore } = await store()
    await expect(terminalStore.collect({ orderId: 'o1' }, calls([waiting]))).rejects.toThrow('No reader is connected. Use "Connect Reader" first.')
    await terminalStore.connect(async () => [desk], neverAsked)
    const looks: Progress[] = [waiting]
    const made = calls(looks)
    const first = terminalStore.collect({ orderId: 'o1' }, made)
    await expect(terminalStore.collect({ orderId: 'o2' }, calls([waiting]))).rejects.toThrow('already waiting for a card')
    looks[0] = { state: 'succeeded' }
    await first
    expect(made.start.mock.calls[0]?.[0]).toMatchObject({ orderId: 'o1', readerId: 'r_desk' })
    expect(await terminalStore.cancelWait()).toEqual({ cancelled: true })
  })

  it('a reader that is off is let go, so staff connect again', async () => {
    const { terminalStore } = await store()
    await terminalStore.connect(async () => [desk], neverAsked)
    await expect(terminalStore.collect({ orderId: 'o1' }, calls([waiting], { start: { started: false, reason: 'reader_unreachable', message: 'Off.' } }))).rejects.toThrow('Off.')
    expect(terminalStore.getSnapshot().connectionState).toBe('idle')
  })
})

describe('the thin backend functions', () => {
  it.each([
    ['getCardReaders', undefined, { path: '/api/v1/staff/terminal/readers', method: 'GET' }],
    ['startOnReader', { readerId: 'r/1', orderId: 'o1', idempotencyKey: 'key-1' }, { path: '/api/v1/staff/terminal/readers/r%2F1/start', method: 'POST', body: { orderId: 'o1' } }],
    ['getReaderProgress', { readerId: 'r/1', setupIntentId: 's1', customerId: 'c1' }, { path: '/api/v1/staff/terminal/readers/r%2F1/status', method: 'GET', queryParams: { setupIntentId: 's1', customerId: 'c1' } }],
    ['cancelOnReader', { readerId: 'r/1', pendingId: 'p1', idempotencyKey: 'key-1' }, { path: '/api/v1/staff/terminal/readers/r%2F1/cancel', method: 'POST', body: { pendingId: 'p1' } }],
    ['getReaderBusy', { readerId: 'r/1' }, { path: '/api/v1/staff/terminal/readers/r%2F1/busy', method: 'GET' }],
    ['stopReader', { readerId: 'r/1', idempotencyKey: 'key-1' }, { path: '/api/v1/staff/terminal/readers/r%2F1/stop', method: 'POST', body: {} }],
  ])('%s passes on what the screen sent, and the Worker\'s answer as it is', async (name, params, sent) => {
    const data = { anything: name }
    const rawRequest = vi.fn(async (_request: { headers: Record<string, string> }) => ({ data: { ok: true, requestId: 'r', data } }))
    vi.stubGlobal('paddockWorkerV1', { rawRequest })
    const { default: fn } = await import(/* @vite-ignore */ path.join(appDir, `backend/paddock/${name}`))
    expect(await fn({ params, user: { email: 'staff@example.com' } })).toEqual(data)
    const request = rawRequest.mock.calls[0]?.[0]
    expect(request).toMatchObject(sent)
    expect(request?.headers['Idempotency-Key']).toBe(sent.method === 'POST' ? 'key-1' : undefined)
  })
})

describe('the dialogs', () => {
  it.each([
    ['CheckoutDialog', '{ orderId: pending.orderId }'],
    ['MoveBookingDialog', '{ pendingId: pending.pendingId }'],
    ['SettleLapsedPaymentDialog', '{ pendingId: pending.pendingId }'],
    ['AddGuestDialog', '{ pendingId: pending.pendingId }'],
  ])('%s sends its own record to the reader, shows what to do, a refused cancel in the Worker\'s words, and why a card failed', (name, target) => {
    const dialog = read(`frontend/components/${name}.tsx`)
    expect(dialog).toContain(`await collectOnReader(${target})`)
    expect(dialog).toContain("'Tap, insert or swipe on the reader'")
    expect(dialog).toContain('toast.error(answer.message ??')
    expect(dialog.match(/withReaderReason\(readerError, /g)).toHaveLength(2)
  })
})

describe('nothing in the staff app talks to a reader or to Stripe, and no location or reader is written in the code', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : files(full)
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
    })
  const staffApp = [...files(path.join(appDir, 'frontend')), ...files(path.join(appDir, 'backend/paddock'))]
  const webDir = path.join(__dirname, '..')
  const worker = ['server', 'app', 'contracts', 'lib'].flatMap((dir) => files(path.join(webDir, dir)))

  it('no tml_ or tmr_ id in either repo', () => {
    expect(staffApp.length).toBeGreaterThan(100)
    expect(worker.length).toBeGreaterThan(100)
    expect([...staffApp, ...worker].filter((file) => /\b(tml|tmr)_[A-Za-z0-9]/.test(readFileSync(file, 'utf8')))).toEqual([])
  })

  it('the Terminal SDK is gone, and the staff app names no test card', () => {
    expect(staffApp.filter((file) => /terminal-js|StripeTerminal|setSimulatorConfiguration|4242424242424242/.test(readFileSync(file, 'utf8')))).toEqual([])
    expect(read('frontend/package.json')).not.toContain('@stripe/terminal')
  })

  it("in the Worker, only the guarded rule presents Stripe's test card", () => {
    const presents = worker.filter((file) => /\.presentPaymentMethod\(/.test(readFileSync(file, 'utf8'))).map((file) => path.relative(webDir, file))
    expect(presents).toEqual(['server/rules/payments/card-reader.ts'])
  })
})
