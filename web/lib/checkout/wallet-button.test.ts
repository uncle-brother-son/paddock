import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WalletKind, WalletOptions } from './payment-seam'
import * as real from './stripe'

// W90d3: a wallet's own button, as the real seam (lib/checkout/stripe.ts) makes it with Stripe.js. The fault on Wayne's
// iPhone (2 Dec): Apple Pay was offered and chosen, "Pay with Apple Pay using the button below" showed, and there was
// no Apple Pay button and no Pay Now. Found on the deployed page (briefs/W90d3-logs/item1/live): the button was asked
// for `layout: { maxColumns: 1, maxRows: 1, overflow: 'never' }`, and Stripe.js, once the element was in the page, threw
// inside itself "options.layout.overflow: 'never' is only supported when options.layout.maxRows is 0": its frame stayed
// 2px high and the element never sent an event, so the page never heard that there was no button. The wallet had been
// offered on the word of another, unseen element made without that layout.
//
// Stripe.js is faked here: every element the seam makes, what it was asked for, and its events sent by hand. The
// first two tests are the fault itself, and fail on the code as it was.

type Sent = { paymentMethods?: Partial<Record<'applePay' | 'googlePay', { available: boolean }>> } | { availablePaymentMethods?: Partial<Record<'applePay' | 'googlePay', boolean>> }

type Made = {
  group: Record<string, unknown>
  options: { layout?: { maxColumns?: number; maxRows?: number; overflow?: string }; buttonHeight?: number; paymentMethods?: Record<string, string> }
  send: (name: string, event?: Sent) => void
  listens: () => string[]
  mountedIn: unknown
  destroyed: number
}

/** Stripe.js as the wallet's button meets it, faked. `refuses`: where Stripe.js throws what it is asked straight back. */
function fakeStripeJs(script: { refuses?: 'create' | 'mount' } = {}) {
  const made: Made[] = []
  const stripe = {
    elements: (group: Record<string, unknown>) => ({
      update: () => {},
      submit: async () => ({}),
      create: (_type: string, options: Made['options']) => {
        if (script.refuses === 'create') throw new Error('IntegrationError: Stripe.js does not take that')
        const handlers = new Map<string, (event: unknown) => void>()
        const one: Made = { group, options, send: (name, event = {}) => handlers.get(name)?.(event), listens: () => [...handlers.keys()], mountedIn: null, destroyed: 0 }
        made.push(one)
        const element = {
          on: (name: string, handler: (event: unknown) => void) => {
            handlers.set(name, handler)
            return element
          },
          mount: (container: unknown) => {
            if (script.refuses === 'mount') throw new Error('IntegrationError: Stripe.js does not take that')
            one.mountedIn = container
          },
          destroy: () => {
            one.destroyed += 1
          },
        }
        return element
      },
    }),
  }
  type Load = NonNullable<Parameters<typeof real.stripeSeam>[0]>
  return { load: (async () => stripe) as unknown as Load, made }
}

/** Where the holder is in the window: at its top (as the page keeps an unseen button), in Pay's place on screen, or in Pay's place far below the fold. */
const AT_THE_TOP = { top: 0, bottom: 1, left: 0, right: 641, width: 641, height: 1 }
const IN_PAYS_PLACE = { top: 600, bottom: 640, left: 134, right: 775, width: 641, height: 40 }
const BELOW_THE_FOLD = { top: 1340, bottom: 1380, left: 134, right: 775, width: 641, height: 40 }

/** The button's holder in the page, faked: where it is, Stripe's frame in it (null: none), and that frame's size. */
function holder(frame: { width: number; height: number } | null, place: typeof AT_THE_TOP = AT_THE_TOP) {
  const now = { frame, place }
  const box = { querySelector: () => (now.frame ? { getBoundingClientRect: () => now.frame } : null), getBoundingClientRect: () => now.place } as unknown as HTMLElement
  return {
    box,
    draw: (next: { width: number; height: number } | null) => {
      now.frame = next
    },
    move: (next: typeof AT_THE_TOP) => {
      now.place = next
    },
  }
}

/** A desktop window, with the page being shown. */
const WINDOW = { visible: true, width: 1440, height: 900 }

/**
 * Stripe's frame with a button drawn in it (the button's 40px and Stripe's own 4px round it); with nothing in it (as
 * measured with the fault); and not yet drawn by the browser (as measured for as long as it was out of the window).
 */
const BUTTON = { width: 649, height: 48 }
const EMPTY = { width: 649, height: 2 }
const UNDRAWN = { width: 649, height: 8 }

