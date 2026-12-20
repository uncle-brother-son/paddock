import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { staffAppDir } from './rules/testing/staff-app-dir'

// Brief W139 (WQ517): Retool runs at most 100 backend calls a minute for one signed-in user and refuses the rest (HTTP 429).
// Gift Cards read the staff row once per card, and a card whose call was refused showed Reactivate as not permitted. The staff
// app's own files are run here; the calls per page were counted in a browser (briefs/W139-logs/tools, in the staff app's repo).

const frontend = path.join(staffAppDir(), 'frontend')
/** As Vite names it: a linked node_modules by where it really is. */
const load = (file: string) => import(/* @vite-ignore */ realpathSync(path.join(frontend, file)))
const read = (file: string) => readFileSync(path.join(frontend, file), 'utf8')

/** Retool's own words, as the generated hook throws them. */
const refused = () => new Error('Too many requests to this resource; try again soon')
const ROW = { id: 's1', role: 'manager', active: true, can_issue_refunds: true, can_manage_pricing: false }
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Waits that end when the test says so. */
function heldWaits() {
  const asked: number[] = []
  let end: () => void = () => {}
  return {
    asked,
    wait: (ms: number) => {
      asked.push(ms)
      return new Promise<void>((resolve) => {
        end = resolve
      })
    },
    over: async () => {
      end()
      await settled()
    },
  }
}

describe('the staff row: read once, and tried until it is known', () => {
  it('refused calls never make it known; then the row is, after one call at a time', async () => {
    const { CurrentStaffStore } = await load('utils/currentStaffStore.ts')
    const waits = heldWaits()
    const store = new CurrentStaffStore(waits.wait)
    const ask = vi.fn().mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused()).mockResolvedValueOnce(undefined).mockResolvedValue(ROW)
    void store.load(ask)
    // Every other screen that asks while it is being read adds no call.
    for (let i = 0; i < 200; i += 1) void store.load(ask)
    await settled()
    expect([ask.mock.calls.length, store.getSnapshot()]).toEqual([1, { staff: null, known: false, problem: null }])
    await waits.over()
    expect([ask.mock.calls.length, store.getSnapshot().problem]).toEqual([2, null])
    await waits.over()
    // No answer at all is not "not on the staff list". The quick tries are over: why is said, and it is still not known.
    expect([ask.mock.calls.length, store.getSnapshot()]).toEqual([3, { staff: null, known: false, problem: "The booking system didn't answer." }])
    store.tryAgain()
    await settled()
    expect([ask.mock.calls.length, store.getSnapshot()]).toEqual([4, { staff: ROW, known: true, problem: null }])
    expect(waits.asked).toEqual([2_000, 8_000, 30_000])
    void store.load(ask)
    await settled()
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('someone not on the staff list is known to be nobody', async () => {
    const { CurrentStaffStore } = await load('utils/currentStaffStore.ts')
    const store = new CurrentStaffStore()
    await store.load(async () => null)
    expect(store.getSnapshot()).toEqual({ staff: null, known: true, problem: null })
  })

  it("a refused read after an admin changed their own permissions leaves the row as it was", async () => {
    const { CurrentStaffStore } = await load('utils/currentStaffStore.ts')
    const store = new CurrentStaffStore()
    const ask = vi.fn().mockResolvedValueOnce(ROW).mockRejectedValueOnce(refused()).mockResolvedValue({ ...ROW, can_issue_refunds: false })
    await store.load(ask)
    await store.refresh()
    expect(store.getSnapshot()).toEqual({ staff: ROW, known: true, problem: null })
    await store.refresh()
    expect(store.getSnapshot().staff.can_issue_refunds).toBe(false)
  })
})

describe('what staff see', () => {
  afterEach(() => void vi.resetModules())

  /** The app's frame with a gift card's button as its page, drawn with the store as it is. */
  async function drawn() {
    vi.resetModules()
    const { createElement } = await load('node_modules/react/index.js')
    const { renderToStaticMarkup } = await load('node_modules/react-dom/server.node.js')
    const { MemoryRouter } = await load('node_modules/react-router-dom/dist/index.mjs')
    const { DashboardLayout } = await load('components/DashboardLayout.tsx')
    const { ExtendGiftCardDialog } = await load('components/ExtendGiftCardDialog.tsx')
    const { currentStaffStore } = await load('utils/currentStaffStore.ts')
    const card = { id: 'g1', code: 'TPWC-1', expiry_date: '2020-01-01', voided: true, reactivate_refused: null }
    const page = createElement(ExtendGiftCardDialog, { card, onExtended: () => {}, onReload: () => {} })
    return { currentStaffStore, draw: () => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DashboardLayout, null, page))) as string }
  }
  const pageOf = (html: string) => html.slice(html.indexOf('<main'))

  it('while the staff call is refused the page is held behind "Checking your permissions...", not greyed out', async () => {
    const { currentStaffStore, draw } = await drawn()
    void currentStaffStore.load(() => Promise.reject(refused()))
    await settled()
    const html = pageOf(draw())
    expect(html).toContain('Checking your permissions...')
    expect(html).toMatch(/<div hidden="">(?:(?!<\/main>).)*Reactivate/)
  })

  it('once the row is read the button is on, with nothing said about a permission', async () => {
    const { currentStaffStore, draw } = await drawn()
    await currentStaffStore.load(async () => ROW)
    const html = pageOf(draw())
    expect(html).toContain('Reactivate')
    for (const gone of ['Checking your permissions', 'hidden=""', 'Needs the Issue refunds permission', 'disabled=""']) expect(html, gone).not.toContain(gone)
  })

  it('and for someone without the permission it is greyed, and says why', async () => {
    const { currentStaffStore, draw } = await drawn()
    await currentStaffStore.load(async () => ({ ...ROW, can_issue_refunds: false }))
    const html = pageOf(draw())
    expect(html).toContain('title="Needs the Issue refunds permission"')
    expect(html).toContain('disabled=""')
  })
})

