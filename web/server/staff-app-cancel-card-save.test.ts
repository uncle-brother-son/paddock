import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { staffAppDir } from '@/server/rules/testing/staff-app-dir'

// Brief W133 (in the suite from W134): the staff app's Cancel while its reader waits for a card to save, with the app's own
// store and card save, and a made-up reader behind them.

const appDir = staffAppDir()
const load = (file: string) => import(/* @vite-ignore */ path.join(appDir, file))

/** One reader with the app's own store in front of it. A look is held while `hold` is set. */
async function atTheDesk(cancelSays?: Record<string, unknown>) {
  vi.resetModules()
  const { terminalStore } = await load('frontend/utils/terminalSingleton')
  const { saveCardViaReader } = await load('frontend/utils/saveCardViaReader')
  await terminalStore.connect(async () => [{ id: 'r1', label: 'Front desk', status: 'online' }], async () => null)
  const reader = { asking: null as string | null, taken: [] as string[], hold: false }
  const sent: Array<[string, Record<string, unknown>]> = []
  const idOf = (params: Record<string, unknown>) => String(params['setupIntentId'] ?? params['orderId'])
  const calls = {
    start: async (params: Record<string, unknown>) => {
      sent.push(['start', params])
      reader.asking = idOf(params)
      return { started: true }
    },
    progress: async (params: Record<string, unknown>) => {
      sent.push(['look', params])
      while (reader.hold) await new Promise((resolve) => setTimeout(resolve, 1))
      return { state: reader.taken.includes(idOf(params)) ? 'succeeded' : reader.asking === idOf(params) ? 'waiting' : 'cancelled' }
    },
    cancel: async (params: Record<string, unknown>) => {
      sent.push(['cancel', params])
      if (cancelSays) return cancelSays
      reader.asking = null
      return { cancelled: true }
    },
  }
  const saveCardOnFile = vi.fn(async () => ({ saved_payment_method_id: 'pm_1', saved_card_last4: '4242' }))
  const save = () =>
    (
      saveCardViaReader('c1', {
        createSetupIntent: async () => ({ setupIntentId: 'seti_1' }),
        collectOnReader: (target: unknown) => terminalStore.collect(target, calls),
        saveCardOnFile,
      }) as Promise<{ savedPaymentMethodId: string }>
    ).then(
      (result) => result.savedPaymentMethodId,
      (err: { words?: string | null; message: string }) => ({ words: err.words, message: err.message })
    )
  const pay = (orderId: string) =>
    (terminalStore.collect({ orderId }, calls) as Promise<void>).then(
      () => 'taken',
      (err: Error) => err.message
    )
  const asking = (id: string) => vi.waitFor(() => expect(reader.asking).toBe(id))
  return { terminalStore, reader, sent, saveCardOnFile, save, pay, asking }
}

describe('cancelling a card save', () => {
  it("before the tap: the reader is stopped for the card save's own record, nothing is saved, and there is nothing to explain", async () => {
    const desk = await atTheDesk()
    const end = desk.save()
    await desk.asking('seti_1')
    expect(await desk.terminalStore.cancelWait()).toEqual({ cancelled: true })
    expect(await end).toEqual({ words: null, message: 'Cancelled.' })
    expect(desk.sent.filter(([name]) => name === 'cancel')).toEqual([['cancel', { customerId: 'c1', setupIntentId: 'seti_1', readerId: 'r1', idempotencyKey: expect.any(String) }]])
    expect([desk.reader.asking, desk.saveCardOnFile.mock.calls.length]).toEqual([null, 0])
    expect(desk.terminalStore.getSnapshot()).toMatchObject({ connectionState: 'connected', readerLabel: 'Front desk' })
  })

  it("too late: the Worker's words, and the card is saved", async () => {
    const late = { cancelled: false, reason: 'already_taken', message: 'Too late to cancel: the card has already gone through.' }
    const desk = await atTheDesk(late)
    const end = desk.save()
    await desk.asking('seti_1')
    desk.reader.taken.push('seti_1')
    expect(await desk.terminalStore.cancelWait()).toEqual(late)
    expect(await end).toBe('pm_1')
    expect(desk.saveCardOnFile).toHaveBeenCalledTimes(1)
  })

  it('a payment the moment the cancel is answered goes onto the reader, even with a look still out; a third is still refused', async () => {
    const desk = await atTheDesk()
    const end = desk.save()
    await desk.asking('seti_1')
    desk.reader.hold = true
    // A look that starts now gets no answer until the payment has been pressed.
    const looks = () => desk.sent.filter(([name]) => name === 'look').length
    const before = looks()
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(before), { timeout: 3_000 })
    await desk.terminalStore.cancelWait()
    const paid = desk.pay('o1')
    await end
    // The save's own ending must not free the reader from under the payment.
    expect(await desk.pay('o2')).toContain('already waiting for a card')
    await desk.asking('o1')
    desk.reader.taken.push('o1')
    desk.reader.hold = false
    expect(await paid).toBe('taken')
    expect(desk.sent.filter(([name]) => name === 'start').map(([, params]) => params['orderId'] ?? params['setupIntentId'])).toEqual(['seti_1', 'o1'])
  })
})

// Brief W134 item 3. The window itself was closed in a browser (briefs/W134-logs/tools/browser/run.mjs); this holds the rule it
// closes by, and that it asks the reader first.
describe('closing New Order while the reader asks for a card to save', () => {
  it('closes once it is cancelled, too late to cancel, or the reader is off; after no clear answer it stays, as the reader may still be asking', async () => {
    const { mayCloseAfterCancel } = await load('frontend/utils/readerConnection')
    const may = (reason: string) => mayCloseAfterCancel({ cancelled: false, reason })
    expect(mayCloseAfterCancel({ cancelled: true })).toBe(true)
    expect(['too_late', 'already_taken', 'reader_unreachable'].map(may)).toEqual([true, true, true])
    expect(['no_answer', 'refused'].map(may)).toEqual([false, false])
  })

  it('the window hears from the card save when the reader is asking, and goes through the cancel before it closes', () => {
    const read = (file: string) => readFileSync(path.join(appDir, file), 'utf8')
    const dialog = read('frontend/components/CheckoutDialog.tsx')
    expect(dialog).toContain('onOpenChange={(next) => (readerWaiting ? undefined : next ? setOpen(true) : void handleClose())}')
    expect(dialog).toContain('onCardSaveWaiting={(waiting) => {')
    expect(dialog).toContain('if (mayCloseAfterCancel(answer) && !submitInFlight.current) resetAndClose()')
    expect(read('frontend/components/checkout/PaymentStep.tsx')).toContain('{ onWaitingChange: onCardSaveWaiting }')
    expect(read('frontend/components/SaveCardOnReaderButton.tsx')).toContain('if (!onScreen.current) throw new ReaderStopped(null)')
  })
})