/** What the page hands the seam for a wallet's button (an unseen one, unless said), and everything the button then says of itself. */
function asked(over: Partial<WalletOptions> = {}) {
  const shown: boolean[] = []
  const options: WalletOptions = {
    wallet: 'apple_pay',
    mode: 'payment',
    amount: 7000,
    keepCard: false,
    height: 40,
    radius: '4px',
    recurring: () => null,
    chosen: () => false,
    onPress: () => true,
    onConfirm: () => {},
    onCancel: () => {},
    onShown: (now) => void shown.push(now),
    ...over,
  }
  return { options, shown }
}

/** Lets what waits on Stripe.js having loaded run. */
const loaded = () => vi.advanceTimersByTimeAsync(0)

const HERE = { paymentMethods: { applePay: { available: true }, googlePay: { available: false } } }
const NOT_HERE = { paymentMethods: { applePay: { available: false }, googlePay: { available: false } } }

/** Stripe.js's own rule for the wallet element's layout, in its words: "'never' is only supported when … maxRows is 0". */
const stripeTakes = (layout: Made['options']['layout']): boolean => layout?.overflow !== 'never' || layout.maxRows === 0

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the fault itself (W90d3): what the button was asked for, and a button that never answers', () => {
  it('asks Stripe.js for a layout it takes: overflow "never" only with maxRows 0, for either wallet, a payment or a card-save', async () => {
    // What W90b asked for is what Stripe.js throws at.
    expect(stripeTakes({ maxColumns: 1, maxRows: 1, overflow: 'never' })).toBe(false)
    for (const wallet of ['apple_pay', 'google_pay'] as const) {
      for (const mode of ['payment', 'setup'] as const) {
        const js = fakeStripeJs()
        real.stripeSeam(js.load).mountWallet(holder(null).box, asked({ wallet, mode }).options)
        await loaded()
        expect(js.made, `${wallet} ${mode}`).toHaveLength(1)
        const layout = js.made[0]?.options.layout
        expect(stripeTakes(layout), `${wallet} ${mode}: ${JSON.stringify(layout)}`).toBe(true)
        // One button, in one column, and never Stripe's "show more" menu.
        expect(layout).toEqual({ maxColumns: 1, maxRows: 0, overflow: 'never' })
      }
    }
  })

  it('a button that never says anything is "not here" once it has had its time: the page is never left waiting on it', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked()
    real.stripeSeam(js.load).mountWallet(holder(EMPTY).box, options)
    await loaded()
    expect(js.made[0]?.mountedIn).not.toBeNull()
    // Nothing is said on its behalf before then: a wallet is offered only on its own button's word.
    await vi.advanceTimersByTimeAsync(14_999)
    expect(shown).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(shown).toEqual([false])
    expect(real.WALLET_WAIT_MS).toBe(15_000)
  })
})