describe('reads Retool refuses', () => {
  it('are asked again twice at most, and only for that', async () => {
    const { askAgainWhenRefused, isTooManyCalls } = await load('utils/refusedCall.ts')
    const waited: number[] = []
    const wait = async (ms: number) => void waited.push(ms)
    const twice = vi.fn().mockRejectedValueOnce(refused()).mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValue('read')
    expect(await askAgainWhenRefused(twice, () => true, wait)).toBe('read')
    expect(waited).toEqual([3_000, 12_000])
    const always = vi.fn().mockRejectedValue(refused())
    await expect(askAgainWhenRefused(always, () => true, wait)).rejects.toThrow('Too many requests')
    expect(always).toHaveBeenCalledTimes(3)
    const broken = vi.fn().mockRejectedValue(new Error("The booking system didn't answer in time. Please try again."))
    await expect(askAgainWhenRefused(broken, () => true, wait)).rejects.toThrow("didn't answer in time")
    expect(broken).toHaveBeenCalledTimes(1)
    const replaced = vi.fn().mockRejectedValue(refused())
    await expect(askAgainWhenRefused(replaced, () => false, wait)).rejects.toThrow('Too many requests')
    expect(replaced).toHaveBeenCalledTimes(1)
    expect([isTooManyCalls('HTTP 429'), isTooManyCalls(null), isTooManyCalls(new Error('£429.00 was refunded'))]).toEqual([true, false, false])
  })

  it('a refused look at the reader is never "not taken", and the next look waits longer', async () => {
    const { waitForCard, POLL_MS, REFUSED_POLL_MS } = await load('utils/readerConnection.ts')
    const waited: number[] = []
    const progress = vi.fn().mockResolvedValueOnce({ state: 'waiting' }).mockRejectedValueOnce(refused()).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ state: 'succeeded' })
    const cancel = vi.fn()
    await waitForCard({ orderId: 'o1', readerId: 'r1' }, { start: async () => ({ started: true }), progress, cancel }, async (ms: number) => void waited.push(ms)).done
    expect(waited).toEqual([POLL_MS, REFUSED_POLL_MS, POLL_MS])
    expect(cancel).not.toHaveBeenCalled()
    expect(60_000 / POLL_MS).toBeLessThanOrEqual(30)
  })
})

describe('what makes the calls', () => {
  const files = (dir: string): string[] =>
    readdirSync(path.join(frontend, dir), { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? files(path.join(dir, one.name)) : /\.tsx?$/.test(one.name) ? [path.join(dir, one.name)] : []))
  const own = () => [...files('components'), ...files('pages'), ...files('utils'), 'hooks/useCurrentStaff.ts', 'hooks/useCardReader.ts', 'hooks/usePaymentCustomer.ts', 'hooks/useRetriedRead.ts', 'App.tsx']

  it('the staff row is read in one place, as the app opens', () => {
    expect(own().length).toBeGreaterThan(100)
    expect(own().filter((file) => read(file).includes('useGetCurrentStaff'))).toEqual(['hooks/useCurrentStaff.ts'])
    expect(own().filter((file) => read(file).includes('useLoadCurrentStaff()')).sort()).toEqual(['components/DashboardLayout.tsx', 'hooks/useCurrentStaff.ts'])
  })

  it('only reads are asked again by themselves, never a press', () => {
    const asked = own().flatMap((file) => [...read(file).matchAll(/= useRetriedRead\((use[A-Za-z]+)\(/g)].map((match) => match[1] as string))
    expect(asked.length).toBeGreaterThan(40)
    expect(asked.filter((hook) => !hook.startsWith('useGet'))).toEqual([])
  })
})