describe('the button says for itself whether its wallet can be used here (W90d3): the only thing a wallet is offered on', () => {
  it.each([
    ['its frame already a button’s size', BUTTON],
    ['its frame not yet drawn by the browser', UNDRAWN],
    ['no frame yet', null],
  ])('here: Stripe.js says this wallet can be used, and that is enough to offer it (an unseen button, %s)', async (_what, frame) => {
    const js = fakeStripeJs()
    const { options, shown } = asked()
    real.stripeSeam(js.load, () => WINDOW).mountWallet(holder(frame).box, options)
    await loaded()
    expect(shown).toEqual([])
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(shown).toEqual([true])
    // Said once: the same answer again changes nothing for the page. And an unseen button is never given up on for
    // drawing nothing, however long it is kept: whether a browser sizes a frame it is hardly showing is its business.
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    js.made[0]?.send('ready', { availablePaymentMethods: { applePay: true } })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])
  })

  it('goes by its own wallet alone: the other wallet being here says nothing for this one', async () => {
    const other = { paymentMethods: { applePay: { available: false }, googlePay: { available: true } } }
    for (const [wallet, expected] of [
      ['apple_pay', false],
      ['google_pay', true],
    ] as [WalletKind, boolean][]) {
      const js = fakeStripeJs()
      const { options, shown } = asked({ wallet })
      real.stripeSeam(js.load).mountWallet(holder(BUTTON).box, options)
      await loaded()
      js.made[0]?.send('availablepaymentmethodschange', other)
      expect(shown, wallet).toEqual([expected])
      // Each button is asked for its own wallet and no other payment method.
      expect(js.made[0]?.options.paymentMethods).toEqual({ applePay: wallet === 'apple_pay' ? 'auto' : 'never', googlePay: wallet === 'google_pay' ? 'auto' : 'never', link: 'never', paypal: 'never', amazonPay: 'never', klarna: 'never' })
    }
  })

  it('listens for the event Stripe gives now, and for `ready`’s older field only until that one has been heard', async () => {
    // A Stripe.js that sends only `ready` (its deprecated `availablePaymentMethods`): that is the answer.
    const older = fakeStripeJs()
    const first = asked()
    real.stripeSeam(older.load).mountWallet(holder(BUTTON).box, first.options)
    await loaded()
    expect(older.made[0]?.listens()).toEqual(expect.arrayContaining(['availablepaymentmethodschange', 'ready', 'loaderror']))
    older.made[0]?.send('ready', { availablePaymentMethods: { applePay: true } })
    expect(first.shown).toEqual([true])
    // The one that sends both: the newer event says not here, and `ready` saying otherwise after it is not believed.
    const newer = fakeStripeJs()
    const second = asked()
    real.stripeSeam(newer.load).mountWallet(holder(BUTTON).box, second.options)
    await loaded()
    newer.made[0]?.send('availablepaymentmethodschange', NOT_HERE)
    newer.made[0]?.send('ready', { availablePaymentMethods: { applePay: true } })
    expect(second.shown).toEqual([false])
    // No wallet at all: Stripe gives no list.
    const none = fakeStripeJs()
    const third = asked()
    real.stripeSeam(none.load).mountWallet(holder(BUTTON).box, third.options)
    await loaded()
    none.made[0]?.send('availablepaymentmethodschange', {})
    expect(third.shown).toEqual([false])
  })

  it('on show, says it is here and draws nothing: not here, once it has been on screen long enough to have been drawn (the page then goes back to a card)', async () => {
    const js = fakeStripeJs()
    let chosen = true
    const { options, shown } = asked({ chosen: () => chosen })
    const page = holder(EMPTY, IN_PAYS_PLACE)
    real.stripeSeam(js.load, () => WINDOW).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    // Its own word offers it at once: Stripe sizes its frame a moment after it answers.
    expect(shown).toEqual([true])
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - 1)
    expect(shown).toEqual([true])
    await vi.advanceTimersByTimeAsync(real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true, false])
    expect([real.WALLET_DRAW_MS, real.WALLET_LOOK_EVERY_MS]).toEqual([6_000, 250])
    // No frame at all is the same.
    const bare = fakeStripeJs()
    const second = asked({ chosen: () => true })
    real.stripeSeam(bare.load, () => WINDOW).mountWallet(holder(null, IN_PAYS_PLACE).box, second.options)
    await loaded()
    bare.made[0]?.send('availablepaymentmethodschange', HERE)
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS + real.WALLET_LOOK_EVERY_MS)
    expect(second.shown).toEqual([true, false])
    // That stands: the page has gone back to a card and told the customer the wallet isn't available, so the button
    // is unseen again, at the top of the window, and nothing is left looking at it.
    expect(vi.getTimerCount()).toBe(0)
    chosen = false
    page.move(AT_THE_TOP)
    // Stripe saying over again that the wallet can be used doesn't bring it back, and neither does its frame being
    // drawn where it is kept unseen (found on the real page: a button that draws only where nobody can press it was
    // offered again under the line saying it wasn't available).
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    page.draw(BUTTON)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true, false])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('given up on, a wallet that Stripe says went and came back starts again from nothing', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked({ chosen: () => true })
    real.stripeSeam(js.load, () => WINDOW).mountWallet(holder(EMPTY, IN_PAYS_PLACE).box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS)
    expect(shown).toEqual([true, false])
    js.made[0]?.send('availablepaymentmethodschange', NOT_HERE)
    expect(shown).toEqual([true, false])
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(shown).toEqual([true, false, true])
    // And it has its whole time again before it is given up on.
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - 1)
    expect(shown).toEqual([true, false, true])
    await vi.advanceTimersByTimeAsync(real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true, false, true, false])
  })

  it('only the button on show is given up on, for the time it is on show: an unseen one never is, and the time stops while another way to pay is chosen', async () => {
    const js = fakeStripeJs()
    let chosen = false
    const { options, shown } = asked({ chosen: () => chosen })
    const page = holder(UNDRAWN)
    real.stripeSeam(js.load, () => WINDOW).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    // Unseen at the top of the window, its frame never sized, for ten minutes: still offered.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])
    // Chosen: now it is the button on show, in Pay's place, and its time runs from nothing.
    chosen = true
    page.move(IN_PAYS_PLACE)
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true])
    // Another way to pay chosen: its time stops. Chosen again: it goes on from where it was.
    chosen = false
    page.move(AT_THE_TOP)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])
    chosen = true
    page.move(IN_PAYS_PLACE)
    await vi.advanceTimersByTimeAsync(real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true, false])
  })

  it('only time on screen counts: a frame out of the window, or in a page not being shown, isn’t drawn by the browser at all, and is never given up on for that', async () => {
    // As measured on the real page: Stripe's frame stays 8px high for as long as it is below the fold.
    const js = fakeStripeJs()
    const { options, shown } = asked({ chosen: () => true })
    const page = holder(UNDRAWN, BELOW_THE_FOLD)
    real.stripeSeam(js.load, () => WINDOW).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])
    // Scrolled to and not drawn yet: now its time runs, from nothing.
    page.move(IN_PAYS_PLACE)
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true])
    // The browser draws it within that time: it was never anything but here.
    page.draw(BUTTON)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])

    // A tab in the background: nothing is drawn there either, however long it stays there.
    const background = fakeStripeJs()
    const second = asked({ chosen: () => true })
    const view = { ...WINDOW, visible: false }
    real.stripeSeam(background.load, () => view).mountWallet(holder(UNDRAWN, IN_PAYS_PLACE).box, second.options)
    await loaded()
    background.made[0]?.send('availablepaymentmethodschange', HERE)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(second.shown).toEqual([true])
    // Brought to the front and still nothing drawn: now its time runs, from nothing.
    view.visible = true
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - real.WALLET_LOOK_EVERY_MS)
    expect(second.shown).toEqual([true])
    await vi.advanceTimersByTimeAsync(real.WALLET_LOOK_EVERY_MS)
    expect(second.shown).toEqual([true, false])
  })

  it('what counts as on screen: any of it in the window, of a page that is being shown', () => {
    const at = (place: typeof AT_THE_TOP, view = WINDOW) => real.onScreen(holder(null, place).box, view)
    expect(at(AT_THE_TOP)).toBe(true)
    expect(at({ ...BELOW_THE_FOLD, top: 880, bottom: 920 })).toBe(true)
    expect(at(BELOW_THE_FOLD)).toBe(false)
    expect(at({ ...AT_THE_TOP, top: -50, bottom: -10 })).toBe(false)
    // Off to the side (as the old unseen asking element was kept, 9,999px to the left).
    expect(at({ ...AT_THE_TOP, left: -9999, right: -9679 })).toBe(false)
    expect(at({ ...AT_THE_TOP, width: 0, right: 0 })).toBe(false)
    expect(at(AT_THE_TOP, { ...WINDOW, visible: false })).toBe(false)
  })

  it('on show, a frame that takes its size late (but in time) is never given up on; and one that then loses it is looked at still, with its whole time again', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked({ chosen: () => true })
    const page = holder(EMPTY, IN_PAYS_PLACE)
    real.stripeSeam(js.load, () => WINDOW).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    // Nearly out of time, and then drawn.
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - real.WALLET_LOOK_EVERY_MS)
    page.draw(BUTTON)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(shown).toEqual([true])
    // The button on show is looked at for as long as it is there: its frame gone again (a wallet being paid with, and
    // nothing to press), it has its whole time once more, and then it isn't here.
    page.draw(EMPTY)
    await vi.advanceTimersByTimeAsync(real.WALLET_DRAW_MS - real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true])
    await vi.advanceTimersByTimeAsync(real.WALLET_LOOK_EVERY_MS)
    expect(shown).toEqual([true, false])
  })

  it('what counts as drawn: Stripe’s frame at least half Pay Now’s height, with some width', () => {
    const at = (frame: { width: number; height: number } | null) => real.drawnIn(holder(frame).box, 40)
    expect(at(BUTTON)).toBe(true)
    expect(at({ width: 300, height: 20 })).toBe(true)
    // As measured on the deployed page with the fault: a frame 2px high.
    expect(at(EMPTY)).toBe(false)
    expect(at({ width: 300, height: 19 })).toBe(false)
    expect(at({ width: 0, height: 48 })).toBe(false)
    expect(at(null)).toBe(false)
  })
})

describe('every way the button can fail is "not here", said to the page (W90d3: never a dead end)', () => {
  it('Stripe can’t be loaded at all', async () => {
    const { options, shown } = asked()
    const none = (async () => null) as NonNullable<Parameters<typeof real.stripeSeam>[0]>
    real.stripeSeam(none).mountWallet(holder(null).box, options)
    await loaded()
    expect(shown).toEqual([false])
  })

  it.each(['create', 'mount'] as const)('Stripe.js throws what it is asked straight back (%s): not here at once, and nothing is thrown into the page', async (refuses) => {
    const js = fakeStripeJs({ refuses })
    const { options, shown } = asked()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      real.stripeSeam(js.load).mountWallet(holder(BUTTON).box, options)
      await loaded()
      expect(shown).toEqual([false])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(shown).toEqual([false])
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('it fails to load', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked()
    real.stripeSeam(js.load).mountWallet(holder(EMPTY).box, options)
    await loaded()
    js.made[0]?.send('loaderror')
    expect(shown).toEqual([false])
    // The wait for a first answer has ended with it: nothing more is said.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shown).toEqual([false])
  })

  it('it is followed for as long as it is in the page: here, then gone, then back', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked()
    const page = holder(BUTTON)
    real.stripeSeam(js.load).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(shown).toEqual([true])
    // Stripe says the wallet can no longer be used here.
    js.made[0]?.send('availablepaymentmethodschange', NOT_HERE)
    expect(shown).toEqual([true, false])
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(shown).toEqual([true, false, true])
    // A button that answered late, after its time ran out, is taken at its word too.
    const late = fakeStripeJs()
    const second = asked()
    real.stripeSeam(late.load).mountWallet(holder(BUTTON).box, second.options)
    await loaded()
    await vi.advanceTimersByTimeAsync(real.WALLET_WAIT_MS)
    expect(second.shown).toEqual([false])
    late.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(second.shown).toEqual([false, true])
  })

  it('once it is taken away it says nothing more, and Stripe’s element is taken away with it', async () => {
    const js = fakeStripeJs()
    const { options, shown } = asked({ chosen: () => true })
    const page = holder(EMPTY, IN_PAYS_PLACE)
    const mounted = real.stripeSeam(js.load, () => WINDOW).mountWallet(page.box, options)
    await loaded()
    js.made[0]?.send('availablepaymentmethodschange', HERE)
    expect(shown).toEqual([true])
    mounted.unmount()
    expect(js.made[0]?.destroyed).toBe(1)
    // Nothing is left running for it: not the look for its frame, and not the wait for its first answer.
    expect(vi.getTimerCount()).toBe(0)
    js.made[0]?.send('availablepaymentmethodschange', NOT_HERE)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shown).toEqual([true])
    // Taken away before Stripe.js has even loaded: nothing is made at all.
    const early = fakeStripeJs()
    const second = asked()
    real.stripeSeam(early.load).mountWallet(holder(BUTTON).box, second.options).unmount()
    await loaded()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(early.made).toHaveLength(0)
    expect(second.shown).toEqual([])
  })
})

describe('what the button is asked for besides (W90b, unchanged): Pay Now’s size, the wallet’s light style, cards only', () => {
  it('a payment of the figure given, or a card-save; a membership keeps the card for its renewals', async () => {
    const js = fakeStripeJs()
    const seam = real.stripeSeam(js.load)
    seam.mountWallet(holder(null).box, asked({ mode: 'payment', amount: 7000, keepCard: false }).options)
    seam.mountWallet(holder(null).box, asked({ mode: 'payment', amount: 6300, keepCard: true }).options)
    seam.mountWallet(holder(null).box, asked({ mode: 'setup', amount: 0, keepCard: true }).options)
    await loaded()
    const appearance = { variables: { borderRadius: '4px' } }
    expect(js.made.map((one) => one.group)).toEqual([
      { mode: 'payment', amount: 7000, currency: 'gbp', paymentMethodTypes: ['card'], appearance },
      { mode: 'payment', amount: 6300, currency: 'gbp', paymentMethodTypes: ['card'], appearance, setupFutureUsage: 'off_session' },
      { mode: 'setup', currency: 'gbp', paymentMethodTypes: ['card'], setupFutureUsage: 'off_session', appearance },
    ])
    // Stripe takes a button height from 40 to 55px: Pay Now's 40.
    expect(js.made[0]?.options.buttonHeight).toBe(40)
    expect(real.walletButtonOptions({ wallet: 'google_pay', height: 40 })).toMatchObject({
      buttonTheme: { applePay: 'white', googlePay: 'white' },
      buttonType: { applePay: 'plain', googlePay: 'plain' },
      emailRequired: false,
      phoneNumberRequired: false,
      shippingAddressRequired: false,
      billingAddressRequired: true,
    })
  })
})
